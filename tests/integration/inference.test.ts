import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { createApplication } from "../../apps/api/src/app";
import { CONTEXT, type AppContext } from "../../apps/api/src/context";
import { Database } from "../../apps/api/src/core/database";
import type { Principal } from "../../apps/api/src/core/contracts";
import { startUpstream } from "../fixtures/upstream";

let upstream: Awaited<ReturnType<typeof startUpstream>>,
  app: Awaited<ReturnType<typeof createApplication>>,
  ctx: AppContext,
  server: any,
  key: string,
  owner: Principal,
  other: Principal;
const schema = `test_${randomUUID().replaceAll("-", "")}`;
const db = new Database(
  process.env.TEST_DATABASE_URL ??
    "postgres://gateway:local-tests-only@127.0.0.1:55432/gateway_test",
  schema,
);
const auth = () => ({ authorization: `Bearer ${key}` });
beforeAll(async () => {
  upstream = await startUpstream();
  app = await createApplication(
    {
      databaseUrl: "unused",
      databaseSchema: schema,
      appSecret: "fixture-long-encryption-and-key-secret-0123456789",
      publicUrl: "http://localhost:8080",
      port: 0,
      atmoBaseUrl: upstream.baseUrl,
      atmoKey: "server-upstream-fixture-key",
      kieBaseUrl: upstream.baseUrl,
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
  ctx = app.get(CONTEXT);
  server = app.getHttpAdapter().getInstance();
  await ctx.auth.createOwner(
    "owner@inference.test",
    "Owner-password-123!",
    "Owner",
  );
  owner = (
    await ctx.auth.authenticateSession(
      (await ctx.auth.login("owner@inference.test", "Owner-password-123!"))
        .token,
    )
  ).principal;
  const created = await ctx.auth.createCustomer(owner, {
    name: "Other",
    email: "other@inference.test",
  });
  await ctx.auth.activate(created.activationToken, "Other-password-123!");
  other = (
    await ctx.auth.authenticateSession(
      (await ctx.auth.login("other@inference.test", "Other-password-123!"))
        .token,
    )
  ).principal;
  key = (
    await ctx.auth.createApiKey(owner, {
      name: "Tests",
      rpm: 500,
      concurrency: 20,
    })
  ).key;
  await ctx.ledger.credit(
    owner,
    owner.customerId,
    "10",
    "inference-funds",
    "Fixture integration",
  );
  await ctx.catalog.upsert(owner, {
    id: "coding-main",
    label: "Coding main",
    kind: "text",
    provider: "atmorouter",
    upstreamId: "private/upstream-model",
    enabled: true,
    contextLength: 200000,
    maxOutputTokens: 8192,
    capabilities: {
      tools: true,
      customTools: true,
      images: true,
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
});
afterAll(async () => {
  await app?.close();
  await upstream?.close();
  await db.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  await db.close();
});

describe("native text API contracts", () => {
  it("retains the reservation after Messages ends with only provisional usage", async () => {
    const response = await server.inject({
      method: "POST",
      url: "/v1/messages",
      headers: auth(),
      payload: {
        model: "coding-main",
        messages: [{ role: "user", content: "fixture-message-interrupted" }],
        max_tokens: 64,
        stream: true,
      },
    });
    expect(response.body).toContain("event: error");
    expect(response.body).not.toContain("event: message_stop");
    const row = (
      await db.query("SELECT status,charged_nanos FROM requests WHERE id=$1", [
        response.headers["x-request-id"],
      ])
    ).rows[0];
    expect(row).toMatchObject({
      status: "pending_settlement",
      charged_nanos: null,
    });
  });
  it("reserves the full permitted input budget for images and rejects unsupported expanding input", async () => {
    for (const [url, payload] of [
      [
        "/v1/chat/completions",
        {
          messages: [
            {
              role: "user",
              content: [
                {
                  type: "image_url",
                  image_url: { url: "https://example.test/large.png" },
                },
              ],
            },
          ],
          max_tokens: 64,
        },
      ],
      [
        "/v1/responses",
        {
          input: [
            {
              role: "user",
              content: [
                {
                  type: "input_image",
                  image_url: "https://example.test/large.png",
                },
              ],
            },
          ],
          max_output_tokens: 64,
        },
      ],
      [
        "/v1/messages",
        {
          messages: [
            {
              role: "user",
              content: [
                {
                  type: "image",
                  source: {
                    type: "url",
                    url: "https://example.test/large.png",
                  },
                },
              ],
            },
          ],
          max_tokens: 64,
        },
      ],
    ] as const) {
      const response = await server.inject({
        method: "POST",
        url,
        headers: auth(),
        payload: {
          model: "coding-main",
          ...payload,
          ...(url === "/v1/messages" ? {} : { store: false }),
        },
      });
      expect(response.statusCode, response.body).toBe(200);
      const row = (
        await db.query("SELECT reserved_nanos FROM requests WHERE id=$1", [
          response.headers["x-request-id"],
        ])
      ).rows[0];
      expect(BigInt(row.reserved_nanos)).toBeGreaterThanOrEqual(324_896_000n);
    }
    const before = upstream.captured.length;
    const invalid = await server.inject({
      method: "POST",
      url: "/v1/chat/completions",
      headers: auth(),
      payload: {
        model: "coding-main",
        messages: [
          {
            role: "user",
            content: [
              {
                type: "input_audio",
                input_audio: { data: "opaque", format: "wav" },
              },
            ],
          },
        ],
        max_tokens: 64,
      },
    });
    expect(invalid.statusCode).toBe(400);
    expect(upstream.captured).toHaveLength(before);
  });
  it("strips nested logprob metadata in JSON and SSE while retaining standard token data", async () => {
    for (const stream of [false, true]) {
      const response = await server.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: auth(),
        payload: {
          model: "coding-main",
          messages: [{ role: "user", content: "fixture-logprobs" }],
          max_tokens: 64,
          stream,
        },
      });
      expect(response.statusCode).toBe(200);
      expect(response.body).not.toContain("private-source");
      expect(response.body).toContain('"token":"hello"');
      expect(response.body).toContain('"logprob":-0.1');
    }
  });
  it("preserves native Chat reasoning through tool turns in JSON and SSE", async () => {
    for (const stream of [false, true]) {
      const response = await server.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: auth(),
        payload: {
          model: "coding-main",
          messages: [
            { role: "user", content: "fixture-native-reasoning fixture-tools" },
          ],
          tools: [
            {
              type: "function",
              function: { name: "lookup", parameters: { type: "object" } },
            },
          ],
          max_tokens: 64,
          stream,
        },
      });
      expect(response.body).toContain(
        '"reasoning_content":"Keep this reasoning for the tool continuation"',
      );
      if (!stream) {
        const assistant = response.json().choices[0].message;
        const follow = await server.inject({
          method: "POST",
          url: "/v1/chat/completions",
          headers: auth(),
          payload: {
            model: "coding-main",
            max_tokens: 64,
            messages: [
              {
                role: "user",
                content: "fixture-native-reasoning fixture-tools",
              },
              assistant,
              ...assistant.tool_calls.map((c: any) => ({
                role: "tool",
                tool_call_id: c.id,
                content: "done",
              })),
            ],
          },
        });
        expect(follow.statusCode).toBe(200);
        expect(
          upstream.captured.at(-1)!.body.messages[1].reasoning_content,
        ).toBe(assistant.reasoning_content);
      }
    }
  });
  it("lists public models without internal route metadata", async () => {
    const response = await server.inject({
      method: "GET",
      url: "/v1/models",
      headers: auth(),
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      object: "list",
      data: [{ id: "coding-main", object: "model" }],
    });
    expect(response.body).not.toMatch(
      /private\/upstream|atmorouter|server-upstream/,
    );
  });
  it("replaces credentials, preserves user text and returns only public OpenAI metadata", async () => {
    const response = await server.inject({
      method: "POST",
      url: "/v1/chat/completions",
      headers: auth(),
      payload: {
        model: "coding-main",
        messages: [{ role: "user", content: "Привет" }],
        max_tokens: 64,
      },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().choices[0].message.content).toBe(
      "Привет! atmorouter is a string inside user code.",
    );
    expect(response.json().model).toBe("coding-main");
    expect(response.json().id).toMatch(/^chatcmpl_/);
    expect(response.json().usage.prompt_tokens_details.cached_tokens).toBe(200);
    expect(response.json().provider).toBeUndefined();
    expect(response.json().private_key).toBeUndefined();
    expect(response.headers["x-atmorouter-cost"]).toBeUndefined();
    expect(response.headers["x-provider-secret"]).toBeUndefined();
    expect(upstream.captured.at(-1)!.headers.authorization).toBe(
      "Bearer server-upstream-fixture-key",
    );
    expect(upstream.captured.at(-1)!.body.model).toBe("private/upstream-model");
    expect(upstream.captured.at(-1)!.headers.authorization).not.toContain(key);
  });
  it("supports both Messages paths/auth forms and preserves signed thinking and cache markers", async () => {
    const system = [
      {
        type: "text",
        text: "Stable instructions",
        cache_control: { type: "ephemeral" },
      },
    ];
    const messages = [
      {
        role: "assistant",
        content: [
          {
            type: "thinking",
            thinking: "Keep state",
            signature: "signed-input",
          },
          { type: "text", text: "Ready" },
        ],
      },
      { role: "user", content: "Привет" },
    ];
    for (const [url, headers] of [
      ["/v1/messages", auth()],
      ["/api/ai/v1/messages", { "x-api-key": key }],
    ] as const) {
      const response = await server.inject({
        method: "POST",
        url,
        headers: { ...headers, "anthropic-version": "2023-06-01" },
        payload: { model: "coding-main", max_tokens: 64, system, messages },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        type: "message",
        role: "assistant",
        model: "coding-main",
        content: [
          { type: "thinking", signature: "opaque-signed-state" },
          { type: "text", text: "Привет" },
        ],
      });
      expect(upstream.captured.at(-1)!.body.system).toEqual(system);
      expect(upstream.captured.at(-1)!.body.messages).toEqual(messages);
      expect(response.json().provider).toBeUndefined();
    }
  });
  it("sanitizes upstream errors and uses Anthropic error shape for Messages", async () => {
    const response = await server.inject({
      method: "POST",
      url: "/v1/messages",
      headers: auth(),
      payload: {
        model: "coding-main",
        max_tokens: 64,
        messages: [{ role: "user", content: "fixture-error" }],
      },
    });
    expect(response.statusCode).toBe(429);
    expect(response.json()).toMatchObject({
      type: "error",
      error: { type: "rate_limit_error" },
    });
    expect(response.body).not.toMatch(/atmorouter|secret|kie/);
  });
  it("preserves native stream termination and cached usage in both protocols", async () => {
    const chat = await server.inject({
      method: "POST",
      url: "/v1/chat/completions",
      headers: auth(),
      payload: {
        model: "coding-main",
        messages: [{ role: "user", content: "Привет" }],
        max_tokens: 64,
        stream: true,
      },
    });
    expect(chat.body).toContain("Привет");
    expect(chat.body).toContain("data: [DONE]");
    expect(chat.body).toContain('"cached_tokens":200');
    expect(chat.body).not.toMatch(/provider-id|private\/upstream/);
    const messages = await server.inject({
      method: "POST",
      url: "/api/ai/v1/messages",
      headers: auth(),
      payload: {
        model: "coding-main",
        messages: [{ role: "user", content: "Привет" }],
        max_tokens: 64,
        stream: true,
      },
    });
    expect(messages.body).toContain("event: message_stop");
    expect(messages.body).toContain('"cache_read_input_tokens":200');
    expect(messages.body).not.toContain("[DONE]");
  });
  it("reserves the cache-write upper rate when it exceeds the ordinary input rate", async () => {
    const template = await ctx.catalog.resolve("coding-main", owner);
    await ctx.catalog.upsert(owner, {
      ...template,
      id: "write-heavy",
      pricing: { ...template.pricing, cacheWrite: "1000" },
    });
    const response = await server.inject({
      method: "POST",
      url: "/v1/messages",
      headers: auth(),
      payload: {
        model: "write-heavy",
        messages: [{ role: "user", content: "Привет" }],
        max_tokens: 64,
      },
    });
    expect(response.statusCode).toBe(200);
    const row = (
      await db.query("SELECT reserved_nanos FROM requests WHERE id=$1", [
        response.headers["x-request-id"],
      ])
    ).rows[0];
    // Even the fixed 512-token safety envelope may be cache-written: $0.512 * 1.30.
    expect(BigInt(row.reserved_nanos) >= 665_600_000n).toBe(true);
  });
});

describe("Responses bridge and context", () => {
  it("scopes supplied prompt-cache keys to the customer while keeping repeats stable", async () => {
    const payload = {
      model: "coding-main",
      input: "Hello",
      max_output_tokens: 64,
      store: false,
      prompt_cache_key: "same-client-key",
    };
    await server.inject({
      method: "POST",
      url: "/v1/responses",
      headers: auth(),
      payload,
    });
    const first = upstream.captured.at(-1)!.body.prompt_cache_key;
    await server.inject({
      method: "POST",
      url: "/v1/responses",
      headers: auth(),
      payload,
    });
    expect(upstream.captured.at(-1)!.body.prompt_cache_key).toBe(first);
    await ctx.ledger.credit(
      owner,
      other.customerId,
      "1",
      "other-cache-funds",
      "Cache isolation fixture",
    );
    const otherKey = (
      await ctx.auth.createApiKey(other, { name: "Cache isolation" })
    ).key;
    const response = await server.inject({
      method: "POST",
      url: "/v1/responses",
      headers: { authorization: `Bearer ${otherKey}` },
      payload,
    });
    expect(response.statusCode).toBe(200);
    expect(upstream.captured.at(-1)!.body.prompt_cache_key).not.toBe(first);
  });
  it("consumes Codex client_metadata without forwarding it or changing model context", async () => {
    const response = await server.inject({
      method: "POST",
      url: "/v1/responses",
      headers: auth(),
      payload: {
        model: "coding-main",
        input: "Hello",
        max_output_tokens: 64,
        store: false,
        client_metadata: {
          session_id: "fixture-session",
          thread_id: "fixture-thread",
        },
      },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().client_metadata).toBeUndefined();
    expect(upstream.captured.at(-1)!.body.client_metadata).toBeUndefined();
  });
  it("round-trips function and custom tool calls with public IDs and intact arguments", async () => {
    const response = await server.inject({
      method: "POST",
      url: "/v1/responses",
      headers: auth(),
      payload: {
        model: "coding-main",
        input: "fixture-tools",
        max_output_tokens: 128,
        store: true,
        tools: [
          {
            type: "function",
            name: "lookup",
            parameters: {
              type: "object",
              properties: { path: { type: "string" } },
            },
          },
          {
            type: "custom",
            name: "apply_patch",
            description: "Apply a patch",
            format: { type: "text" },
          },
        ],
      },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body).toMatchObject({
      object: "response",
      model: "coding-main",
      status: "completed",
    });
    expect(body.output[0]).toMatchObject({
      type: "function_call",
      name: "lookup",
      arguments: '{"path":"src/main.ts"}',
    });
    expect(body.output[1]).toMatchObject({
      type: "custom_tool_call",
      name: "apply_patch",
      input: "*** Begin Patch\n*** End Patch",
    });
    expect(JSON.stringify(body)).not.toMatch(
      /provider-call|private\/upstream|provider-internal/,
    );
    const follow = await server.inject({
      method: "POST",
      url: "/v1/responses",
      headers: auth(),
      payload: {
        model: "coding-main",
        previous_response_id: body.id,
        max_output_tokens: 64,
        instructions: "New system instruction",
        input: [
          {
            type: "function_call_output",
            call_id: body.output[0].call_id,
            output: "file content",
          },
          {
            type: "custom_tool_call_output",
            call_id: body.output[1].call_id,
            output: "Patch applied",
          },
        ],
      },
    });
    expect(follow.statusCode).toBe(200);
    const sent = upstream.captured.at(-1)!.body.messages;
    expect(sent.filter((m: any) => m.role === "tool")).toHaveLength(2);
    expect(sent[0]).toMatchObject({
      role: "system",
      content: "New system instruction",
    });
    const stored = await server.inject({
      method: "GET",
      url: `/v1/responses/${body.id}`,
      headers: auth(),
    });
    expect(stored.statusCode).toBe(200);
    const otherKey = (await ctx.auth.createApiKey(other, { name: "Other" }))
      .key;
    expect(
      (
        await server.inject({
          method: "GET",
          url: `/v1/responses/${body.id}`,
          headers: { authorization: `Bearer ${otherKey}` },
        })
      ).statusCode,
    ).toBe(404);
  });
  it("honors store=false and rejects foreign encrypted state instead of dropping it", async () => {
    const response = await server.inject({
      method: "POST",
      url: "/v1/responses",
      headers: auth(),
      payload: {
        model: "coding-main",
        input: "A private request",
        max_output_tokens: 64,
        store: false,
      },
    });
    expect(response.statusCode).toBe(200);
    expect(
      (
        await db.query("SELECT id FROM stored_responses WHERE id=$1", [
          response.json().id,
        ])
      ).rows,
    ).toHaveLength(0);
    const bad = await server.inject({
      method: "POST",
      url: "/v1/responses",
      headers: auth(),
      payload: {
        model: "coding-main",
        max_output_tokens: 64,
        input: [{ type: "compaction", encrypted_content: "foreign-token" }],
      },
    });
    expect(bad.statusCode).toBe(400);
  });
  it("emits ordered Responses events for fragmented parallel custom/function arguments", async () => {
    const response = await server.inject({
      method: "POST",
      url: "/v1/responses",
      headers: auth(),
      payload: {
        model: "coding-main",
        input: "fixture-tools",
        max_output_tokens: 128,
        stream: true,
        store: false,
        tools: [
          { type: "function", name: "lookup", parameters: { type: "object" } },
          { type: "custom", name: "apply_patch" },
        ],
      },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("text/event-stream");
    const events = response.body
      .split("\n\n")
      .filter(Boolean)
      .map((s: string) => JSON.parse(s.split("\ndata: ")[1]));
    expect(events[0].type).toBe("response.created");
    expect(events.at(-1).type).toBe("response.completed");
    expect(events.at(-1).response.output[0].arguments).toBe(
      '{"path":"src/main.ts"}',
    );
    expect(events.at(-1).response.output[1].input).toBe(
      "*** Begin Patch\n*** End Patch",
    );
    expect(
      events.some(
        (e: any) => e.type === "response.custom_tool_call_input.delta",
      ),
    ).toBe(true);
    expect(response.body).not.toMatch(
      /private\/upstream|upstream-internal|provider-id/,
    );
  });
  it("does not turn a truncated stream into success and keeps missing usage reserved", async () => {
    const response = await server.inject({
      method: "POST",
      url: "/v1/responses",
      headers: auth(),
      payload: {
        model: "coding-main",
        input: "fixture-truncated fixture-no-usage",
        max_output_tokens: 64,
        stream: true,
        store: false,
      },
    });
    expect(response.body).not.toContain("event: response.completed");
    expect(response.body).toContain("event: response.failed");
    const record = (
      await db.query("SELECT status,error_code FROM requests WHERE id=$1", [
        response.headers["x-request-id"],
      ])
    ).rows[0];
    expect(record).toMatchObject({ status: "pending_settlement" });
  });
  it("keeps streamed reasoning and message item indexes consistent with completed output", async () => {
    const response = await server.inject({
      method: "POST",
      url: "/v1/responses",
      headers: auth(),
      payload: {
        model: "coding-main",
        input: "fixture-reasoning",
        max_output_tokens: 64,
        stream: true,
        store: false,
      },
    });
    const events = response.body
      .split("\n\n")
      .filter(Boolean)
      .map((s: string) => JSON.parse(s.split("\ndata: ")[1]));
    const complete = events.at(-1).response;
    const text = events.find(
      (e: any) => e.type === "response.output_text.delta",
    );
    expect(complete.output[text.output_index].id).toBe(text.item_id);
    const reasoning = complete.output.find(
      (item: any) => item.type === "reasoning",
    );
    expect(reasoning.encrypted_content).toMatch(/^gw1\./);
    const replay = await server.inject({
      method: "POST",
      url: "/v1/responses",
      headers: auth(),
      payload: {
        model: "coding-main",
        input: [...complete.output, { role: "user", content: "Continue" }],
        max_output_tokens: 64,
        store: false,
      },
    });
    expect(replay.statusCode).toBe(200);
    expect(
      upstream.captured
        .at(-1)!
        .body.messages.find((m: any) => m.role === "assistant")
        .reasoning_content,
    ).toBe("Opaque reasoning to continue");
  });
  it("compacts context into owner-bound opaque state that can be replayed", async () => {
    const compact = await server.inject({
      method: "POST",
      url: "/v1/responses/compact",
      headers: auth(),
      payload: {
        model: "coding-main",
        input: [
          {
            role: "user",
            content: "fixture-summary. Never change database schema.",
          },
          { role: "assistant", content: "Understood" },
          { role: "user", content: "Continue tests" },
        ],
      },
    });
    expect(compact.statusCode).toBe(200);
    expect(compact.json().object).toBe("response.compaction");
    const item = compact
      .json()
      .output.find((o: any) => o.type === "compaction");
    expect(item.encrypted_content).toBeTypeOf("string");
    expect(item.encrypted_content).not.toContain("database");
    const resumed = await server.inject({
      method: "POST",
      url: "/v1/responses",
      headers: auth(),
      payload: {
        model: "coding-main",
        input: [...compact.json().output, { role: "user", content: "Finish" }],
        max_output_tokens: 64,
        store: false,
      },
    });
    expect(resumed.statusCode).toBe(200);
    expect(JSON.stringify(upstream.captured.at(-1)!.body.messages)).toContain(
      "database schema",
    );
    const otherKey = (
      await ctx.auth.createApiKey(other, { name: "Compaction other" })
    ).key;
    const denied = await server.inject({
      method: "POST",
      url: "/v1/responses",
      headers: { authorization: `Bearer ${otherKey}` },
      payload: {
        model: "coding-main",
        input: compact.json().output,
        max_output_tokens: 64,
      },
    });
    expect(denied.statusCode).toBe(400);
  });
});
