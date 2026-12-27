import { createHash, createHmac } from "node:crypto";
import { Database } from "../core/database";
import { CatalogService } from "../core/catalog.service";
import { LedgerService } from "../core/ledger.service";
import {
  normalizeUsage,
  object,
  publicUsage,
  type ModelRoute,
  type Principal,
  type Protocol,
} from "../core/contracts";
import type { Config } from "../core/config";
import { errorBody, GatewayError, upstreamError } from "../core/errors";
import {
  decimalUsd,
  tokenCost,
  usd,
  withMarkup,
  type TokenUsage,
} from "../core/money";
import { parseSse, type SseEvent } from "../core/sse";
import {
  cleanChat,
  cleanMessages,
  cleanMessageEvent,
  cleanLogprobs,
  finishReason,
  publicIndex,
  ownId,
} from "./native";
import {
  accumulator,
  accumulate,
  buildResponse,
  fromChatResponse,
  responseInput,
  responseMessages,
  type ResponseInput,
} from "./responses";
import { ResponseState } from "./state";

const chatFields = new Set([
  "model",
  "messages",
  "max_tokens",
  "max_completion_tokens",
  "stream",
  "stream_options",
  "temperature",
  "top_p",
  "stop",
  "presence_penalty",
  "frequency_penalty",
  "seed",
  "response_format",
  "tools",
  "tool_choice",
  "parallel_tool_calls",
  "logit_bias",
  "logprobs",
  "top_logprobs",
  "reasoning_effort",
  "prompt_cache_key",
  "prompt_cache_retention",
  "user",
  "metadata",
  "store",
  "n",
]);
const messageFields = new Set([
  "model",
  "messages",
  "system",
  "max_tokens",
  "stream",
  "temperature",
  "top_p",
  "top_k",
  "stop_sequences",
  "tools",
  "tool_choice",
  "thinking",
  "output_config",
  "metadata",
  "service_tier",
  "cache_control",
]);
const responseFields = new Set([
  "client_metadata",
  "model",
  "input",
  "instructions",
  "max_output_tokens",
  "stream",
  "stream_options",
  "temperature",
  "top_p",
  "tools",
  "tool_choice",
  "parallel_tool_calls",
  "reasoning",
  "text",
  "store",
  "previous_response_id",
  "metadata",
  "include",
  "background",
  "truncation",
  "context_management",
  "service_tier",
  "safety_identifier",
  "prompt_cache_key",
  "prompt_cache_retention",
  "user",
]);
export interface ExecutionOptions {
  requestId?: string;
  idempotencyKey?: string;
  signal?: AbortSignal;
  headers?: Record<string, string | undefined>;
}
export interface ExecutionResult {
  requestId: string;
  json?: any;
  stream?: AsyncGenerator<SseEvent>;
}

