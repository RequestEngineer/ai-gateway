import { randomUUID } from "node:crypto";
import { writeFile, mkdir } from "node:fs/promises";
import { createApplication } from "../../apps/api/src/app";
import { CONTEXT, type AppContext } from "../../apps/api/src/context";
import { Database } from "../../apps/api/src/core/database";
import { startUpstream } from "./upstream";
import { startKie } from "./kie";

async function main() {
  const upstream = await startUpstream(),
    kie = await startKie(),
    schema = `smoke_${randomUUID().replaceAll("-", "")}`;
  const db = new Database(process.env.DATABASE_URL!, schema);
  const app = await createApplication(
    {
      databaseUrl: "unused",
      databaseSchema: schema,
      appSecret: process.env.APP_SECRET!,
      publicUrl: process.env.PUBLIC_URL ?? "http://127.0.0.1:8080",
      port: 3000,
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
      mediaDirectory: `.local/compose-media-${schema}`,
      inlineMediaWorker: true,
    },
    { db },
  );
  const ctx = app.get<AppContext>(CONTEXT);
  await ctx.auth.createOwner(
    "owner@example.test",
    "Owner-password-123!",
    "SDK smoke account",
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
    "smoke-fixture-funds",
    "Isolated SDK smoke funds",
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
        allowedParameters: { aspect_ratio: ["1:1", "16:9"] },
      },
    },
    markupBps: 3000,
    pricing: { unit: "0.01", verified: true, billingMode: "verified_rates" },
  });
  await mkdir(".local", { recursive: true });
  await writeFile(".local/smoke-schema.txt", schema);
  await app.listen(3000, "0.0.0.0");
  console.info(
    "Isolated SDK fixture API is ready. No real provider calls are made.",
  );
}
main().catch((error) => {
  console.error(error instanceof Error ? error.name : "Fixture startup failed");
  process.exitCode = 1;
});
