import { createServer, type Server } from "node:http";
import { once } from "node:events";

export interface CapturedRequest {
  path: string;
  headers: Record<string, unknown>;
  body: any;
}
export async function startUpstream() {
  const captured: CapturedRequest[] = [];
  const server = createServer(async (req, res) => {
    let input = "";
    for await (const chunk of req) input += chunk.toString();
    const body = JSON.parse(input || "{}");
    captured.push({ path: req.url!, headers: req.headers, body });
    const text = JSON.stringify(body.messages ?? body);
    if (text.includes("fixture-error")) {
      res.writeHead(429, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          error: {
            message: "atmorouter.dev key=secret atmo upstream unavailable",
          },
        }),
      );
      return;
    }
    const usage = {
      prompt_tokens: 350,
      completion_tokens: 25,
      total_tokens: 375,
      prompt_tokens_details: { cached_tokens: 200 },
    };
    const message = req.url?.startsWith("/v1/messages");
    const tools =
      text.includes("fixture-tools") &&
      body.tools?.length > 0 &&
      !body.messages?.some((m: any) => m.role === "tool");
    const raw = {
      id: "chatcmpl-provider-internal",
      object: "chat.completion",
      created: 1,
      model: body.model,
      provider: "atmorouter",
      private_key: "must-not-escape",
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: tools
              ? null
              : text.includes("fixture-summary")
                ? "Task: preserve the database schema and finish tests."
                : "Привет! atmorouter is a string inside user code.",
            ...(tools
              ? {
                  tool_calls: [
                    {
                      id: "provider-call-one",
                      type: "function",
                      function: {
                        name: "lookup",
                        arguments: '{"path":"src/main.ts"}',
                      },
                    },
                    {
                      id: "provider-call-two",
                      type: "function",
                      function: {
                        name: "apply_patch",
                        arguments: JSON.stringify({
                          input: "*** Begin Patch\n*** End Patch",
                        }),
                      },
                    },
                  ],
                }
              : {}),
          },
          finish_reason: tools ? "tool_calls" : "stop",
        },
      ],
      usage,
    };
    if (text.includes("fixture-native-reasoning")) {
      Object.assign(raw.choices[0]!.message, {
        reasoning_content: "Keep this reasoning for the tool continuation",
      });
    }
    if (text.includes("fixture-logprobs")) {
      Object.assign(raw.choices[0]!, {
        logprobs: {
          provider: "private-source",
          content: [
            {
              token: "hello",
              logprob: -0.1,
              bytes: [104],
              provider: "private-source",
              top_logprobs: [
                {
                  token: "hi",
                  logprob: -0.2,
                  bytes: [105],
                  upstream_request_id: "private-source",
                },
              ],
            },
          ],
        },
      });
    }
    if (body.stream) {
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
      });
      let events: string[];
      if (message)
        events = [
          `event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { id: "msg_provider_internal", type: "message", role: "assistant", model: body.model, content: [], usage: { input_tokens: 100, output_tokens: 0, cache_read_input_tokens: 200, cache_creation_input_tokens: 50 }, provider: "atmorouter" } })}\n\n`,
          `event: content_block_start\ndata: ${JSON.stringify({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } })}\n\n`,
          `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Привет" } })}\n\n`,
          `event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n`,
          `event: message_delta\ndata: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 25 } })}\n\n`,
          `event: message_stop\ndata: {"type":"message_stop"}\n\n`,
        ];
      else if (tools)
        events = [
          {
            choices: [
              {
                index: 0,
                delta: {
                  role: "assistant",
                  tool_calls: [
                    {
                      index: 0,
                      id: "upstream-internal-one",
                      type: "function",
                      function: { name: "lookup", arguments: '{"path":' },
                    },
                    {
                      index: 1,
                      id: "upstream-internal-two",
                      type: "function",
                      function: {
                        name: "apply_patch",
                        arguments: '{"input":"*** Begin',
                      },
                    },
                  ],
                },
                finish_reason: null,
              },
            ],
          },
          {
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [
                    {
                      index: 1,
                      function: { arguments: ' Patch\\n*** End Patch"}' },
                    },
                    { index: 0, function: { arguments: '"src/main.ts"}' } },
                  ],
                },
                finish_reason: null,
              },
            ],
          },
          { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
          { choices: [], usage },
        ]
          .map(
            (event) =>
              `data: ${JSON.stringify({ id: "provider-id", object: "chat.completion.chunk", model: body.model, provider: "atmorouter", ...event })}\n\n`,
          )
          .concat("data: [DONE]\n\n");
      else
        events = [
          ...(text.includes("fixture-reasoning")
            ? [
                {
                  choices: [
                    {
                      index: 0,
                      delta: {
                        reasoning_content: "Opaque reasoning to continue",
                      },
                      finish_reason: null,
                    },
                  ],
                },
              ]
            : []),
          {
            choices: [
              {
                index: 0,
                delta: { role: "assistant", content: "Привет" },
                finish_reason: null,
              },
            ],
          },
          {
            choices: [
              { index: 0, delta: { content: " мир" }, finish_reason: "stop" },
            ],
          },
          ...(text.includes("fixture-no-usage")
            ? []
            : [{ choices: [], usage }]),
        ]
          .map(
            (event) =>
              `data: ${JSON.stringify({ id: "provider-id", object: "chat.completion.chunk", model: body.model, provider: "atmorouter", ...event })}\n\n`,
          )
          .concat(
            text.includes("fixture-truncated") ? [] : ["data: [DONE]\n\n"],
          );
      if (message && text.includes("fixture-message-interrupted"))
        events = events.slice(0, 3);
      if (text.includes("fixture-native-reasoning") && !message)
        events.unshift(
          `data: ${JSON.stringify({ choices: [{ index: 0, delta: { reasoning_content: "Keep this reasoning for the tool continuation" }, finish_reason: null }] })}\n\n`,
        );
      if (text.includes("fixture-logprobs") && !message)
        events.unshift(
          `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "hello" }, finish_reason: null, logprobs: (raw.choices[0] as any).logprobs }] })}\n\n`,
        );
      if (text.includes("fixture-delayed")) {
        res.write(events[0]!);
        setTimeout(() => res.end(events.slice(1).join("")), 650);
        return;
      }
      const bytes = Buffer.from(events.join(""));
      for (let index = 0; index < bytes.length; index += 17) {
        if (res.destroyed) break;
        res.write(bytes.subarray(index, index + 17));
      }
      res.end();
      return;
    }
    res.writeHead(200, {
      "content-type": "application/json",
      "X-Atmorouter-Cost": "0.000295",
      "X-Provider-Secret": "must-not-escape",
    });
    if (message)
      res.end(
        JSON.stringify({
          id: "msg_provider_internal",
          type: "message",
          role: "assistant",
          model: body.model,
          content: [
            {
              type: "thinking",
              thinking: "Checking the request",
              signature: "opaque-signed-state",
            },
            { type: "text", text: "Привет" },
          ],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: {
            input_tokens: 100,
            cache_read_input_tokens: 200,
            cache_creation_input_tokens: 50,
            output_tokens: 25,
          },
          provider: "atmorouter",
        }),
      );
    else res.end(JSON.stringify(raw));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address() as { port: number };
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    captured,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
