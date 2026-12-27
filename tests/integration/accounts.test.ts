import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { Database } from "../../apps/api/src/core/database";
import { AuthService } from "../../apps/api/src/core/auth.service";
import { LedgerService } from "../../apps/api/src/core/ledger.service";
import { CatalogService } from "../../apps/api/src/core/catalog.service";
import type { Principal } from "../../apps/api/src/core/contracts";
import { createApplication } from "../../apps/api/src/app";

const schema = `test_${randomUUID().replaceAll("-", "")}`;
const db = new Database(
  process.env.TEST_DATABASE_URL ??
    "postgres://gateway:local-tests-only@127.0.0.1:55432/gateway_test",
  schema,
);
const secret = "fixture-secret-not-for-real-deployment-0123456789";
let auth: AuthService,
  ledger: LedgerService,
  catalog: CatalogService,
  owner: Principal,
  alice: Principal,
  bob: Principal;

beforeAll(async () => {
  await db.init();
  auth = new AuthService(db, secret, "http://localhost:8080");
  ledger = new LedgerService(db);
  catalog = new CatalogService(db);
  const account = await auth.createOwner(
    "owner@example.test",
    "Owner-password-123!",
    "Owner",
  );
  owner = (
    await auth.authenticateSession(
      (await auth.login(account.email, "Owner-password-123!")).token,
    )
  ).principal;
  const a = await auth.createCustomer(owner, {
    name: "Alice",
    email: "alice@example.test",
  });
  const b = await auth.createCustomer(owner, {
    name: "Bob",
    email: "bob@example.test",
  });
  await auth.activate(a.activationToken, "Alice-password-123!");
  await auth.activate(b.activationToken, "Bob-password-123!");
  alice = (
    await auth.authenticateSession(
      (await auth.login("alice@example.test", "Alice-password-123!")).token,
    )
  ).principal;
  bob = (
    await auth.authenticateSession(
      (await auth.login("bob@example.test", "Bob-password-123!")).token,
    )
  ).principal;
});
afterAll(async () => {
  await db.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  await db.close();
});

describe("account and API-key isolation", () => {
  it("shows a key once, scopes lists and immediately revokes inference access", async () => {
    const created = await auth.createApiKey(alice, {
      name: "Coding",
      rpm: 30,
      concurrency: 2,
    });
    expect(created.key).toMatch(/^sk-gw-/);
    expect((await auth.authenticateApiKey(created.key)).customerId).toBe(
      alice.customerId,
    );
    const listed = await auth.listApiKeys(alice);
    expect(JSON.stringify(listed)).not.toContain(created.key);
    expect(listed.find((key: any) => key.id === created.id)).toMatchObject({
      name: "Coding",
      last4: created.key.slice(-4),
    });
    expect(await auth.listApiKeys(bob)).toEqual([]);
    await expect(auth.revokeApiKey(bob, created.id)).rejects.toMatchObject({
      status: 404,
    });
    await auth.revokeApiKey(alice, created.id);
    await expect(auth.authenticateApiKey(created.key)).rejects.toMatchObject({
      status: 401,
    });
  });
  it("rejects reused activation links and invalid CSRF values", async () => {
    const created = await auth.createCustomer(owner, {
      name: "Charlie",
      email: "charlie@example.test",
    });
    await auth.activate(created.activationToken, "Charlie-password-123!");
    await expect(
      auth.activate(created.activationToken, "Another-password-123!"),
    ).rejects.toMatchObject({ status: 400 });
    const session = await auth.login(
      "alice@example.test",
      "Alice-password-123!",
    );
    await expect(
      auth.authenticateSession(session.token, "wrong-csrf"),
    ).rejects.toMatchObject({ status: 403 });
    expect(
      (await auth.authenticateSession(session.token, session.csrfToken))
        .principal.customerId,
    ).toBe(alice.customerId);
    await auth.logout(session.token);
    await expect(auth.authenticateSession(session.token)).rejects.toMatchObject(
      { status: 401 },
    );
  });
  it("prevents a customer from creating accounts and rejects bad passwords without account enumeration", async () => {
    await expect(
      auth.createCustomer(alice, { name: "Hacker", email: "x@example.test" }),
    ).rejects.toMatchObject({ status: 403 });
    const first = await auth
      .login("alice@example.test", "wrong-password")
      .catch((e: any) => e);
    const second = await auth
      .login("missing@example.test", "wrong-password")
      .catch((e: any) => e);
    expect(first).toMatchObject({ status: 401, message: second.message });
  });
});

