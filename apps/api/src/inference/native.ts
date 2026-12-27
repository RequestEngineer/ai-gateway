import { randomUUID } from "node:crypto";
import { object, normalizeUsage, publicUsage } from "../core/contracts";
import { GatewayError } from "../core/errors";

export function ownId(prefix: string) {
  return `${prefix}_${randomUUID().replaceAll("-", "")}`;
}
function invalidStructure(): never {
  throw new GatewayError(
    502,
    "api_error",
    "The model returned invalid response metadata.",
  );
}
export function publicIndex(value: unknown, fallback = 0) {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || (value as number) < 0) invalidStructure();
  return value as number;
}
export function finishReason(value: unknown, messages = false) {
  if (value === undefined || value === null) return null;
  const allowed = messages
    ? [
        "end_turn",
        "max_tokens",
        "stop_sequence",
        "tool_use",
        "pause_turn",
        "refusal",
        "model_context_window_exceeded",
      ]
    : ["stop", "length", "tool_calls", "content_filter", "function_call"];
  if (typeof value !== "string" || !allowed.includes(value)) invalidStructure();
  return value;
}
function nullableString(value: unknown) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") invalidStructure();
  return value;
}
export function cleanLogprobs(value: unknown) {
  if (value === undefined || value === null) return null;
  const raw = object(value);
  const token = (value: unknown) => {
    const item = object(value);
    if (
      typeof item.token !== "string" ||
      typeof item.logprob !== "number" ||
      !Number.isFinite(item.logprob)
    )
      invalidStructure();
    if (
      item.bytes !== null &&
      (!Array.isArray(item.bytes) ||
        !item.bytes.every(
          (v: unknown) =>
            Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 255,
        ))
    )
      invalidStructure();
    return { token: item.token, logprob: item.logprob, bytes: item.bytes };
  };
  const entries = (items: unknown) => {
    if (items === null || items === undefined) return null;
    if (!Array.isArray(items)) invalidStructure();
    return items.map((item) => {
      if (!Array.isArray(item?.top_logprobs)) invalidStructure();
      return { ...token(item), top_logprobs: item.top_logprobs.map(token) };
    });
  };
  return { content: entries(raw.content), refusal: entries(raw.refusal) };
}
export function chatMessage(
  value: unknown,
  toolIds = new Map<string, string>(),
) {
  const raw = object(value);
  const message: any = {
    role: "assistant",
    content:
      typeof raw.content === "string" || raw.content === null
        ? raw.content
        : null,
  };
  if (raw.refusal !== undefined)
    message.refusal = typeof raw.refusal === "string" ? raw.refusal : null;
  if (raw.reasoning_content !== undefined)
    message.reasoning_content = nullableString(raw.reasoning_content);
  if (Array.isArray(raw.tool_calls))
    message.tool_calls = raw.tool_calls.map((call: any) => {
      if (!toolIds.has(call.id)) toolIds.set(call.id, ownId("call"));
      if (
        typeof call.function?.name !== "string" ||
        typeof call.function?.arguments !== "string"
      )
        throw new GatewayError(
          502,
          "api_error",
          "The model returned an invalid tool call.",
        );
      return {
        id: toolIds.get(call.id),
        type: "function",
        function: {
          name: call.function.name,
          arguments: call.function.arguments,
        },
      };
    });
  return message;
}
export function cleanChat(
  value: unknown,
  model: string,
  id = ownId("chatcmpl"),
) {
  const raw = object(value);
  if (!Array.isArray(raw.choices) || !raw.choices.length)
    throw new GatewayError(
      502,
      "api_error",
      "The model returned an invalid response.",
    );
  const ids = new Map<string, string>();
  const usage = normalizeUsage("chat", raw.usage);
  return {
    id,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: raw.choices.map((choice: any, index: number) => ({
      index: publicIndex(choice.index, index),
      message: chatMessage(choice.message, ids),
      finish_reason: finishReason(choice.finish_reason),
      logprobs: cleanLogprobs(choice.logprobs),
    })),
    ...(usage ? { usage: publicUsage("chat", usage) } : {}),
  };
}
export function contentBlock(value: unknown, ids: Map<string, string>) {
  const block = object(value);
  if (block.type === "text")
    return {
      type: "text",
      text: typeof block.text === "string" ? block.text : "",
    };
  if (block.type === "thinking")
    return {
      type: "thinking",
      thinking: String(block.thinking ?? ""),
      signature: String(block.signature ?? ""),
    };
  if (block.type === "redacted_thinking")
    return { type: "redacted_thinking", data: String(block.data ?? "") };
  if (block.type === "tool_use") {
    if (typeof block.id !== "string" || typeof block.name !== "string")
      invalidStructure();
    if (!ids.has(block.id)) ids.set(block.id, ownId("toolu"));
    return {
      type: "tool_use",
      id: ids.get(block.id),
      name: block.name,
      input: object(block.input),
    };
  }
  throw new GatewayError(
    502,
    "api_error",
    "The selected model returned an unsupported content block.",
  );
}
export function cleanMessages(
  value: unknown,
  model: string,
  id = ownId("msg"),
  ids = new Map<string, string>(),
) {
  const raw = object(value);
  if (!Array.isArray(raw.content))
    throw new GatewayError(
      502,
      "api_error",
      "The model returned an invalid response.",
    );
  const usage = normalizeUsage("messages", raw.usage);
  return {
    id,
    type: "message",
    role: "assistant",
    model,
    content: raw.content.map((block) => contentBlock(block, ids)),
    stop_reason: finishReason(raw.stop_reason, true),
    stop_sequence: nullableString(raw.stop_sequence),
    ...(usage ? { usage: publicUsage("messages", usage) } : {}),
  };
}
export function cleanMessageEvent(
  raw: any,
  model: string,
  id: string,
  ids: Map<string, string>,
) {
  switch (raw.type) {
    case "message_start":
      return {
        type: raw.type,
        message: cleanMessages(raw.message, model, id, ids),
      };
    case "content_block_start":
      return {
        type: raw.type,
        index: publicIndex(raw.index),
        content_block: contentBlock(raw.content_block, ids),
      };
    case "content_block_delta": {
      const delta = object(raw.delta),
        allowed: Record<string, string> = {
          text_delta: "text",
          input_json_delta: "partial_json",
          thinking_delta: "thinking",
          signature_delta: "signature",
        };
      const field = allowed[delta.type];
      if (!field || typeof delta[field] !== "string")
        throw new GatewayError(
          502,
          "api_error",
          "The model returned an unsupported stream event.",
        );
      return {
        type: raw.type,
        index: publicIndex(raw.index),
        delta: { type: delta.type, [field]: delta[field] },
      };
    }
    case "content_block_stop":
      return { type: raw.type, index: publicIndex(raw.index) };
    case "message_delta":
      return {
        type: raw.type,
        delta: {
          stop_reason: finishReason(raw.delta?.stop_reason, true),
          stop_sequence: nullableString(raw.delta?.stop_sequence),
        },
        usage: {
          ...(typeof raw.usage?.output_tokens === "number"
            ? { output_tokens: raw.usage.output_tokens }
            : {}),
        },
      };
    case "ping":
      return { type: "ping" };
    default:
      throw new GatewayError(
        502,
        "api_error",
        "The model returned an unsupported stream event.",
      );
  }
}
