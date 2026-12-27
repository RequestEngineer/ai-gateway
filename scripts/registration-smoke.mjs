import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { setTimeout } from "node:timers/promises";

// Only local preview SMTP. No external inboxes, real model calls, credits or API keys.
const base = process.env.GATEWAY_SMOKE_URL ?? "http://127.0.0.1:8080";
const inbox = process.env.MAIL_SMOKE_URL ?? "http://127.0.0.1:8025";
for (const url of [base, inbox])
  assert(
    ["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname),
    "Smoke URLs must be loopback",
  );
const guard = spawnSync(
  "rtk",
  [
    "docker",
    "compose",
    "exec",
    "-T",
    "api",
    "node",
    "-e",
    "process.exit(process.env.MAIL_MODE==='preview'?0:1)",
  ],
  { stdio: "pipe" },
);
assert.equal(guard.status, 0, "Run only with local MAIL_MODE=preview");
const email = `smoke-${randomUUID()}@example.test`,
  password = randomBytes(24).toString("hex");
async function post(path, body) {
  const response = await fetch(base + "/api/auth/" + path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await response.json();
  return { response, json };
}
async function link(kind) {
  for (let i = 0; i < 25; i++) {
    const messages = await (await fetch(inbox + "/api/v1/messages")).json();
    for (const message of messages.messages ?? []) {
      if (!message.To?.some((to) => to.Address === email)) continue;
      const content = await (
        await fetch(inbox + "/api/v1/message/" + message.ID)
      ).json();
      const url = content.Text?.match(/https?:\/\/[^\s<>]+/)?.[0];
      if (
        url &&
        new URL(url).pathname ===
          (kind === "verify" ? "/verify-email" : "/reset-password")
      )
        return new URLSearchParams(new URL(url).hash.slice(1)).get("token");
    }
    await setTimeout(100);
  }
  throw new Error("Expected local SMTP letter was not captured");
}
try {
  const registration = await post("register", { email, password });
  assert.equal(registration.response.status, 202);
  assert.equal(registration.response.headers.get("set-cookie"), null);
  assert.equal((await post("login", { email, password })).response.status, 403);
  const token = await link("verify");
  assert(token);
  const verified = await post("verify-email", { token, password });
  assert.equal(verified.response.status, 200);
  assert.equal(verified.json.user.role, "customer");
  const cookie = verified.response.headers.get("set-cookie").split(";")[0];
  const overview = await (
    await fetch(base + "/api/dashboard/overview", { headers: { cookie } })
  ).json();
  assert.equal(overview.wallet.balance, "0.000000000");
  const keys = await (
    await fetch(base + "/api/dashboard/keys", { headers: { cookie } })
  ).json();
  assert.equal(keys.length, 0);
  assert.equal((await post("forgot-password", { email })).response.status, 202);
  const next = randomBytes(24).toString("hex");
  assert.equal(
    (
      await post("reset-password", {
        token: await link("reset"),
        password: next,
      })
    ).response.status,
    200,
  );
  assert.equal(
    (await fetch(base + "/api/auth/me", { headers: { cookie } })).status,
    401,
  );
  assert.equal(
    (await post("login", { email, password: next })).response.status,
    201,
  );
  console.log(
    "Docker SMTP preview: signup, password+email verification, zero wallet, no auto-key, recovery and session revocation: OK",
  );
} finally {
  // Delete only this script's UUID-scoped unfunded, unused account, keeping real wallets intact.
  const cleanup = spawnSync(
    "rtk",
    [
      "docker",
      "compose",
      "exec",
      "-T",
      "api",
      "node",
      "-e",
      `
    const {Database}=require('./dist/apps/api/src/core/database.js');
    const db=new Database(process.env.DATABASE_URL,process.env.DATABASE_SCHEMA||'public');
    db.transaction(async c=>{
      const u=(await c.query("SELECT u.id,u.customer_id FROM users u JOIN customers c ON c.id=u.customer_id WHERE u.email=$1 AND u.signup_source='public' AND c.balance_nanos=0 AND c.reserved_nanos=0 FOR UPDATE OF u,c",[process.argv[1]])).rows[0];
      if(!u)return;
      for(const table of ['wallet_ledger','requests','api_keys'])if((await c.query('SELECT 1 FROM '+table+' WHERE customer_id=$1',[u.customer_id])).rows.length)throw new Error('Account was used; cleanup skipped');
      for(const table of ['sessions','auth_tokens','invitations'])await c.query('DELETE FROM '+table+' WHERE user_id=$1',[u.id]);
      await c.query('DELETE FROM users WHERE id=$1',[u.id]);await c.query('DELETE FROM customers WHERE id=$1',[u.customer_id]);
    }).then(()=>db.close()).catch(async()=>{await db.close();process.exitCode=1;});
  `,
      email,
    ],
    { stdio: "pipe" },
  );
  assert.equal(
    cleanup.status,
    0,
    "Smoke account cleanup failed; no funded account was removed",
  );
}
