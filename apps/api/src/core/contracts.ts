import type { TokenUsage } from "./money";

export type Protocol = "chat" | "messages" | "responses";
export type Role = "owner" | "customer";
export interface Principal {
  customerId: string;
  role: Role;
  userId?: string;
  keyId?: string;
  allowedModels?: string[];
  rpm: number;
  concurrency: number;
}
export interface ModelRoute {
  id: string;
  label: string;
  kind: "text" | "image" | "video";
  provider: "atmorouter" | "kie";
  upstreamId: string;
  enabled: boolean;
  contextLength: number;
  maxOutputTokens: number;
  capabilities: {
    tools?: boolean;
    customTools?: boolean;
    images?: boolean;
    cache?: boolean;
    reasoning?: boolean;
    structuredOutput?: boolean;
    media?: {
      defaults?: Record<string, unknown>;
      allowedParameters?: Record<string, (string | number | boolean)[]>;
      durations?: number[];
      durationField?: string;
      durationAsString?: boolean;
      referenceField?: string;
    };
  };
  pricing: {
    input?: string;
    output?: string;
    cachedInput?: string;
    cacheWrite?: string;
    unit?: string;
    minimum?: string;
    verified?: boolean;
    billingMode?: "receipt" | "verified_rates";
    updatedAt?: string;
    maxAgeSeconds?: number;
  };
  markupBps: number | null;
}

export function object(value: unknown): Record<string, any> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, any>)
    : {};
}
function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;
}

export function normalizeUsage(
  protocol: Protocol,
  value: unknown,
): TokenUsage | undefined {
  const raw = object(value);
  if (protocol === "messages") {
    const input = count(raw.input_tokens),
      output = count(raw.output_tokens);
    if (input === undefined || output === undefined) return undefined;
    const cached = count(raw.cache_read_input_tokens) ?? 0,
      writes = count(raw.cache_creation_input_tokens) ?? 0;
    return {
      inputTokens: input + cached + writes,
      cachedInputTokens: cached,
      cacheWriteTokens: writes,
      outputTokens: output,
    };
  }
  const input = count(raw.prompt_tokens ?? raw.input_tokens),
    output = count(raw.completion_tokens ?? raw.output_tokens);
  if (input === undefined || output === undefined) return undefined;
  const details = object(raw.prompt_tokens_details ?? raw.input_tokens_details);
  const cached = count(details.cached_tokens) ?? 0,
    writes = count(details.cache_write_tokens) ?? 0;
  if (cached + writes > input) return undefined;
  const result: TokenUsage = {
    inputTokens: input,
    cachedInputTokens: cached,
    cacheWriteTokens: writes,
    outputTokens: output,
  };
  const reasoning = count(
    object(raw.completion_tokens_details ?? raw.output_tokens_details)
      .reasoning_tokens,
  );
  if (reasoning !== undefined) result.reasoningTokens = reasoning;
  return result;
}

export function publicModel(
  model: Pick<ModelRoute, "id" | "contextLength" | "maxOutputTokens">,
) {
  return {
    id: model.id,
    object: "model",
    owned_by: "gateway",
    context_length: model.contextLength,
    max_output_tokens: model.maxOutputTokens,
  };
}

export function publicUsage(protocol: Protocol, usage: TokenUsage) {
  if (protocol === "messages")
    return {
      input_tokens:
        usage.inputTokens - usage.cachedInputTokens - usage.cacheWriteTokens,
      output_tokens: usage.outputTokens,
      cache_read_input_tokens: usage.cachedInputTokens,
      cache_creation_input_tokens: usage.cacheWriteTokens,
    };
  if (protocol === "responses")
    return {
      input_tokens: usage.inputTokens,
      input_tokens_details: { cached_tokens: usage.cachedInputTokens },
      output_tokens: usage.outputTokens,
      output_tokens_details: { reasoning_tokens: usage.reasoningTokens ?? 0 },
      total_tokens: usage.inputTokens + usage.outputTokens,
    };
  return {
    prompt_tokens: usage.inputTokens,
    completion_tokens: usage.outputTokens,
    total_tokens: usage.inputTokens + usage.outputTokens,
    prompt_tokens_details: { cached_tokens: usage.cachedInputTokens },
    ...(usage.reasoningTokens !== undefined
      ? {
          completion_tokens_details: {
            reasoning_tokens: usage.reasoningTokens,
          },
        }
      : {}),
  };
}