describe("transactional wallet", () => {
  it("applies an owner credit once and refuses a conflicting duplicate", async () => {
    await ledger.credit(
      owner,
      alice.customerId,
      "1.000000000",
      "credit-alice",
      "Test credit",
    );
    await ledger.credit(
      owner,
      alice.customerId,
      "1.000000000",
      "credit-alice",
      "Test credit",
    );
    expect(await ledger.balance(alice.customerId)).toMatchObject({
      balance: "1.000000000",
      reserved: "0.000000000",
      available: "1.000000000",
    });
    await expect(
      ledger.credit(owner, alice.customerId, "2", "credit-alice", "Different"),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      ledger.credit(alice, bob.customerId, "1", "not-owner", "No"),
    ).rejects.toMatchObject({ status: 403 });
  });
  it("serializes two concurrent reserves so their sum cannot exceed the wallet", async () => {
    const make = (id: string) =>
      ledger.reserve(alice, {
        requestId: id,
        model: "coding-main",
        protocol: "chat",
        maximumCostNanos: 700_000_000n,
        bodyHash: id,
        priceSnapshot: { markupBps: 3000 },
      });
    const results = await Promise.allSettled([
      make("req_concurrent_a"),
      make("req_concurrent_b"),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find(
      (r) => r.status === "rejected",
    ) as PromiseRejectedResult;
    expect(rejected.reason).toMatchObject({ status: 402 });
    const winner =
      results[0]!.status === "fulfilled"
        ? "req_concurrent_a"
        : "req_concurrent_b";
    await ledger.settle(winner, {
      wholesaleNanos: 100_000_000n,
      usage: {
        inputTokens: 10,
        cachedInputTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 20,
      },
    });
    await ledger.settle(winner, { wholesaleNanos: 100_000_000n });
    expect(await ledger.balance(alice.customerId)).toMatchObject({
      balance: "0.870000000",
      reserved: "0.000000000",
      available: "0.870000000",
    });
  });
  it("keeps interrupted usage reserved until settlement and permits no duplicate paid execution", async () => {
    const input = {
      requestId: "req_idempotent",
      model: "coding-main",
      protocol: "responses" as const,
      maximumCostNanos: 200_000_000n,
      idempotencyKey: "same-request",
      bodyHash: "same-body",
      priceSnapshot: { markupBps: 3000 },
    };
    expect((await ledger.reserve(alice, input)).isExisting).toBe(false);
    expect(
      (await ledger.reserve(alice, { ...input, requestId: "req_not_executed" }))
        .isExisting,
    ).toBe(true);
    await expect(
      ledger.reserve(alice, {
        ...input,
        requestId: "req_wrong",
        bodyHash: "different",
      }),
    ).rejects.toMatchObject({ status: 409 });
    await ledger.markPending("req_idempotent", "usage_missing");
    expect(await ledger.balance(alice.customerId)).toMatchObject({
      reserved: "0.200000000",
    });
    await ledger.settle("req_idempotent", { wholesaleNanos: 50_000_000n });
    expect(await ledger.balance(alice.customerId)).toMatchObject({
      balance: "0.805000000",
      reserved: "0.000000000",
    });
    await expect(ledger.request(bob, "req_idempotent")).rejects.toMatchObject({
      status: 404,
    });
    const record = await ledger.request(alice, "req_idempotent");
    expect(record).toMatchObject({ status: "settled", cost: "0.065000000" });
    expect(JSON.stringify(record)).not.toMatch(
      /wholesale|markupBps|atmorouter|snapshot/,
    );
  });
});

describe("crash recovery and audited reconciliation", () => {
  it("recovers expired text and orphaned media reservations without releasing money or replaying", async () => {
    await ledger.credit(
      owner,
      bob.customerId,
      "1",
      "crash-fixture",
      "Crash recovery",
    );
    await db.query("UPDATE customers SET concurrency=1 WHERE id=$1", [
      bob.customerId,
    ]);
    for (const protocol of ["chat", "media"]) {
      const id = `req_crash_${protocol}`;
      const input = {
        requestId: id,
        model: "coding-main",
        protocol,
        maximumCostNanos: 100_000_000n,
        bodyHash: id,
        idempotencyKey: id,
        priceSnapshot: { markupBps: 0 },
      };
      await ledger.reserve(bob, input);
      await db.query(
        "UPDATE requests SET lease_until=now()-interval '1 second' WHERE id=$1",
        [id],
      );
      await ledger.recoverAbandoned();
      expect(await ledger.request(bob, id)).toMatchObject({
        status: "pending_settlement",
        cost: null,
      });
      expect(
        (await ledger.reserve(bob, { ...input, requestId: id + "_retry" }))
          .isExisting,
      ).toBe(true);
      const next = id + "_next";
      await ledger.reserve(bob, {
        ...input,
        requestId: next,
        idempotencyKey: next,
      });
      await ledger.renewLease(next);
      await ledger.recoverAbandoned();
      expect((await ledger.request(bob, next)).status).toBe("reserved");
      await ledger.release(next);
    }
    expect((await ledger.balance(bob.customerId)).reserved).toBe("0.200000000");
  });
  it("commits manual settlement/release with audit atomically and permits idempotent retries", async () => {
    await db.query("UPDATE customers SET concurrency=100 WHERE id=$1", [
      bob.customerId,
    ]);
    for (const operation of ["settle", "release"] as const) {
      const id = "req_manual_" + operation;
      await ledger.reserve(bob, {
        requestId: id,
        model: "coding-main",
        protocol: "chat",
        maximumCostNanos: 100_000_000n,
        bodyHash: id,
        priceSnapshot: { markupBps: 0 },
      });
      const manual = { actor: owner, evidence: "Verified receipt fixture" };
      const invoke = () =>
        operation === "settle"
          ? ledger.settle(id, { wholesaleNanos: 10_000_000n, manual })
          : ledger.release(id, "operator_verified_no_charge", manual);
      await expect(invoke()).rejects.toMatchObject({ status: 409 });
      await ledger.markPending(id, "fixture");
      const before = await ledger.balance(bob.customerId);
      await db.query(`CREATE FUNCTION fixture_block_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action LIKE 'request.manual_%' THEN RAISE EXCEPTION 'fixture audit unavailable'; END IF; RETURN NEW; END; $$;
        CREATE TRIGGER fixture_audit BEFORE INSERT ON admin_audit FOR EACH ROW EXECUTE FUNCTION fixture_block_audit();`);
      try {
        await expect(invoke()).rejects.toThrow("fixture audit unavailable");
      } finally {
        await db.query(
          "DROP TRIGGER fixture_audit ON admin_audit; DROP FUNCTION fixture_block_audit();",
        );
      }
      expect(await ledger.balance(bob.customerId)).toEqual(before);
      expect((await ledger.request(bob, id)).status).toBe("pending_settlement");
      await invoke();
      await invoke();
      const rows = (
        await db.query(
          "SELECT actor_id,details FROM admin_audit WHERE target=$1 AND action LIKE 'request.manual_%'",
          [id],
        )
      ).rows;
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        actor_id: owner.userId,
        details: { evidence: manual.evidence },
      });
    }
  });
});

