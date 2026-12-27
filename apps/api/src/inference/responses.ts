import {
  object,
  publicUsage,
  type ModelRoute,
  type Principal,
} from "../core/contracts";
import type { TokenUsage } from "../core/money";
import { GatewayError } from "../core/errors";
import { ownId } from "./native";
import { ResponseState } from "./state";
import { createHash } from "node:crypto";

export interface ToolDescriptor {
  type: "function" | "custom";
  name: string;
  original: any;
  namespace?: string;
}
export interface ResponseInput {
  messages: any[];
  tools: any[];
  toolMap: Map<string, ToolDescriptor>;
  body: any;
}

function toolName(name: string, namespace?: string) {
  return namespace
    ? `gw_ns_${createHash("sha256").update(`${namespace}\0${name}`).digest("hex").slice(0, 40)}`
    : name;
}
export function responseTools(tools: unknown, route: ModelRoute) {
  if (tools !== undefined && !Array.isArray(tools))
    throw new GatewayError(
      400,
      "invalid_request_error",
      "tools must be an array.",
      "tools",
    );
  const toolMap = new Map<string, ToolDescriptor>(),
    converted: any[] = [];
  const flattened: { raw: any; namespace?: string; description?: string }[] =
    [];
  for (const raw of (tools as any[]) ?? []) {
    if (raw?.type === "namespace") {
      if (
        typeof raw.name !== "string" ||
        !/^[A-Za-z0-9_-]{1,64}$/.test(raw.name) ||
        !Array.isArray(raw.tools)
      )
        throw new GatewayError(
          400,
          "invalid_request_error",
          "Invalid tool namespace.",
          "tools",
        );
      for (const child of raw.tools)
        flattened.push({
          raw: child,
          namespace: raw.name,
          description: raw.description,
        });
    } else flattened.push({ raw });
  }
  if (flattened.length > 256)
    throw new GatewayError(
      400,
      "invalid_request_error",
      "Too many tools.",
      "tools",
    );
  for (const { raw, namespace, description } of flattened) {
    if (!["function", "custom"].includes(raw?.type))
      throw new GatewayError(
        400,
        "invalid_request_error",
        "This tool type is not supported by the selected model.",
        "tools",
      );
    if (
      !route.capabilities.tools ||
      (raw.type === "custom" && !route.capabilities.customTools)
    )
      throw new GatewayError(
        400,
        "invalid_request_error",
        "The selected model does not support this tool type.",
        "tools",
      );
    if (
      typeof raw.name !== "string" ||
      !/^[A-Za-z0-9_-]{1,64}$/.test(raw.name) ||
      toolMap.has(toolName(raw.name, namespace))
    )
      throw new GatewayError(
        400,
        "invalid_request_error",
        "Tool names must be unique valid identifiers.",
        "tools",
      );
    const name = toolName(raw.name, namespace);
    toolMap.set(name, {
      type: raw.type,
      name: raw.name,
      original: raw,
      ...(namespace ? { namespace } : {}),
    });
    const toolDescription = [
      namespace ? `${namespace}.${raw.name}: ${description ?? ""}` : null,
      raw.description,
    ]
      .filter(Boolean)
      .join("\n");
    if (raw.type === "function")
      converted.push({
        type: "function",
        function: {
          name,
          ...(toolDescription ? { description: toolDescription } : {}),
          parameters: raw.parameters ?? { type: "object", properties: {} },
          ...(raw.strict !== undefined ? { strict: raw.strict } : {}),
        },
      });
    else
      converted.push({
        type: "function",
        function: {
          name,
          description: [
            toolDescription,
            raw.format?.type === "grammar"
              ? `Input grammar (${raw.format.syntax}):\n${raw.format.definition}`
              : null,
          ]
            .filter(Boolean)
            .join("\n"),
          parameters: {
            type: "object",
            properties: { input: { type: "string" } },
            required: ["input"],
            additionalProperties: false,
          },
          strict: true,
        },
      });
  }
  return { tools: converted, toolMap };
}
function convertContent(content: any, role: string) {
  if (typeof content === "string" || content === null) return content;
  if (!Array.isArray(content))
    throw new GatewayError(
      400,
      "invalid_request_error",
      "Message content must be text or an array.",
      "input",
    );
  return content.map((part: any) => {
    if (
      ["input_text", "output_text", "text"].includes(part.type) &&
      typeof part.text === "string"
    )
      return {
        type: "text",
        text: part.text,
        ...(part.cache_control ? { cache_control: part.cache_control } : {}),
      };
    if (part.type === "input_image" && typeof part.image_url === "string")
      return {
        type: "image_url",
        image_url: {
          url: part.image_url,
          ...(part.detail ? { detail: part.detail } : {}),
        },
      };
    if (part.type === "refusal" && role === "assistant")
      return { type: "text", text: String(part.refusal ?? "") };
    throw new GatewayError(
      400,
      "invalid_request_error",
      "Unsupported message content type.",
      "input",
    );
  });
}
export function appendResponseInput(
  target: any[],
  input: any,
  principal: Principal,
  model: string,
  state: ResponseState,
) {
  const items =
    typeof input === "string" ? [{ role: "user", content: input }] : input;
  if (!Array.isArray(items))
    throw new GatewayError(
      400,
      "invalid_request_error",
      "input must be a string or array.",
      "input",
    );
  let reasoning: string | undefined;
  for (const item of items) {
    const type = item?.type;
    if (type === "compaction") {
      const compact = state.open(
        principal.customerId,
        model,
        "compaction",
        item.encrypted_content,
      );
      target.push(
        {
          role: "system",
          content: `Conversation working memory:\n${compact.summary}`,
        },
        ...(compact.recent ?? []),
      );
      continue;
    }
    if (type === "reasoning") {
      if (item.encrypted_content) {
        const restored = state.open<{ reasoning: string; placement?: string }>(
          principal.customerId,
          model,
          "reasoning",
          item.encrypted_content,
        );
        if (
          restored.placement === "previous" &&
          target.at(-1)?.role === "assistant"
        )
          target.at(-1).reasoning_content = restored.reasoning;
        else reasoning = restored.reasoning;
      } else if (item.summary?.length)
        throw new GatewayError(
          400,
          "invalid_request_error",
          "Reasoning state must originate from this service.",
          "input",
        );
      continue;
    }
    if (type === "function_call" || type === "custom_tool_call") {
      if (typeof item.call_id !== "string" || typeof item.name !== "string")
        throw new GatewayError(
          400,
          "invalid_request_error",
          "Invalid historical tool call.",
          "input",
        );
      let assistant = target.at(-1);
      if (!assistant || assistant.role !== "assistant") {
        assistant = { role: "assistant", content: null, tool_calls: [] };
        target.push(assistant);
      }
      assistant.tool_calls ??= [];
      assistant.tool_calls.push({
        id: item.call_id,
        type: "function",
        function: {
          name: toolName(item.name, item.namespace),
          arguments:
            type === "custom_tool_call"
              ? JSON.stringify({ input: item.input })
              : item.arguments,
        },
      });
      if (reasoning) {
        assistant.reasoning_content = reasoning;
        reasoning = undefined;
      }
      continue;
    }
    if (type === "function_call_output" || type === "custom_tool_call_output") {
      if (
        typeof item.call_id !== "string" ||
        !target.some(
          (m) =>
            m.role === "assistant" &&
            m.tool_calls?.some((c: any) => c.id === item.call_id),
        )
      )
        throw new GatewayError(
          400,
          "invalid_request_error",
          "Tool result has no matching call in this conversation.",
          "input",
        );
      target.push({
        role: "tool",
        tool_call_id: item.call_id,
        content:
          typeof item.output === "string"
            ? item.output
            : convertContent(item.output, "tool"),
      });
      continue;
    }
    const role = item?.role;
    if (
      (!type || type === "message") &&
      ["user", "assistant", "system", "developer"].includes(role)
    ) {
      const message: any = {
        role: role === "developer" ? "system" : role,
        content: convertContent(item.content, role),
      };
      if (role === "assistant" && reasoning) {
        message.reasoning_content = reasoning;
        reasoning = undefined;
      }
      target.push(message);
      continue;
    }
    throw new GatewayError(
      400,
      "invalid_request_error",
      "Unsupported input item type.",
      "input",
    );
  }
}
export async function responseInput(
  body: any,
  principal: Principal,
  route: ModelRoute,
  state: ResponseState,
): Promise<ResponseInput> {
  const messages: any[] = body.previous_response_id
    ? (await state.load(principal, body.previous_response_id, route.id))
        .messages
    : [];
  appendResponseInput(messages, body.input ?? [], principal, route.id, state);
  const { tools, toolMap } = responseTools(body.tools, route);
  const outgoing: any = {
    model: route.upstreamId,
    messages: body.instructions
      ? [{ role: "system", content: body.instructions }, ...messages]
      : messages,
    stream: body.stream === true,
  };
  if (tools.length) outgoing.tools = tools;
  for (const key of [
    "temperature",
    "top_p",
    "parallel_tool_calls",
    "prompt_cache_key",
    "prompt_cache_retention",
  ])
    if (body[key] !== undefined) outgoing[key] = body[key];
  if (body.reasoning?.effort !== undefined) {
    if (!route.capabilities.reasoning)
      throw new GatewayError(
        400,
        "invalid_request_error",
        "Reasoning effort is not supported by this model.",
        "reasoning",
      );
    outgoing.reasoning_effort = body.reasoning.effort;
  }
  if (body.text?.format) {
    if (
      !route.capabilities.structuredOutput &&
      body.text.format.type !== "text"
    )
      throw new GatewayError(
        400,
        "invalid_request_error",
        "Structured output is not supported by this model.",
        "text",
      );
    outgoing.response_format =
      body.text.format.type === "json_schema"
        ? {
            type: "json_schema",
            json_schema: {
              name: body.text.format.name ?? "response",
              schema: body.text.format.schema,
              strict: body.text.format.strict ?? false,
            },
          }
        : body.text.format;
  }
  if (body.tool_choice !== undefined)
    outgoing.tool_choice =
      typeof body.tool_choice === "object"
        ? {
            type: "function",
            function: {
              name: toolName(body.tool_choice.name, body.tool_choice.namespace),
            },
          }
        : body.tool_choice;
  return { messages, tools, toolMap, body: outgoing };
}
export interface ChatAccumulator {
  text: string;
  messageId: string;
  reasoningId: string;
  reasoningFirst: boolean;
  calls: Map<
    number,
    { id: string; callId: string; name: string; arguments: string }
  >;
  finish: string | null;
  reasoning?: string;
}
export function accumulator(): ChatAccumulator {
  return {
    text: "",
    messageId: ownId("msg"),
    reasoningId: ownId("rs"),
    reasoningFirst: false,
    calls: new Map(),
    finish: null,
  };
}
export function accumulate(acc: ChatAccumulator, delta: any) {
  if (typeof delta?.reasoning_content === "string") {
    if (acc.reasoning === undefined) acc.reasoningFirst = !acc.text;
    acc.reasoning = (acc.reasoning ?? "") + delta.reasoning_content;
  }
  if (typeof delta?.content === "string") acc.text += delta.content;
  for (const part of delta?.tool_calls ?? []) {
    if (!Number.isSafeInteger(part.index) || part.index < 0 || part.index > 255)
      throw new GatewayError(502, "api_error", "Invalid streamed tool call.");
    let call = acc.calls.get(part.index);
    if (!call) {
      call = {
        id: ownId("fc"),
        callId: ownId("call"),
        name: "",
        arguments: "",
      };
      acc.calls.set(part.index, call);
    }
    if (typeof part.function?.name === "string")
      call.name += part.function.name;
    if (typeof part.function?.arguments === "string")
      call.arguments += part.function.arguments;
    if (call.arguments.length > 4 * 1024 * 1024)
      throw new GatewayError(
        502,
        "api_error",
        "Tool arguments exceed the supported size.",
      );
  }
}
export function fromChatResponse(raw: any) {
  if (!Array.isArray(raw.choices) || !raw.choices[0]?.message)
    throw new GatewayError(
      502,
      "api_error",
      "The model returned an invalid response.",
    );
  const acc = accumulator(),
    message = raw.choices[0].message;
  accumulate(acc, {
    ...message,
    tool_calls: message.tool_calls?.map((call: any, index: number) => ({
      ...call,
      index,
    })),
  });
  acc.finish = raw.choices[0].finish_reason ?? "stop";
  return acc;
}
export function buildResponse(
  acc: ChatAccumulator,
  id: string,
  body: any,
  route: ModelRoute,
  input: ResponseInput,
  principal: Principal,
  state: ResponseState,
  usage?: TokenUsage,
  status?: string,
) {
  const output: any[] = [];
  const reasoning = acc.reasoning
    ? {
        type: "reasoning",
        id: acc.reasoningId,
        summary: [],
        encrypted_content: state.seal(
          principal.customerId,
          route.id,
          "reasoning",
          {
            reasoning: acc.reasoning,
            placement: acc.reasoningFirst ? "next" : "previous",
          },
        ),
      }
    : undefined;
  if (reasoning && acc.reasoningFirst) output.push(reasoning);
  if (acc.text)
    output.push({
      type: "message",
      id: acc.messageId,
      status: "completed",
      role: "assistant",
      phase: acc.calls.size ? "commentary" : "final_answer",
      content: [
        { type: "output_text", text: acc.text, annotations: [], logprobs: [] },
      ],
    });
  if (reasoning && !acc.reasoningFirst) output.push(reasoning);
  for (const [, call] of [...acc.calls.entries()].sort(([a], [b]) => a - b)) {
    const descriptor = input.toolMap.get(call.name);
    if (!descriptor)
      throw new GatewayError(
        502,
        "api_error",
        "The model returned an undeclared tool call.",
      );
    if (descriptor.type === "custom") {
      let args: any;
      try {
        args = JSON.parse(call.arguments);
      } catch {
        throw new GatewayError(
          502,
          "api_error",
          "The model returned invalid custom tool arguments.",
        );
      }
      if (typeof args.input !== "string")
        throw new GatewayError(
          502,
          "api_error",
          "The model returned invalid custom tool input.",
        );
      output.push({
        type: "custom_tool_call",
        id: call.id,
        call_id: call.callId,
        name: descriptor.name,
        ...(descriptor.namespace ? { namespace: descriptor.namespace } : {}),
        input: args.input,
        status: "completed",
      });
    } else
      output.push({
        type: "function_call",
        id: call.id,
        call_id: call.callId,
        name: descriptor.name,
        ...(descriptor.namespace ? { namespace: descriptor.namespace } : {}),
        arguments: call.arguments,
        status: "completed",
      });
  }
  const finalStatus =
    status ?? (acc.finish === "length" ? "incomplete" : "completed");
  return {
    id,
    object: "response",
    created_at: Math.floor(Date.now() / 1000),
    completed_at:
      finalStatus === "completed" ? Math.floor(Date.now() / 1000) : null,
    status: finalStatus,
    error: null,
    incomplete_details:
      finalStatus === "incomplete" ? { reason: "max_output_tokens" } : null,
    instructions: body.instructions ?? null,
    max_output_tokens: body.max_output_tokens ?? null,
    model: route.id,
    output,
    parallel_tool_calls: body.parallel_tool_calls ?? true,
    previous_response_id: body.previous_response_id ?? null,
    reasoning: body.reasoning ?? { effort: null, summary: null },
    store: body.store !== false,
    temperature: body.temperature ?? 1,
    text: body.text ?? { format: { type: "text" } },
    tool_choice: body.tool_choice ?? "auto",
    tools: body.tools ?? [],
    top_p: body.top_p ?? 1,
    truncation: "disabled",
    usage: usage ? publicUsage("responses", usage) : null,
    metadata: body.metadata ?? {},
  };
}
export function responseMessages(acc: ChatAccumulator) {
  const assistant: any = { role: "assistant", content: acc.text || null };
  if (acc.reasoning) assistant.reasoning_content = acc.reasoning;
  if (acc.calls.size)
    assistant.tool_calls = [...acc.calls.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, call]) => ({
        id: call.callId,
        type: "function",
        function: { name: call.name, arguments: call.arguments },
      }));
  return assistant.content || assistant.tool_calls ? [assistant] : [];
}
