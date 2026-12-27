import { describe, expect, it } from "vitest";
import {
  usd,
  decimalUsd,
  withMarkup,
  tokenCost,
} from "../../apps/api/src/core/money";
import { normalizeUsage, publicModel } from "../../apps/api/src/core/contracts";
import { GatewayError, errorBody } from "../../apps/api/src/core/errors";
import { parseSse } from "../../apps/api/src/core/sse";

describe("exact USD accounting", () => {
  it("preserves nanos and applies markup without floating-point drift", () => {
    expect(usd("0.100000001")).toBe(100000001n);
    expect(decimalUsd(withMarkup(usd("0.10"), 3000))).toBe("0.130000000");
    expect(decimalUsd(withMarkup(1n, 1))).toBe("0.000000002");
  });
  it.each(["-1", "NaN", "1e-3", "0.0000000001", "", "Infinity"])(
    "rejects unsafe money input %s",
    (value) => {
      expect(() => usd(value)).toThrow();
    },
  );
  it("prices cached input once and keeps the real cache discount", () => {
    const cost = tokenCost(
      {
        inputTokens: 1200,
        cachedInputTokens: 200,
        cacheWriteTokens: 0,
        outputTokens: 100,
      },
      {
        input: usd("0.5"),
        cachedInput: usd("0.05"),
        cacheWrite: usd("0.625"),
        output: usd("2"),
      },
    );
    expect(decimalUsd(cost)).toBe("0.000710000");
  });
});

describe("protocol boundaries", () => {
  it("normalizes Anthropic input excluding read/write cache into inclusive input", () => {
    expect(
      normalizeUsage("messages", {
        input_tokens: 100,
        cache_read_input_tokens: 200,
        cache_creation_input_tokens: 50,
        output_tokens: 25,
      }),
    ).toEqual({
      inputTokens: 350,
      cachedInputTokens: 200,
      cacheWriteTokens: 50,
      outputTokens: 25,
    });
    expect(
      normalizeUsage("chat", {
        prompt_tokens: 350,
        completion_tokens: 25,
        prompt_tokens_details: { cached_tokens: 200 },
      }),
    ).toEqual({
      inputTokens: 350,
      cachedInputTokens: 200,
      cacheWriteTokens: 0,
      outputTokens: 25,
    });
    expect(normalizeUsage("chat", undefined)).toBeUndefined();
  });
  it("does not serialize internal routing and wholesale pricing in model discovery", () => {
    const model = publicModel({
      id: "sonnet",
      contextLength: 200000,
      maxOutputTokens: 8192,
      provider: "atmorouter",
      upstreamId: "cc/internal-model",
      providerKey: "secret",
      wholesale: "0.01",
    } as any);
    expect(model).toEqual({
      id: "sonnet",
      object: "model",
      owned_by: "gateway",
      context_length: 200000,
      max_output_tokens: 8192,
    });
  });
  it("never echoes an upstream error payload into either public error protocol", () => {
    const upstream = new Error("atmorouter.dev: secret token, kie.ai payload");
    const chat = JSON.stringify(errorBody(upstream, "chat", "req_local"));
    const messages = JSON.stringify(
      errorBody(upstream, "messages", "req_local"),
    );
    expect(chat).not.toMatch(/atmorouter|kie\.ai|secret/);
    expect(messages).not.toMatch(/atmorouter|kie\.ai|secret/);
    expect(
      errorBody(
        new GatewayError(
          400,
          "invalid_request_error",
          "Unsupported parameter",
          "tools",
        ),
        "chat",
        "req_local",
      ),
    ).toEqual({
      error: {
        message: "Unsupported parameter",
        type: "invalid_request_error",
        param: "tools",
        code: "invalid_request_error",
      },
    });
  });
  it("parses fragmented Unicode and multiline SSE without leaking network chunk boundaries", async () => {
    const bytes = new TextEncoder().encode(
      ": ping\r\nevent: delta\r\ndata: Привет\r\ndata: мир\r\n\r\ndata: [DONE]\n\n",
    );
    async function* chunks() {
      for (let i = 0; i < bytes.length; i += 3) yield bytes.slice(i, i + 3);
    }
    const result = [];
    for await (const event of parseSse(chunks())) result.push(event);
    expect(result).toEqual([
      { event: "delta", data: "Привет\nмир" },
      { data: "[DONE]" },
    ]);
  });
});