describe("versioned model pricing", () => {
  it("keeps the original route version immutable and publishes only retail prices", async () => {
    await catalog.upsert(owner, {
      id: "coding-main",
      label: "Coding main",
      kind: "text",
      provider: "atmorouter",
      upstreamId: "cc/private-model",
      enabled: true,
      contextLength: 200000,
      maxOutputTokens: 8192,
      capabilities: { tools: true, cache: true },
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
    const first = await catalog.resolve("coding-main", alice);
    await catalog.upsert(owner, { ...first, markupBps: 5000 });
    expect(first.markupBps).toBe(3000);
    expect((await catalog.resolve("coding-main", alice)).markupBps).toBe(5000);
    const publicRows = await catalog.listPublic(alice);
    expect(
      publicRows.find((m: any) => m.id === "coding-main").pricing.input,
    ).toBe("1.500000000");
    expect(JSON.stringify(publicRows)).not.toMatch(
      /cc\/private|atmorouter|verified_rates|wholesale/,
    );
    await expect(catalog.upsert(alice, first)).rejects.toMatchObject({
      status: 403,
    });
  });
});

describe("Nest HTTP authentication boundary", () => {
  it("enforces customer/owner roles and CSRF at the real registered routes", async () => {
    const app = await createApplication(
      {
        databaseUrl: "unused",
        databaseSchema: schema,
        appSecret: secret,
        publicUrl: "http://localhost:8080",
        port: 3000,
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
      { db },
    );
    const server = app.getHttpAdapter().getInstance();
    try {
      expect(
        (await server.inject({ method: "GET", url: "/api/dashboard/overview" }))
          .statusCode,
      ).toBe(401);
      const signedIn = await server.inject({
        method: "POST",
        url: "/api/auth/login",
        payload: {
          email: "alice@example.test",
          password: "Alice-password-123!",
        },
      });
      expect(signedIn.statusCode).toBe(201);
      const cookie = String(signedIn.headers["set-cookie"]).split(";")[0]!;
      const { csrfToken } = signedIn.json();
      const overview = await server.inject({
        method: "GET",
        url: "/api/dashboard/overview",
        headers: { cookie },
      });
      expect(overview.statusCode).toBe(200);
      expect(overview.json().wallet.available).toBe("0.805000000");
      expect(
        (
          await server.inject({
            method: "GET",
            url: "/api/admin/customers",
            headers: { cookie },
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await server.inject({
            method: "POST",
            url: "/api/dashboard/keys",
            headers: { cookie },
            payload: { name: "No CSRF" },
          })
        ).statusCode,
      ).toBe(403);
      const created = await server.inject({
        method: "POST",
        url: "/api/dashboard/keys",
        headers: { cookie, "x-csrf-token": csrfToken },
        payload: { name: "Browser key" },
      });
      expect(created.statusCode).toBe(201);
      expect(created.json().key).toMatch(/^sk-gw-/);
      expect(
        (
          await server.inject({
            method: "POST",
            url: "/api/auth/login",
            headers: { origin: "https://attacker.example" },
            payload: {
              email: "alice@example.test",
              password: "Alice-password-123!",
            },
          })
        ).statusCode,
      ).toBe(403);
    } finally {
      await app.close();
    }
  });
});