function canonical(value: any): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
      .join(",")}}`;
  return JSON.stringify(value);
}
function checkFields(body: any, protocol: Protocol) {
  const allowed =
    protocol === "chat"
      ? chatFields
      : protocol === "messages"
        ? messageFields
        : responseFields;
  for (const key of Object.keys(body))
    if (!allowed.has(key))
      throw new GatewayError(
        400,
        "invalid_request_error",
        "Unsupported request parameter.",
        /^[a-z_]{1,64}$/.test(key) ? key : null,
      );
  if (typeof body.model !== "string" || body.model.length > 128)
    throw new GatewayError(
      400,
      "invalid_request_error",
      "A public model ID is required.",
      "model",
    );
  if (body.stream !== undefined && typeof body.stream !== "boolean")
    throw new GatewayError(
      400,
      "invalid_request_error",
      "stream must be a boolean.",
      "stream",
    );
  if (body.store !== undefined && typeof body.store !== "boolean")
    throw new GatewayError(
      400,
      "invalid_request_error",
      "store must be a boolean.",
      "store",
    );
  if (
    body.background === true ||
    body.context_management?.length ||
    body.truncation === "auto"
  )
    throw new GatewayError(
      400,
      "invalid_request_error",
      "This request mode is not supported. Use explicit conversation compaction.",
    );
  if (
    body.include !== undefined &&
    (!Array.isArray(body.include) ||
      body.include.some((v: any) => v !== "reasoning.encrypted_content"))
  )
    throw new GatewayError(
      400,
      "invalid_request_error",
      "Unsupported include value.",
      "include",
    );
  if (
    body.service_tier !== undefined &&
    !["auto", "default"].includes(body.service_tier)
  )
    throw new GatewayError(
      400,
      "invalid_request_error",
      "This service tier is not supported.",
      "service_tier",
    );
  if (
    protocol !== "responses" &&
    (!Array.isArray(body.messages) || !body.messages.length)
  )
    throw new GatewayError(
      400,
      "invalid_request_error",
      "messages must be a non-empty array.",
      "messages",
    );
}
function expandingContent(
  messages: any[],
  protocol: Protocol,
  images: boolean,
): boolean {
  let expanded = false;
  const parts = (content: unknown): void => {
    if (
      content === undefined ||
      content === null ||
      typeof content === "string"
    )
      return;
    if (!Array.isArray(content))
      throw new GatewayError(
        400,
        "invalid_request_error",
        "Unsupported message content.",
        "messages",
      );
    for (const part of content) {
      const type = part?.type;
      if (type === "text" || (protocol === "chat" && type === "refusal"))
        continue;
      if (
        (protocol === "messages" && type === "image") ||
        (protocol !== "messages" && type === "image_url")
      ) {
        if (!images)
          throw new GatewayError(
            400,
            "invalid_request_error",
            "This model does not support images.",
            "messages",
          );
        expanded = true;
      } else if (protocol === "messages" && type === "tool_result")
        parts(part.content);
      else if (
        protocol !== "messages" ||
        !["tool_use", "thinking", "redacted_thinking"].includes(type)
      )
        throw new GatewayError(
          400,
          "invalid_request_error",
          "Unsupported message content type.",
          "messages",
        );
    }
  };
  for (const message of messages) parts(message?.content);
  return expanded;
}
export class InferenceService {
  readonly state: ResponseState;
  constructor(
    private readonly db: Database,
    private readonly catalog: CatalogService,
    private readonly ledger: LedgerService,
    private readonly config: Config,
  ) {
    this.state = new ResponseState(db, config.appSecret);
  }
  private cost(response: Response, route: ModelRoute, usage?: TokenUsage) {
    const receipt = response.headers.get("x-atmorouter-cost");
    if (receipt !== null) {
      try {
        return usd(receipt);
      } catch {
        return undefined;
      }
    }
    if (
      route.pricing.billingMode !== "verified_rates" ||
      !route.pricing.verified ||
      !usage
    )
      return undefined;
    if (usage.cachedInputTokens > 0 && route.pricing.cachedInput === undefined)
      return undefined;
    if (usage.cacheWriteTokens > 0 && route.pricing.cacheWrite === undefined)
      return undefined;
    return tokenCost(usage, {
      input: usd(route.pricing.input!),
      output: usd(route.pricing.output!),
      cachedInput: usd(route.pricing.cachedInput ?? route.pricing.input!),
      cacheWrite: usd(route.pricing.cacheWrite ?? route.pricing.input!),
    });
  }
  private async finalise(
    id: string,
    response: Response,
    route: ModelRoute,
    usage: TokenUsage | undefined,
    started: number,
    resultEncrypted?: string,
  ) {
    let cost: bigint | undefined;
    try {
      cost = this.cost(response, route, usage);
    } catch {
      cost = undefined;
    }
    if (cost === undefined) {
      await this.ledger.markPending(id, "usage_or_receipt_missing");
      return;
    }
    const minimum = usd(route.pricing.minimum ?? "0");
    // A receipt already includes supplier rounding/minimums; rate-based settlement applies its configured minimum.
    if (!response.headers.has("x-atmorouter-cost") && cost < minimum)
      cost = minimum;
    await this.ledger.settle(id, {
      wholesaleNanos: cost,
      usage,
      latencyMs: Date.now() - started,
      resultEncrypted,
    });
  }
  async execute(
    principal: Principal,
    protocol: Protocol,
    input: unknown,
    options: ExecutionOptions = {},
  ): Promise<ExecutionResult> {
    const body = object(input);
    checkFields(body, protocol);
    const route = await this.catalog.resolve(body.model, principal);
    if (route.kind !== "text")
      throw new GatewayError(
        400,
        "invalid_request_error",
        "Use a media endpoint for this model.",
        "model",
      );
    if (!this.config.atmoKey)
      throw new GatewayError(
        503,
        "api_error",
        "The selected model connection is not configured.",
      );
    if (body.tools?.length && !route.capabilities.tools)
      throw new GatewayError(
        400,
        "invalid_request_error",
        "The selected model does not support tools.",
        "tools",
      );
    const rawLimit =
      protocol === "responses"
        ? body.max_output_tokens
        : (body.max_completion_tokens ?? body.max_tokens);
    if (protocol === "messages" && rawLimit === undefined)
      throw new GatewayError(
        400,
        "invalid_request_error",
        "max_tokens is required.",
        "max_tokens",
      );
    const limit = rawLimit ?? Math.min(4096, route.maxOutputTokens);
    if (
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > route.maxOutputTokens
    )
      throw new GatewayError(
        400,
        "invalid_request_error",
        "The output token limit exceeds this model configuration.",
        "max_tokens",
      );
    const n = body.n ?? 1;
    if (!Number.isSafeInteger(n) || n < 1 || n > 4)
      throw new GatewayError(
        400,
        "invalid_request_error",
        "n must be between 1 and 4.",
        "n",
      );
    const converted =
      protocol === "responses"
        ? await responseInput(body, principal, route, this.state)
        : undefined;
    const outgoing = converted
      ? converted.body
      : { ...body, model: route.upstreamId };
    if (outgoing.prompt_cache_key !== undefined) {
      if (
        typeof outgoing.prompt_cache_key !== "string" ||
        outgoing.prompt_cache_key.length > 512
      )
        throw new GatewayError(
          400,
          "invalid_request_error",
          "prompt_cache_key must be a string of at most 512 characters.",
          "prompt_cache_key",
        );
      outgoing.prompt_cache_key = createHmac("sha256", this.config.appSecret)
        .update(principal.customerId)
        .update("\0")
        .update(outgoing.prompt_cache_key)
        .digest("hex");
    }
    if (
      protocol === "responses" ||
      (body.max_tokens === undefined &&
        body.max_completion_tokens === undefined)
    )
      outgoing.max_tokens = limit;
    if (body.stream === true && protocol !== "messages")
      outgoing.stream_options = {
        ...object(outgoing.stream_options),
        include_usage: true,
      };
    const byteBound =
      Buffer.byteLength(
        JSON.stringify({
          messages: outgoing.messages,
          system: outgoing.system,
          tools: outgoing.tools,
        }),
        "utf8",
      ) + 512;
    // Unknown tokenizers are never used to truncate or falsely reject context. The supplier validates the real window.
    const availableInput = Math.max(0, route.contextLength - limit);
    const inputBound = expandingContent(
      outgoing.messages,
      protocol,
      route.capabilities.images === true,
    )
      ? availableInput
      : Math.min(byteBound, availableInput);
    const highestInput = [
      route.pricing.input!,
      route.pricing.cachedInput,
      route.pricing.cacheWrite,
    ]
      .filter((value): value is string => value !== undefined)
      .map(usd)
      .reduce((highest, value) => (highest > value ? highest : value), 0n);
    const maximum = tokenCost(
      {
        inputTokens: inputBound,
        cachedInputTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: limit * n,
      },
      {
        input: highestInput,
        output: usd(route.pricing.output!),
        cachedInput: 0n,
        cacheWrite: 0n,
      },
    );
    const maximumCostNanos = withMarkup(
      maximum > usd(route.pricing.minimum ?? "0")
        ? maximum
        : usd(route.pricing.minimum ?? "0"),
      route.markupBps!,
    );
    const id = options.requestId ?? ownId("req"),
      started = Date.now();
    const reservation = await this.ledger.reserve(principal, {
      requestId: id,
      model: route.id,
      protocol,
      maximumCostNanos,
      idempotencyKey: options.idempotencyKey,
      bodyHash: createHash("sha256").update(canonical(body)).digest("hex"),
      priceSnapshot: {
        markupBps: route.markupBps,
        pricing: route.pricing,
        version: route.version,
      },
    });
    if (reservation.isExisting) {
      if (reservation.resultEncrypted && !body.stream)
        return {
          requestId: reservation.requestId,
          json: this.state.open(
            principal.customerId,
            route.id,
            "idempotent",
            reservation.resultEncrypted,
          ),
        };
      throw new GatewayError(
        409,
        "conflict",
        "This request was already accepted. Its execution will not be repeated.",
      );
    }
    const stopLease = this.ledger.keepAlive(id);
    let response: Response;
    try {
      const headers: Record<string, string> = {
        authorization: `Bearer ${this.config.atmoKey}`,
        "content-type": "application/json",
        accept: body.stream ? "text/event-stream" : "application/json",
      };
      if (protocol === "messages")
        for (const name of ["anthropic-version", "anthropic-beta"])
          if (options.headers?.[name]) headers[name] = options.headers[name]!;
      response = await fetch(
        `${this.config.atmoBaseUrl}${protocol === "messages" ? "/v1/messages" : "/v1/chat/completions"}`,
        {
          method: "POST",
          headers,
          body: JSON.stringify(outgoing),
          redirect: "error",
          signal: AbortSignal.any([
            AbortSignal.timeout(300_000),
            ...(options.signal ? [options.signal] : []),
          ]),
        },
      );
    } catch {
      stopLease();
      await this.ledger.markPending(id, "upstream_connection_ambiguous");
      throw new GatewayError(
        502,
        "api_error",
        "The model connection was interrupted. The request is awaiting reconciliation.",
      );
    }
    if (!response.ok) {
      stopLease();
      await response.body?.cancel();
      if (response.status < 500)
        await this.ledger.release(id, "upstream_rejected");
      else await this.ledger.markPending(id, "upstream_failure");
      throw upstreamError(response.status);
    }
    if (body.stream === true)
      return {
        requestId: id,
        stream: this.leasedStream(
          this.stream(
            principal,
            protocol,
            body,
            route,
            converted,
            response,
            id,
            started,
          ),
          stopLease,
        ),
      };
    try {
      const raw = await this.readJson(response);
      const usage = normalizeUsage(
        protocol === "messages" ? "messages" : "chat",
        raw.usage,
      );
      let json: any;
      if (protocol === "responses") {
        const acc = fromChatResponse(raw);
        json = buildResponse(
          acc,
          ownId("resp"),
          body,
          route,
          converted!,
          principal,
          this.state,
          usage,
        );
        if (body.store !== false)
          await this.state.save(principal, route.id, json, [
            ...converted!.messages,
            ...responseMessages(acc),
          ]);
      } else
        json =
          protocol === "messages"
            ? cleanMessages(raw, route.id)
            : cleanChat(raw, route.id);
      const resultEncrypted =
        body.store === true
          ? this.state.seal(principal.customerId, route.id, "idempotent", json)
          : undefined;
      await this.finalise(id, response, route, usage, started, resultEncrypted);
      return { requestId: id, json };
    } catch (error) {
      await this.ledger.markPending(id, "response_invalid_or_interrupted");
      throw error;
    } finally {
      stopLease();
    }
  }
  private async *leasedStream(
    stream: AsyncGenerator<SseEvent>,
    stop: () => void,
  ) {
    try {
      yield* stream;
    } finally {
      stop();
    }
  }
  private async readJson(response: Response) {
    if (!response.body)
      throw new GatewayError(
        502,
        "api_error",
        "The model returned an empty response.",
      );
    let size = 0;
    const chunks: Uint8Array[] = [];
    for await (const chunk of response.body as any as AsyncIterable<Uint8Array>) {
      size += chunk.length;
      if (size > 16 * 1024 * 1024)
        throw new GatewayError(
          502,
          "api_error",
          "The model response exceeds the supported size.",
        );
      chunks.push(chunk);
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      throw new GatewayError(
        502,
        "api_error",
        "The model returned an invalid response.",
      );
    }
  }
  private async *stream(
    principal: Principal,
    protocol: Protocol,
    body: any,
    route: ModelRoute,
    converted: ResponseInput | undefined,
    response: Response,
    id: string,
    started: number,
  ): AsyncGenerator<SseEvent> {
    const responseId = ownId(
      protocol === "responses"
        ? "resp"
        : protocol === "messages"
          ? "msg"
          : "chatcmpl",
    );
    const toolIds = new Map<string, string>(),
      acc = accumulator();
    let usage: TokenUsage | undefined,
      terminal = false,
      finalised = false;
    let sequence = 0,
      hasText = false,
      reasoningAdded = false;
    let rawMessageUsage: Record<string, any> = {};
    const event = (type: string, extra: Record<string, any>): SseEvent => ({
      event: type,
      data: JSON.stringify({ type, sequence_number: sequence++, ...extra }),
    });
    try {
      if (!response.body)
        throw new GatewayError(
          502,
          "api_error",
          "The model returned an empty stream.",
        );
      if (protocol === "responses") {
        const initial = buildResponse(
          acc,
          responseId,
          body,
          route,
          converted!,
          principal,
          this.state,
          undefined,
          "in_progress",
        );
        initial.completed_at = null;
        yield event("response.created", { response: initial });
        yield event("response.in_progress", { response: initial });
      }
      for await (const frame of parseSse(
        response.body as any as AsyncIterable<Uint8Array>,
      )) {
        if (frame.data === "[DONE]") {
          terminal = true;
          break;
        }
        let raw: any;
        try {
          raw = JSON.parse(frame.data);
        } catch {
          throw new GatewayError(
            502,
            "api_error",
            "The model returned invalid stream data.",
          );
        }
        if (raw.error || raw.type === "error")
          throw new GatewayError(
            502,
            "api_error",
            "The model stream was interrupted.",
          );
        if (protocol === "messages") {
          if (raw.type === "message_start")
            rawMessageUsage = { ...object(raw.message?.usage) };
          if (raw.type === "message_delta")
            rawMessageUsage = { ...rawMessageUsage, ...object(raw.usage) };
          // message_start output=0 is provisional; only message_delta supplies final usage.
          if (
            raw.type === "message_delta" &&
            typeof raw.usage?.output_tokens === "number"
          )
            usage = normalizeUsage("messages", rawMessageUsage);
          if (raw.type === "message_stop") {
            terminal = true;
            break;
          }
          const clean = cleanMessageEvent(raw, route.id, responseId, toolIds);
          yield { event: clean.type, data: JSON.stringify(clean) };
          continue;
        }
        usage = normalizeUsage("chat", raw.usage) ?? usage;
        if (protocol === "chat") {
          const choices = (raw.choices ?? []).map((choice: any) => {
            const delta = object(choice.delta),
              clean: any = {};
            if (delta.role === "assistant") clean.role = "assistant";
            if (typeof delta.content === "string")
              clean.content = delta.content;
            if (typeof delta.refusal === "string")
              clean.refusal = delta.refusal;
            if (typeof delta.reasoning_content === "string")
              clean.reasoning_content = delta.reasoning_content;
            if (Array.isArray(delta.tool_calls))
              clean.tool_calls = delta.tool_calls.map((call: any) => {
                const key = String(call.index);
                if (!toolIds.has(key)) toolIds.set(key, ownId("call"));
                return {
                  index: publicIndex(call.index),
                  ...(call.id
                    ? { id: toolIds.get(key), type: "function" }
                    : {}),
                  function: {
                    ...(typeof call.function?.name === "string"
                      ? { name: call.function.name }
                      : {}),
                    ...(typeof call.function?.arguments === "string"
                      ? { arguments: call.function.arguments }
                      : {}),
                  },
                };
              });
            return {
              index: publicIndex(choice.index),
              delta: clean,
              finish_reason: finishReason(choice.finish_reason),
              logprobs: cleanLogprobs(choice.logprobs),
            };
          });
          yield {
            data: JSON.stringify({
              id: responseId,
              object: "chat.completion.chunk",
              created: Math.floor(Date.now() / 1000),
              model: route.id,
              choices,
              ...(normalizeUsage("chat", raw.usage)
                ? { usage: publicUsage("chat", usage!) }
                : {}),
            }),
          };
          continue;
        }
        const choice = raw.choices?.find(
          (value: any) => (value.index ?? 0) === 0,
        );
        if (!choice) continue;
        accumulate(acc, choice.delta);
        if (choice.finish_reason) acc.finish = choice.finish_reason;
        if (acc.reasoning && !reasoningAdded) {
          reasoningAdded = true;
          yield event("response.output_item.added", {
            output_index: hasText ? 1 : 0,
            item: { type: "reasoning", id: acc.reasoningId, summary: [] },
          });
        }
        if (typeof choice.delta?.content === "string" && choice.delta.content) {
          const outputIndex = acc.reasoningFirst ? 1 : 0;
          if (!hasText) {
            hasText = true;
            yield event("response.output_item.added", {
              output_index: outputIndex,
              item: {
                type: "message",
                id: acc.messageId,
                status: "in_progress",
                role: "assistant",
                content: [],
              },
            });
            yield event("response.content_part.added", {
              item_id: acc.messageId,
              output_index: outputIndex,
              content_index: 0,
              part: {
                type: "output_text",
                text: "",
                annotations: [],
                logprobs: [],
              },
            });
          }
          yield event("response.output_text.delta", {
            item_id: acc.messageId,
            output_index: outputIndex,
            content_index: 0,
            delta: choice.delta.content,
            logprobs: [],
          });
        }
      }
      if (!terminal)
        throw new GatewayError(
          502,
          "api_error",
          "The response stream ended before completion.",
        );
      if (protocol === "responses") {
        const json = buildResponse(
          acc,
          responseId,
          body,
          route,
          converted!,
          principal,
          this.state,
          usage,
        );
        for (let index = 0; index < json.output.length; index++) {
          const item = json.output[index];
          if (item.type === "message") {
            yield event("response.output_text.done", {
              item_id: item.id,
              output_index: index,
              content_index: 0,
              text: acc.text,
              logprobs: [],
            });
            yield event("response.content_part.done", {
              item_id: item.id,
              output_index: index,
              content_index: 0,
              part: item.content[0],
            });
          } else if (
            item.type === "function_call" ||
            item.type === "custom_tool_call"
          ) {
            const custom = item.type === "custom_tool_call",
              field = custom ? "input" : "arguments",
              kind = custom
                ? "custom_tool_call_input"
                : "function_call_arguments";
            yield event("response.output_item.added", {
              output_index: index,
              item: { ...item, [field]: "", status: "in_progress" },
            });
            yield event(`response.${kind}.delta`, {
              item_id: item.id,
              output_index: index,
              delta: item[field],
            });
            yield event(`response.${kind}.done`, {
              item_id: item.id,
              output_index: index,
              [field]: item[field],
              ...(custom ? {} : { name: item.name }),
            });
          } else if (item.type !== "reasoning" || !reasoningAdded)
            yield event("response.output_item.added", {
              output_index: index,
              item,
            });
          yield event("response.output_item.done", {
            output_index: index,
            item,
          });
        }
        if (body.store !== false)
          await this.state.save(principal, route.id, json, [
            ...converted!.messages,
            ...responseMessages(acc),
          ]);
        await this.finalise(id, response, route, usage, started);
        finalised = true;
        yield event(
          json.status === "incomplete"
            ? "response.incomplete"
            : "response.completed",
          { response: json },
        );
      } else {
        await this.finalise(id, response, route, usage, started);
        finalised = true;
        yield protocol === "messages"
          ? { event: "message_stop", data: '{"type":"message_stop"}' }
          : { data: "[DONE]" };
      }
    } catch (error) {
      const safe = errorBody(error, protocol, id);
      if (protocol === "responses")
        yield event("response.failed", {
          response: {
            id: responseId,
            object: "response",
            model: route.id,
            status: "failed",
            output: [],
            error: { code: "api_error", message: (safe as any).error.message },
            usage: usage ? publicUsage("responses", usage) : null,
          },
        });
      else
        yield {
          event: protocol === "messages" ? "error" : undefined,
          data: JSON.stringify(safe),
        };
    } finally {
      if (!finalised) {
        if (usage) {
          try {
            await this.finalise(id, response, route, usage, started);
            finalised = true;
          } catch {
            /* Recovery retains the reservation. */
          }
        }
        if (!finalised)
          await this.ledger.markPending(
            id,
            "stream_interrupted_or_usage_missing",
          );
      }
    }
  }
  async compact(
    principal: Principal,
    input: unknown,
    options: ExecutionOptions = {},
  ): Promise<ExecutionResult> {
    const body = object(input);
    const route = await this.catalog.resolve(body.model, principal);
    const original = await responseInput(
      { ...body, tools: undefined, previous_response_id: undefined },
      principal,
      route,
      this.state,
    );
    let start = Math.max(0, original.messages.length - 6);
    while (start > 0 && original.messages[start]?.role === "tool") start--;
    const recent = original.messages.slice(start);
    const summaryInput = [
      {
        role: "system",
        content:
          "Summarize this coding conversation as working memory. Preserve the task, every user constraint, decisions, file names, test results and unfinished work. Do not execute tools.",
      },
      { role: "user", content: JSON.stringify(original.messages) },
    ];
    const result = await this.execute(
      principal,
      "chat",
      {
        model: route.id,
        messages: summaryInput,
        max_tokens: Math.min(2048, route.maxOutputTokens),
        stream: false,
        store: false,
      },
      options,
    );
    const summary = result.json.choices[0]?.message.content;
    if (typeof summary !== "string" || !summary)
      throw new GatewayError(
        502,
        "api_error",
        "Conversation compaction did not produce working memory.",
      );
    return {
      requestId: result.requestId,
      json: {
        id: ownId("cmpres"),
        object: "response.compaction",
        created_at: Math.floor(Date.now() / 1000),
        output: [
          {
            type: "compaction",
            id: ownId("cmp"),
            encrypted_content: this.state.seal(
              principal.customerId,
              route.id,
              "compaction",
              { summary, recent },
            ),
          },
        ],
        usage: result.json.usage
          ? {
              input_tokens: result.json.usage.prompt_tokens,
              input_tokens_details: result.json.usage.prompt_tokens_details,
              output_tokens: result.json.usage.completion_tokens,
              total_tokens: result.json.usage.total_tokens,
            }
          : null,
      },
    };
  }
}
