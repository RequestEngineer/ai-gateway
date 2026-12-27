import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { AuthService } from "../../apps/api/src/core/auth.service";
import { LedgerService } from "../../apps/api/src/core/ledger.service";
import { AuthMailQueue } from "../../apps/api/src/core/auth-mail-queue";
import { createApplication } from "../../apps/api/src/app";
import { CONTEXT, type AppContext } from "../../apps/api/src/context";
import { Database } from "../../apps/api/src/core/database";

const schema = `test_${randomUUID().replaceAll("-", "")}`;
const db = new Database(
  process.env.TEST_DATABASE_URL ??
    "postgres://gateway:local-tests-only@127.0.0.1:55432/gateway_test",
  schema,
);
const letters: any[] = [];
const mailer = {
  enabled: true,
  fail: false,
  gate: undefined as Promise<void> | undefined,
  async send(message: any) {
    if (this.gate) await this.gate;
    if (this.fail) throw new Error("private SMTP password");
    letters.push(message);
  },
};
let app: Awaited<ReturnType<typeof createApplication>>,
  ctx: AppContext,
  server: any,
  ip = 1;
const password = "Customer-password-123!";
async function holdUser(email: string) {
  let ready!: (id: number) => void, release!: () => void;
  const started = new Promise<number>((resolve) => (ready = resolve)),
    gate = new Promise<void>((resolve) => (release = resolve));
  const finished = db.transaction(async (client) => {
    await client.query("SELECT id FROM users WHERE email=$1 FOR UPDATE", [
      email,
    ]);
    ready((await client.query("SELECT pg_backend_pid() AS id")).rows[0].id);
    await gate;
  });
  const pid = await started;
  return {
    release,
    finished,
    async waiting(count: number) {
      for (let i = 0; i < 150; i++) {
        const row = (
          await db.query(
            "WITH RECURSIVE waiters(pid) AS (SELECT pid FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid)) UNION SELECT a.pid FROM pg_stat_activity a JOIN waiters w ON w.pid=ANY(pg_blocking_pids(a.pid))) SELECT count(*)::integer AS n FROM waiters",
            [pid],
          )
        ).rows[0];
        if (row.n >= count) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error("Expected controlled user-row contention");
    },
  };
}
const post = async (
  path: string,
  payload: any,
  headers: any = {},
  remoteAddress = `198.51.100.${ip++}`,
) => {
  const response = await server.inject({
    method: "POST",
    url: "/api/auth/" + path,
    payload,
    headers,
    remoteAddress,
  });
  await (ctx as any).mailQueue?.dispatchPending();
  return response;
};
const token = (email: string, kind = "verify") =>
  new URLSearchParams(
    new URL(
      letters.findLast((m) => m.to === email && m.kind === kind).url,
    ).hash.slice(1),
  ).get("token");
async function register(email: string) {
  const r = await post("register", { email, password });
  expect(r.statusCode, r.body).toBe(202);
  return token(email);
}
beforeAll(async () => {
  app = await createApplication(
    {
      databaseUrl: "unused",
      databaseSchema: schema,
      appSecret: "fixture-registration-secret-0123456789abcdefgh",
      publicUrl: "http://localhost:8080",
      port: 0,
      atmoBaseUrl: "https://atmorouter.dev",
      atmoKey: "",
      kieBaseUrl: "https://api.kie.ai",
      kieKey: "",
      redisUrl: "",
      storageEndpoint: "",
      storageBucket: "media",
      storageAccessKey: "",
      storageSecretKey: "",
      production: false,
    },
    { db, mailer },
  );
  ctx = app.get(CONTEXT);
  server = app.getHttpAdapter().getInstance();
  await ctx.auth.createOwner(
    "owner@signup.test",
    "Owner-password-123!",
    "Owner",
  );
});
afterAll(async () => {
  await app?.close();
  await db.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  await db.close();
});

describe("self-service identity", () => {
  it("requires email and password confirmation before issuing a customer session with zero funds", async () => {
    const email = "new@signup.test",
      raw = await register(email);
    expect((await post("login", { email, password })).statusCode).toBe(403);
    const wrong = await post("verify-email", {
      token: raw,
      password: "Someone-elses-password!",
    });
    expect(wrong.statusCode).toBe(400);
    expect(
      (await post("verify-email", { token: raw, password })).statusCode,
    ).toBe(200);
    expect(
      (await post("verify-email", { token: raw, password })).statusCode,
    ).toBe(400);
    const login = await post("login", { email, password });
    expect(login.statusCode).toBe(201);
    expect(login.json().user.role).toBe("customer");
    const headers = {
      cookie: String(login.headers["set-cookie"]).split(";")[0],
    };
    const overview = await server.inject({
      url: "/api/dashboard/overview",
      headers,
    });
    expect(overview.json().wallet).toEqual({
      balance: "0.000000000",
      reserved: "0.000000000",
      available: "0.000000000",
    });
    expect(
      (await server.inject({ url: "/api/admin/customers", headers }))
        .statusCode,
    ).toBe(403);
    expect(
      await ctx.auth.listApiKeys(
        (await ctx.auth.authenticateSession(headers.cookie.split("=")[1]))
          .principal,
      ),
    ).toHaveLength(0);
    const stored = (await db.query("SELECT token_hash FROM auth_tokens")).rows;
    expect(JSON.stringify(stored)).not.toContain(raw);
  });
  it("does not overwrite an existing password or expose account existence or raw links", async () => {
    const email = "duplicate@signup.test";
    await register(email);
    const count = letters.length;
    const duplicate = await post("register", {
      email,
      password: "Attacker-password-123!",
    });
    const unknown = await post("forgot-password", {
      email: "absent@signup.test",
    });
    expect(duplicate.statusCode).toBe(202);
    expect(duplicate.json()).toEqual(unknown.json());
    expect(duplicate.headers["set-cookie"]).toBeUndefined();
    expect(letters).toHaveLength(count);
    expect(duplicate.body).not.toMatch(/token|duplicate@|verify-email/);
    expect(
      (await post("verify-email", { token: token(email), password }))
        .statusCode,
    ).toBe(200);
    expect(
      (await post("login", { email, password: "Attacker-password-123!" }))
        .statusCode,
    ).toBe(401);
  });
  it("creates only one wallet under simultaneous registration", async () => {
    const email = "race@signup.test";
    const results = await Promise.all([
      post("register", { email, password }),
      post("register", { email, password }),
    ]);
    expect(results.map((r) => r.statusCode)).toEqual([202, 202]);
    expect(
      (await db.query("SELECT id FROM users WHERE email=$1", [email])).rows,
    ).toHaveLength(1);
    expect(letters.filter((m) => m.to === email)).toHaveLength(1);
  });
  it("expires links and limits resend while replacing old confirmation tokens", async () => {
    const email = "expire@signup.test",
      old = await register(email),
      count = letters.length;
    expect((await post("resend-verification", { email })).statusCode).toBe(202);
    expect(letters).toHaveLength(count);
    await db.query(
      "UPDATE auth_attempts SET window_started_at=now()-interval '2 hours'",
    );
    expect((await post("resend-verification", { email })).statusCode).toBe(202);
    const fresh = token(email);
    expect(fresh).not.toBe(old);
    expect(
      (await post("verify-email", { token: old, password })).statusCode,
    ).toBe(400);
    await db.query(
      "UPDATE auth_tokens SET expires_at=now()-interval '1 second' WHERE token_hash=$1",
      [ctx.auth.hash(fresh!)],
    );
    expect(
      (await post("verify-email", { token: fresh, password })).statusCode,
    ).toBe(400);
  });
  it("recovers through email, invalidates sessions and purpose-bound links, and retains issued API keys", async () => {
    const email = "recover@signup.test",
      verify = await register(email);
    await post("verify-email", { token: verify, password });
    const login = await ctx.auth.login(email, password);
    const principal = (await ctx.auth.authenticateSession(login.token))
      .principal;
    const key = await ctx.auth.createApiKey(principal, {
      name: "Retained key",
    });
    expect((await post("forgot-password", { email })).statusCode).toBe(202);
    const reset = token(email, "reset");
    expect(
      (await post("verify-email", { token: reset, password })).statusCode,
    ).toBe(400);
    const next = "Replacement-password-123!";
    expect(
      (await post("reset-password", { token: reset, password: next }))
        .statusCode,
    ).toBe(200);
    expect(
      (await post("reset-password", { token: reset, password: next }))
        .statusCode,
    ).toBe(400);
    await expect(
      ctx.auth.authenticateSession(login.token),
    ).rejects.toMatchObject({ status: 401 });
    expect((await post("login", { email, password })).statusCode).toBe(401);
    expect((await post("login", { email, password: next })).statusCode).toBe(
      201,
    );
    expect((await ctx.auth.authenticateApiKey(key.key)).customerId).toBe(
      principal.customerId,
    );
  });
  it("allows the email owner to recover a pre-registered unverified account", async () => {
    const email = "squat@signup.test",
      old = await register(email);
    await post("forgot-password", { email });
    expect(
      (
        await post("reset-password", {
          token: token(email, "reset"),
          password: "Email-owner-password-123!",
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (await post("verify-email", { token: old, password })).statusCode,
    ).toBe(400);
    expect((await post("login", { email, password })).statusCode).toBe(401);
    expect(
      (await post("login", { email, password: "Email-owner-password-123!" }))
        .statusCode,
    ).toBe(201);
  });
  it("requires current password and CSRF for password changes and logs out every session", async () => {
    const email = "change@signup.test",
      raw = await register(email);
    await post("verify-email", { token: raw, password });
    const a = await ctx.auth.login(email, password),
      b = await ctx.auth.login(email, password);
    const headers = {
      cookie: "gateway_session=" + a.token,
      "x-csrf-token": a.csrfToken,
    };
    expect(
      (
        await post(
          "change-password",
          { currentPassword: password, password: "Changed-password-123!" },
          { cookie: headers.cookie },
        )
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await post(
          "change-password",
          {
            currentPassword: "Incorrect-password!",
            password: "Changed-password-123!",
          },
          headers,
        )
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await post(
          "change-password",
          { currentPassword: password, password: "Changed-password-123!" },
          headers,
        )
      ).statusCode,
    ).toBe(200);
    for (const s of [a, b])
      await expect(ctx.auth.authenticateSession(s.token)).rejects.toMatchObject(
        { status: 401 },
      );
    const c = await ctx.auth.login(email, "Changed-password-123!");
    expect(
      (
        await post(
          "logout-all",
          {},
          { cookie: "gateway_session=" + c.token, "x-csrf-token": c.csrfToken },
        )
      ).statusCode,
    ).toBe(200);
    await expect(ctx.auth.authenticateSession(c.token)).rejects.toMatchObject({
      status: 401,
    });
  });
  it("cannot unblock an account through recovery or replay an invitation after password change", async () => {
    const email = "blocked@signup.test";
    await register(email);
    await post("forgot-password", { email });
    await db.query(
      "UPDATE customers SET status='blocked' WHERE id=(SELECT customer_id FROM users WHERE email=$1)",
      [email],
    );
    expect(
      (await post("reset-password", { token: token(email, "reset"), password }))
        .statusCode,
    ).toBe(400);
    const owner = (
      await ctx.auth.authenticateSession(
        (await ctx.auth.login("owner@signup.test", "Owner-password-123!"))
          .token,
      )
    ).principal;
    const admin = await ctx.auth.createCustomer(owner, {
      email: "invited@signup.test",
      name: "Invited",
    });
    await ctx.auth.activate(admin.activationToken, password);
    const pending = await ctx.auth.newActivation(owner, admin.customerId);
    const invite = new URL(pending.activationUrl).searchParams.get("token")!;
    const session = await ctx.auth.login("invited@signup.test", password);
    await post(
      "change-password",
      { currentPassword: password, password: "Updated-invited-password!" },
      {
        cookie: "gateway_session=" + session.token,
        "x-csrf-token": session.csrfToken,
      },
    );
    await expect(
      ctx.auth.activate(invite, "Stale-password-123!"),
    ).rejects.toMatchObject({ status: 400 });
  });
  it("limits distinct-email registrations by client IP, validates inputs and sanitizes mail failures", async () => {
    for (let i = 0; i < 10; i++)
      expect(
        (
          await post(
            "forgot-password",
            { email: `absent${i}@signup.test` },
            {},
            "203.0.113.20",
          )
        ).statusCode,
      ).toBe(202);
    expect(
      (
        await post(
          "forgot-password",
          { email: "absent-x@signup.test" },
          {},
          "203.0.113.20",
        )
      ).statusCode,
    ).toBe(429);
    expect(
      (await post("register", { email: "bad", password })).statusCode,
    ).toBe(400);
    mailer.fail = true;
    try {
      const response = await post("register", {
        email: "smtp@signup.test",
        password,
      });
      expect(response.statusCode).toBe(202);
      expect(response.body).not.toMatch(/SMTP|private|password/);
    } finally {
      mailer.fail = false;
    }
    expect(
      (await post("login", { email: "smtp@signup.test", password })).statusCode,
    ).toBe(403);
  });
  it("preserves existing owner access, hides private catalogue metadata and enforces origin", async () => {
    expect(
      (
        await post("login", {
          email: "owner@signup.test",
          password: "Owner-password-123!",
        })
      ).statusCode,
    ).toBe(201);
    expect(
      (
        await post(
          "register",
          { email: "origin@signup.test", password },
          { origin: "https://attacker.test" },
        )
      ).statusCode,
    ).toBe(403);
    const config = await server.inject({ url: "/api/auth/config" });
    expect(config.json()).toMatchObject({ registrationEnabled: true });
    const models = await server.inject({ url: "/api/public/models" });
    expect(models.statusCode).toBe(200);
    expect(models.body).not.toMatch(/atmorouter|wholesale|upstream/);
  });
  it("keeps delivery outcomes private and returns before a delayed SMTP operation completes", async () => {
    const email = "privacy@signup.test";
    await register(email);
    mailer.fail = true;
    try {
      const responses = await Promise.all([
        post("forgot-password", { email }),
        post("forgot-password", { email: "unknown-private@signup.test" }),
        post("resend-verification", { email: "owner@signup.test" }),
        post("resend-verification", { email: "blocked@signup.test" }),
      ]);
      expect(responses.map((r) => r.statusCode)).toEqual([202, 202, 202, 202]);
      expect(responses.every((r) => r.body === responses[0].body)).toBe(true);
    } finally {
      mailer.fail = false;
    }
    let release!: () => void;
    mailer.gate = new Promise<void>((resolve) => (release = resolve));
    try {
      const response = await Promise.race([
        server.inject({
          method: "POST",
          url: "/api/auth/register",
          payload: { email: "delayed@signup.test", password },
          remoteAddress: "198.51.100.220",
        }),
        new Promise<any>((resolve) =>
          setTimeout(() => resolve({ statusCode: "blocked-by-smtp" }), 1000),
        ),
      ]);
      expect(response.statusCode).toBe(202);
    } finally {
      release();
      mailer.gate = undefined;
      await (ctx as any).mailQueue?.dispatchPending();
    }
  });
  it("delivers a usable confirmation after SMTP failure and same-form registration retry without changing the password", async () => {
    const email = "retry@signup.test";
    mailer.fail = true;
    try {
      await post("register", { email, password });
    } finally {
      mailer.fail = false;
    }
    if ((ctx as any).mailQueue)
      await db.query(
        "UPDATE auth_mail_outbox SET next_attempt_at=now() WHERE status='queued'",
      );
    const retry = await post("register", { email, password });
    expect(retry.statusCode).toBe(202);
    expect(letters.some((m) => m.to === email)).toBe(true);
    expect(
      (await post("verify-email", { token: token(email), password }))
        .statusCode,
    ).toBe(200);
  });
  it("recovers an abandoned encrypted email delivery lease with another queue instance", async () => {
    const email = "outbox-recovery@signup.test";
    mailer.fail = true;
    try {
      expect((await post("register", { email, password })).statusCode).toBe(
        202,
      );
    } finally {
      mailer.fail = false;
    }
    const row = (
      await db.query(
        "SELECT o.* FROM auth_mail_outbox o JOIN users u ON u.id=o.user_id WHERE u.email=$1",
        [email],
      )
    ).rows[0];
    expect(row.status).toBe("queued");
    expect(row.payload_encrypted).not.toMatch(/verify-email|outbox-recovery/);
    await db.query(
      "UPDATE auth_mail_outbox SET status='sending',lease_until=now()-interval '1 second',next_attempt_at=now() WHERE token_hash=$1",
      [row.token_hash],
    );
    const recovery = new AuthMailQueue(db, ctx.auth, mailer);
    try {
      await recovery.dispatchPending();
    } finally {
      await recovery.close();
    }
    expect(letters.some((m) => m.to === email)).toBe(true);
    expect(
      (await post("verify-email", { token: token(email), password }))
        .statusCode,
    ).toBe(200);
    expect(
      (
        await db.query(
          "SELECT payload_encrypted FROM auth_mail_outbox WHERE token_hash=$1",
          [row.token_hash],
        )
      ).rows[0].payload_encrypted,
    ).toBeNull();
  });
  it("serializes token replacement ahead of a waiting old-token consumption", async () => {
    const email = "replace-race@signup.test";
    const old = await register(email);
    await db.query("DELETE FROM auth_attempts WHERE scope=$1", [
      ctx.auth.hash("mail-cooldown:verify:" + email),
    ]);
    const lock = await holdUser(email);
    let replacing: Promise<any>, consuming: Promise<any>;
    try {
      replacing = ctx.onboarding.requestEmail(
        { email },
        "192.0.2.10",
        "verify",
      );
      await lock.waiting(1);
      consuming = ctx.onboarding
        .verify({ token: old, password }, "192.0.2.11")
        .catch((error) => error);
      await lock.waiting(2);
    } finally {
      lock.release();
      await lock.finished;
    }
    await replacing!;
    expect(await consuming!).toMatchObject({ status: 400 });
    await ctx.mailQueue.dispatchPending();
    expect(
      (await post("verify-email", { token: token(email), password }))
        .statusCode,
    ).toBe(200);
  });
  it("allows exactly one concurrent reset to consume a token", async () => {
    const email = "reset-race@signup.test";
    await register(email);
    await post("forgot-password", { email });
    const raw = token(email, "reset");
    const lock = await holdUser(email);
    let first: Promise<any>, second: Promise<any>;
    const reset = () =>
      ctx.onboarding
        .reset(
          { token: raw, password: "Concurrent-reset-password!" },
          `192.0.2.${ip++}`,
        )
        .then(
          () => 200,
          (error) => error.status,
        );
    try {
      first = reset();
      await lock.waiting(1);
      second = reset();
      await lock.waiting(2);
    } finally {
      lock.release();
      await lock.finished;
    }
    expect([await first!, await second!].sort()).toEqual([200, 400]);
    expect(
      (await post("login", { email, password: "Concurrent-reset-password!" }))
        .statusCode,
    ).toBe(201);
  });
  it("revokes a session from a login queued immediately before password change", async () => {
    const email = "session-race@signup.test";
    const raw = await register(email);
    await post("verify-email", { token: raw, password });
    const principal = (
      await ctx.auth.authenticateSession(
        (await ctx.auth.login(email, password)).token,
      )
    ).principal;
    const lock = await holdUser(email);
    let login: Promise<any>, change: Promise<any>;
    try {
      login = ctx.auth.login(email, password);
      await lock.waiting(1);
      change = ctx.onboarding.changePassword(principal, {
        currentPassword: password,
        password: "After-race-password-123!",
      });
      await lock.waiting(2);
    } finally {
      lock.release();
      await lock.finished;
    }
    const session = await login!;
    await change!;
    await expect(
      ctx.auth.authenticateSession(session.token),
    ).rejects.toMatchObject({ status: 401 });
  });
  it("uses the nearest forwarded client with proxy trust enabled and ignores spoofed earlier hops", async () => {
    const proxyApp = await createApplication(
      { ...ctx.config, trustProxy: true },
      { db, mailer },
    );
    const proxy = proxyApp.getHttpAdapter().getInstance();
    try {
      const request = (actual: string, spoof: string) =>
        proxy.inject({
          method: "POST",
          url: "/api/auth/forgot-password",
          remoteAddress: "172.18.0.2",
          headers: { "x-forwarded-for": spoof + ", " + actual },
          payload: { email: "absent-proxy@signup.test" },
        });
      for (let i = 0; i < 10; i++)
        expect(
          (await request("203.0.113.77", `198.51.100.${i}`)).statusCode,
        ).toBe(202);
      expect((await request("203.0.113.77", "198.51.100.250")).statusCode).toBe(
        429,
      );
      expect((await request("203.0.113.78", "198.51.100.250")).statusCode).toBe(
        202,
      );
    } finally {
      await proxyApp.close();
    }
  });
  it("upgrades the baseline schema twice without changing funded wallets, keys, sessions or pending public accounts", async () => {
    const upgradeSchema = "upgrade_" + randomUUID().replaceAll("-", "");
    const legacy = new Database(
      process.env.TEST_DATABASE_URL ??
        "postgres://gateway:local-tests-only@127.0.0.1:55432/gateway_test",
      upgradeSchema,
    );
    const id = randomUUID(),
      customerId = randomUUID(),
      keyId = randomUUID(),
      rawKey = "sk-gw-" + "a".repeat(43),
      session = "legacy-session-token";
    try {
      await legacy.query(`CREATE SCHEMA "${upgradeSchema}"`);
      await legacy.query(
        await readFile("tests/fixtures/pre-registration-schema.sql", "utf8"),
      );
      await legacy.query(
        "INSERT INTO customers(id,name,balance_nanos,reserved_nanos) VALUES($1,'Legacy',10000000000,200000000)",
        [customerId],
      );
      await legacy.query(
        "INSERT INTO users(id,email,password_hash,role,customer_id) VALUES($1,'legacy@upgrade.test',$2,'customer',$3)",
        [id, await ctx.auth.passwordHash(password), customerId],
      );
      await legacy.query(
        "INSERT INTO wallet_ledger(id,customer_id,kind,amount_nanos,reference,reason) VALUES($1,$2,'credit',10000000000,'legacy-credit','Existing funds')",
        [randomUUID(), customerId],
      );
      await legacy.query(
        "INSERT INTO requests(id,customer_id,model_id,protocol,price_snapshot,reserved_nanos,body_hash) VALUES('req_legacy',$1,'coding-main','chat','{\"markupBps\":0}',200000000,'legacy')",
        [customerId],
      );
      await legacy.query(
        "INSERT INTO api_keys(id,customer_id,name,prefix,last4,secret_hash) VALUES($1,$2,'Legacy','sk-gw-','aaaa',$3)",
        [keyId, customerId, ctx.auth.hash(rawKey)],
      );
      await legacy.query(
        "INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at) VALUES($1,$2,'legacy-csrf',now()+interval '1 hour')",
        [ctx.auth.hash(session), id],
      );
      await legacy.init();
      const pendingId = randomUUID();
      await legacy.query(
        "INSERT INTO users(id,email,password_hash,role,customer_id,signup_source) VALUES($1,'pending@upgrade.test',$2,'customer',$3,'public')",
        [pendingId, await ctx.auth.passwordHash(password), customerId],
      );
      await legacy.init();
      const auth = new AuthService(
        legacy,
        ctx.config.appSecret,
        ctx.config.publicUrl,
      );
      expect(
        (await auth.authenticateSession(session)).principal.customerId,
      ).toBe(customerId);
      expect((await auth.authenticateApiKey(rawKey)).customerId).toBe(
        customerId,
      );
      expect(await new LedgerService(legacy).balance(customerId)).toEqual({
        balance: "10.000000000",
        reserved: "0.200000000",
        available: "9.800000000",
      });
      expect(
        (await legacy.query("SELECT id FROM wallet_ledger")).rows,
      ).toHaveLength(1);
      expect(
        (
          await legacy.query(
            "SELECT email_verified_at FROM users WHERE signup_source='public'",
          )
        ).rows[0].email_verified_at,
      ).toBeNull();
    } finally {
      await legacy.query(`DROP SCHEMA IF EXISTS "${upgradeSchema}" CASCADE`);
      await legacy.close();
    }
  });
});
