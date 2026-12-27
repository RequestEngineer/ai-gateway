import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { createApplication } from "../../apps/api/src/app";
import { CONTEXT, type AppContext } from "../../apps/api/src/context";
import { Database } from "../../apps/api/src/core/database";
import { startUpstream } from "./upstream";
import { startKie } from "./kie";

async function main() {
  const emails: any[] = [];
  const upstream = await startUpstream(),
    kie = await startKie(),
    schema = `e2e_${randomUUID().replaceAll("-", "")}`;
  const db = new Database(
    process.env.TEST_DATABASE_URL ??
      "postgres://gateway:local-tests-only@127.0.0.1:55432/gateway_test",
    schema,
  );
  const app = await createApplication(
    {
      databaseUrl: "unused",
      databaseSchema: schema,
      appSecret: "fixture-browser-secret-0123456789-abcdefghijk",
      publicUrl: "http://127.0.0.1:4310",
      port: 4311,
      atmoBaseUrl: upstream.baseUrl,
      atmoKey: "fixture-upstream-key",
      kieBaseUrl: kie.baseUrl,
      kieKey: "fixture-kie-key",
      redisUrl: "",
      storageEndpoint: "",
      storageBucket: "media",
      storageAccessKey: "",
      storageSecretKey: "",
      production: false,
      mediaDirectory: `.local/e2e-media-${schema}`,
      inlineMediaWorker: true,
    },
    {
      db,
      mailer: {
        enabled: true,
        async send(message) {
          emails.push(message);
        },
      },
    },
  );
  const mailbox=createServer((req,res)=>{const email=new URL(req.url!, 'http://localhost').searchParams.get('email');res.setHeader('content-type','application/json');res.end(JSON.stringify(emails.filter(m=>m.to===email)));});
  mailbox.listen(4312,'127.0.0.1');
  const ctx = app.get<AppContext>(CONTEXT);
  await ctx.auth.createOwner(
    "owner@example.test",
    "Owner-password-123!",
    "Основной аккаунт",
  );
  const owner = (
    await ctx.auth.authenticateSession(
      (await ctx.auth.login("owner@example.test", "Owner-password-123!")).token,
    )
  ).principal;
  await ctx.ledger.credit(
    owner,
    owner.customerId,
    "10",
    "browser-fixture-funds",
    "Browser test funds",
  );
  await ctx.catalog.upsert(owner, {
    id: "coding-main",
    label: "Coding main",
    kind: "text",
    provider: "atmorouter",
    upstreamId: "private/model",
    enabled: true,
    contextLength: 200000,
    maxOutputTokens: 8192,
    capabilities: {
      tools: true,
      customTools: true,
      cache: true,
      reasoning: true,
      structuredOutput: true,
    },
    markupBps: 3000,
    pricing: {
      input: "1",
      output: "5",
      cachedInput: "0.1",
      cacheWrite: "1.25",
      verified: true,
      billingMode: "verified_rates",
    },
  });
  await ctx.catalog.upsert(owner, {
    id: "image-studio",
    label: "Image studio",
    kind: "image",
    provider: "kie",
    upstreamId: "private/image",
    enabled: true,
    contextLength: 0,
    maxOutputTokens: 1,
    capabilities: {
      media: {
        defaults: { aspect_ratio: "1:1" },
        allowedParameters: { aspect_ratio: ["1:1", "16:9", "9:16"] },
      },
    },
    markupBps: 3000,
    pricing: { unit: "0.01", verified: true, billingMode: "verified_rates" },
  });
  await app.listen(4311, "127.0.0.1");
  console.info("Browser fixture gateway is ready on port 4311.");
  let stopping = false;
  const cleanup = async () => {
    if (stopping) return;
    stopping = true;
    await app.close();
    await upstream.close();
    await kie.close();
    mailbox.close();
    await db.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await db.close();
    process.exit(0);
  };
  process.on("SIGTERM", cleanup);
  process.on("SIGINT", cleanup);
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
