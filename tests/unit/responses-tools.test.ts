import { describe, it, expect } from "vitest";
import {
  responseTools,
  fromChatResponse,
  buildResponse,
  appendResponseInput,
  responseInput,
} from "../../apps/api/src/inference/responses";
import { ResponseState } from "../../apps/api/src/inference/state";
import type { ModelRoute, Principal } from "../../apps/api/src/core/contracts";
const principal: Principal = {
  customerId: "fixture-owner",
  role: "customer",
  rpm: 60,
  concurrency: 4,
};
const route = {
  id: "coding-main",
  upstreamId: "private/model",
  capabilities: { tools: true, customTools: true },
} as ModelRoute;
const state = new ResponseState({} as any, "fixture-namespace-state-secret");
describe("namespaced Responses tools", () => {
  it("flattens colliding namespace leaf names for chat and restores the public namespace", async () => {
    const body = {
      tools: [
        {
          type: "namespace",
          name: "agents",
          tools: [
            { type: "function", name: "spawn", parameters: { type: "object" } },
          ],
        },
        {
          type: "namespace",
          name: "workers",
          tools: [
            { type: "function", name: "spawn", parameters: { type: "object" } },
          ],
        },
      ],
      input: "Use the agent tool",
    };
    const input = await responseInput(body, principal, route, state);
    const [first, second] = input.tools.map((tool) => tool.function.name);
    expect(first).not.toBe(second);
    expect(first).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    const acc = fromChatResponse({
      choices: [
        {
          message: {
            content: null,
            tool_calls: [
              {
                id: "private",
                function: { name: first, arguments: '{"task":"read"}' },
              },
            ],
          },
          finish_reason: "tool_calls",
        },
      ],
    });
    const output = buildResponse(
      acc,
      "resp_local",
      body,
      route,
      input,
      principal,
      state,
    ).output;
    expect(output[0]).toMatchObject({
      type: "function_call",
      name: "spawn",
      namespace: "agents",
      arguments: '{"task":"read"}',
    });
    const messages: any[] = [];
    appendResponseInput(messages, output, principal, route.id, state);
    expect(messages[0].tool_calls[0].function.name).toBe(first);
  });
});
