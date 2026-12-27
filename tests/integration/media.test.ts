import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { resolve, sep } from "node:path";
import { rm } from "node:fs/promises";
import { createApplication } from "../../apps/api/src/app";
import { CONTEXT, type AppContext } from "../../apps/api/src/context";
import { Database } from "../../apps/api/src/core/database";
import type { Principal } from "../../apps/api/src/core/contracts";
import { usd, decimalUsd } from "../../apps/api/src/core/money";
import {
  validateDownloadUrl,
  isPublicAddress,
  downloadMedia,
} from "../../apps/api/src/media/download";
import { png, startKie } from "../fixtures/kie";

const schema = `test_${randomUUID().replaceAll("-", "")}`,
  directory = resolve(".local", `test-media-${randomUUID()}`);
const db = new Database(
  process.env.TEST_DATABASE_URL ??
    "postgres://gateway:local-tests-only@127.0.0.1:55432/gateway_test",
  schema,
);
let kie: Awaited<ReturnType<typeof startKie>>,
  app: Awaited<ReturnType<typeof createApplication>>,
  ctx: AppContext,
  owner: Principal,
  other: Principal,
  key: string,
  server: any;
beforeAll(async () => {
  kie = await startKie();
  app = await createApplication(
    {
      databaseUrl: "unused",
      databaseSchema: schema,
      appSecret: "fixture-media-secret-0123456789-abcdefghijk",
      publicUrl: "http://localhost:8080",
      port: 0,
      atmoBaseUrl: kie.baseUrl,
      atmoKey: "",
      kieBaseUrl: kie.baseUrl,
      kieKey: "fixture-kie-key",
      redisUrl: "",
      storageEndpoint: "",
      storageBucket: "media",
      storageAccessKey: "",
      storageSecretKey: "",
      production: false,
      mediaDirectory: directory,
    },
    { db },
  );
  ctx = app.get(CONTEXT);
  server = app.getHttpAdapter().getInstance();
  await ctx.auth.createOwner(
    "owner@media.test",
    "Owner-password-123!",
    "Owner",
  );
  owner = (
    await ctx.auth.authenticateSession(
      (await ctx.auth.login("owner@media.test", "Owner-password-123!")).token,
    )
  ).principal;
  const created = await ctx.auth.createCustomer(owner, {
    name: "Other",
    email: "other@media.test",
  });
  await ctx.auth.activate(created.activationToken, "Other-password-123!");
  other = (
    await ctx.auth.authenticateSession(
      (await ctx.auth.login("other@media.test", "Other-password-123!")).token,
    )
  ).principal;
  key = (
    await ctx.auth.createApiKey(owner, {
      name: "Media tests",
      rpm: 500,
      concurrency: 20,
    })
  ).key;
  await ctx.ledger.credit(
    owner,
    owner.customerId,
    "10",
    "media-funds",
    "Fixture tests",
  );
  await ctx.catalog.upsert(owner, {
    id: "image-studio",
    label: "Image studio",
    kind: "image",
    provider: "kie",
    upstreamId: "private/image-model",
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
});
afterAll(async () => {
  await app?.close();
  await kie?.close();
  await db.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  await db.close();
  if (!directory.startsWith(resolve(".local") + sep))
    throw new Error("Unsafe test cleanup path");
  await rm(directory, { recursive: true, force: true });
});

describe("durable media state and white-label delivery", () => {
  it("keeps history and queued-job recovery readable beyond conversation-token expiry", async () => {
    const old = await ctx.media.create(owner, {
      model: "image-studio",
      prompt: "Old completed job",
    });
    await ctx.media.process(old.id);
    const queued = await ctx.media.create(owner, {
      model: "image-studio",
      prompt: "Old queued job",
    });
    await db.query(
      "UPDATE requests SET lease_until=now()-interval '1 second' WHERE id=(SELECT request_id FROM media_jobs WHERE id=$1)",
      [queued.id],
    );
    await ctx.ledger.recoverAbandoned();
    expect(
      (
        await db.query(
          "SELECT status FROM requests WHERE id=(SELECT request_id FROM media_jobs WHERE id=$1)",
          [queued.id],
        )
      ).rows[0].status,
    ).toBe("reserved");
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + 8 * 86400_000);
    try {
      expect((await ctx.media.get(owner, old.id)).status).toBe("succeeded");
      expect(
        (await ctx.media.list(owner)).some((j: any) => j.id === old.id),
      ).toBe(true);
      await ctx.media.process(queued.id);
      expect((await ctx.media.get(owner, queued.id)).status).toBe("succeeded");
    } finally {
      clock.mockRestore();
    }
  });
  it("creates once across duplicate requests and concurrent worker deliveries", async () => {
    const initialBalance = await ctx.ledger.balance(owner.customerId);
    const before = kie.creates;
    const first = await ctx.media.create(
      owner,
      {
        model: "image-studio",
        prompt: "A test landscape",
        options: { aspect_ratio: "16:9" },
      },
      "same-image",
    );
    const duplicate = await ctx.media.create(
      owner,
      {
        model: "image-studio",
        prompt: "A test landscape",
        options: { aspect_ratio: "16:9" },
      },
      "same-image",
    );
    expect(duplicate.id).toBe(first.id);
    await Promise.all([
      ctx.media.process(first.id),
      ctx.media.process(first.id),
    ]);
    expect(kie.creates - before).toBe(1);
    const complete = await ctx.media.get(owner, first.id);
    expect(complete.status).toBe("succeeded");
    expect(complete.result.url).toMatch(
      /^http:\/\/localhost:8080\/media\/assets\//,
    );
    expect(JSON.stringify(complete)).not.toMatch(
      /kie|private\/image|127\.0\.0\.1/,
    );
    const url = new URL(complete.result.url);
    const file = await server.inject({
      method: "GET",
      url: url.pathname + url.search,
    });
    expect(file.statusCode).toBe(200);
    expect(file.rawPayload).toEqual(png);
    expect(file.headers["x-provider-name"]).toBeUndefined();
    expect(file.headers.location).toBeUndefined();
    await ctx.media.process(first.id);
    expect(kie.creates - before).toBe(1);
    const balance = await ctx.ledger.balance(owner.customerId);
    expect(balance.balance).toBe(
      decimalUsd(usd(initialBalance.balance) - 13_000_000n),
    );
  });
  it("enforces ownership and validates generation options before reserving money", async () => {
    const job = await ctx.media.create(owner, {
      model: "image-studio",
      prompt: "Owner image",
    });
    await expect(ctx.media.get(other, job.id)).rejects.toMatchObject({
      status: 404,
    });
    await expect(
      ctx.media.create(owner, {
        model: "image-studio",
        prompt: "Bad option",
        options: { arbitrary_internal_parameter: "oops" },
      }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      ctx.media.create(owner, {
        model: "image-studio",
        prompt: "Bad aspect ratio",
        options: { aspect_ratio: "100:1" },
      }),
    ).rejects.toMatchObject({ status: 400 });
    await ctx.media.process(job.id);
  });
  it("never re-creates a task after an ambiguous accepted create response", async () => {
    const before = kie.creates,
      job = await ctx.media.create(owner, {
        model: "image-studio",
        prompt: "fixture-ambiguous",
      });
    await ctx.media.process(job.id);
    await ctx.media.process(job.id);
    expect(kie.creates - before).toBe(1);
    expect((await ctx.media.get(owner, job.id)).status).toBe("unknown");
    const row = (
      await db.query(
        "SELECT status FROM requests WHERE id=(SELECT request_id FROM media_jobs WHERE id=$1)",
        [job.id],
      )
    ).rows[0];
    expect(row.status).toBe("pending_settlement");
  });
  it("releases funds only on a confirmed failed task and hides the raw failure", async () => {
    const before = await ctx.ledger.balance(owner.customerId),
      job = await ctx.media.create(owner, {
        model: "image-studio",
        prompt: "fixture-fail",
      });
    await ctx.media.process(job.id);
    const result = await ctx.media.get(owner, job.id);
    expect(result.status).toBe("failed");
    expect(JSON.stringify(result)).not.toContain("kie");
    expect((await ctx.ledger.balance(owner.customerId)).balance).toBe(
      before.balance,
    );
  });
  it("recovers a failed settlement after storing an asset without recreating the paid task", async () => {
    const before = kie.creates,
      job = await ctx.media.create(owner, {
        model: "image-studio",
        prompt: "Recover settlement",
      });
    await db.query(`CREATE FUNCTION fixture_block_settle() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.status='settled' THEN RAISE EXCEPTION 'fixture settlement unavailable'; END IF; RETURN NEW; END; $$;
      CREATE TRIGGER fixture_block BEFORE UPDATE ON requests FOR EACH ROW EXECUTE FUNCTION fixture_block_settle();`);
    try {
      await ctx.media.process(job.id);
    } finally {
      await db.query(
        "DROP TRIGGER fixture_block ON requests; DROP FUNCTION fixture_block_settle();",
      );
    }
    await ctx.media.process(job.id);
    const row = (
      await db.query(
        "SELECT status FROM requests WHERE id=(SELECT request_id FROM media_jobs WHERE id=$1)",
        [job.id],
      )
    ).rows[0];
    expect(row.status).toBe("settled");
    expect(kie.creates - before).toBe(1);
  });
  it("requires valid signatures for public asset URLs", async () => {
    const list = await ctx.media.list(owner),
      job = list.find((item: any) => item.status === "succeeded");
    const url = new URL(job.result.url);
    url.searchParams.set("token", "forged");
    expect(
      (await server.inject({ method: "GET", url: url.pathname + url.search }))
        .statusCode,
    ).toBe(403);
  });
  it("waits for a generated image over a real HTTP connection after the request body finishes", async () => {
    await app.listen(0, "127.0.0.1");
    const port = (server.server.address() as any).port;
    const pending = fetch(`http://127.0.0.1:${port}/v1/images/generations`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: "image-studio",
        prompt: "HTTP facade image",
      }),
    });
    let id: string | undefined;
    for (let i = 0; i < 50 && !id; i++) {
      id = (
        await db.query(
          "SELECT j.id FROM media_jobs j JOIN requests r ON r.id=j.request_id WHERE r.protocol='images' ORDER BY j.created_at DESC LIMIT 1",
        )
      ).rows[0]?.id;
      if (!id) await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(id).toBeDefined();
    await ctx.media.process(id!);
    const response = await pending;
    expect(response.status).toBe(200);
    expect(((await response.json()) as any).data[0].url).toMatch(
      /^http:\/\/localhost:8080\/media\/assets\//,
    );
  });
});

describe("download and upload security", () => {
  it("downloads an approved provider result with its DNS address pinned", async () => {
    const result = await downloadMedia(`${kie.baseUrl}/output.png`, {
      allowedHosts: [],
      production: false,
      allowPrivateOrigin: kie.baseUrl,
    });
    expect(result.body).toEqual(png);
  });
  it("rejects private IPv4, IPv6 and credential-bearing/unapproved download URLs", async () => {
    for (const address of [
      "127.0.0.1",
      "10.0.0.1",
      "169.254.169.254",
      "192.168.1.1",
      "::1",
      "::ffff:127.0.0.1",
      "fd00::1",
    ])
      expect(isPublicAddress(address)).toBe(false);
    expect(isPublicAddress("1.1.1.1")).toBe(true);
    await expect(
      validateDownloadUrl("http://127.0.0.1/private", {
        allowedHosts: ["127.0.0.1"],
        production: true,
      }),
    ).rejects.toBeDefined();
    await expect(
      validateDownloadUrl("https://user:password@example.com/file", {
        allowedHosts: ["example.com"],
        production: true,
      }),
    ).rejects.toBeDefined();
    await expect(
      validateDownloadUrl("https://unapproved.example/file", {
        allowedHosts: ["example.com"],
        production: true,
      }),
    ).rejects.toBeDefined();
  });
  it("stores uploads under our IDs and rejects executable image content", async () => {
    const image = await ctx.media.upload(owner, png, "image/png");
    expect(image.id).toMatch(/^upload_/);
    expect(image.url).toContain("/media/assets/");
    await expect(
      ctx.media.upload(
        owner,
        Buffer.from('<svg onload="alert(1)"/>'),
        "image/svg+xml",
      ),
    ).rejects.toMatchObject({ status: 400 });
  });
});
