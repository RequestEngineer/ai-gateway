import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Post,
  Req,
  Res,
} from "@nestjs/common";
import type { FastifyReply, FastifyRequest } from "fastify";
import { once } from "node:events";
import { AppContext, CONTEXT } from "../context";
import type { Principal, Protocol } from "../core/contracts";
import { GatewayError } from "../core/errors";
import { encodeSse } from "../core/sse";

@Controller()
export class InferenceController {
  constructor(@Inject(CONTEXT) private readonly ctx: AppContext) {}
  private async handle(
    principal: Principal,
    protocol: Protocol,
    req: FastifyRequest,
    reply: FastifyReply,
    body: unknown,
    compact = false,
  ) {
    const abort = new AbortController();
    const disconnected = () => {
      if (!reply.raw.writableEnded) abort.abort();
    };
    req.raw.once("aborted", disconnected);
    reply.raw.once("close", disconnected);
    try {
      const options = {
        requestId: req.id,
        idempotencyKey:
          typeof req.headers["idempotency-key"] === "string"
            ? req.headers["idempotency-key"]
            : undefined,
        signal: abort.signal,
        headers: {
          "anthropic-version": String(
            req.headers["anthropic-version"] ?? "2023-06-01",
          ),
          "anthropic-beta":
            typeof req.headers["anthropic-beta"] === "string"
              ? req.headers["anthropic-beta"]
              : undefined,
        },
      };
      const result = compact
        ? await this.ctx.inference.compact(principal, body, options)
        : await this.ctx.inference.execute(principal, protocol, body, options);
      reply.header("x-request-id", result.requestId);
      if (!result.stream) return reply.code(200).send(result.json);
      reply.hijack();
      reply.raw.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store",
        "x-accel-buffering": "no",
        "x-request-id": result.requestId,
        "x-content-type-options": "nosniff",
      });
      for await (const event of result.stream) {
        if (abort.signal.aborted || reply.raw.destroyed) break;
        if (!reply.raw.write(encodeSse(event.data, event.event)))
          await Promise.race([
            once(reply.raw, "drain"),
            once(reply.raw, "close"),
          ]);
      }
      reply.raw.end();
    } finally {
      req.raw.removeListener("aborted", disconnected);
      reply.raw.removeListener("close", disconnected);
    }
  }
  @Get("v1/models") async models(@Req() req: FastifyRequest) {
    return {
      object: "list",
      data: await this.ctx.catalog.listPublic(await this.ctx.apiPrincipal(req)),
    };
  }
  @Get("v1/models/:id") async model(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
  ) {
    const row = (
      await this.ctx.catalog.listPublic(await this.ctx.apiPrincipal(req))
    ).find((model) => model.id === id);
    if (!row)
      throw new GatewayError(
        404,
        "model_not_found",
        "Model not found.",
        "model",
      );
    return row;
  }
  @Get("api/ai/v1/models") async messageModels(@Req() req: FastifyRequest) {
    const models = await this.ctx.catalog.listPublic(
      await this.ctx.apiPrincipal(req),
    );
    return {
      data: models
        .filter((m) => m.kind === "text")
        .map((m) => ({
          id: m.id,
          type: "model",
          display_name: m.label,
          created_at: "2026-01-01T00:00:00Z",
          max_input_tokens: m.context_length,
          max_tokens: m.max_output_tokens,
        })),
      has_more: false,
      first_id: models[0]?.id ?? null,
      last_id: models.at(-1)?.id ?? null,
    };
  }
  @Post("v1/chat/completions") async chat(
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
    @Body() body: unknown,
  ) {
    return this.handle(
      await this.ctx.apiPrincipal(req),
      "chat",
      req,
      reply,
      body,
    );
  }
  @Post(["v1/messages", "api/ai/v1/messages"]) async messages(
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
    @Body() body: unknown,
  ) {
    return this.handle(
      await this.ctx.apiPrincipal(req),
      "messages",
      req,
      reply,
      body,
    );
  }
  @Post("v1/responses") async responses(
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
    @Body() body: unknown,
  ) {
    return this.handle(
      await this.ctx.apiPrincipal(req),
      "responses",
      req,
      reply,
      body,
    );
  }
  @Post("v1/responses/compact") async compact(
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
    @Body() body: unknown,
  ) {
    return this.handle(
      await this.ctx.apiPrincipal(req),
      "responses",
      req,
      reply,
      body,
      true,
    );
  }
  @Get("v1/responses/:id") async retrieve(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
  ) {
    return (
      await this.ctx.inference.state.load(await this.ctx.apiPrincipal(req), id)
    ).response;
  }
  @Delete("v1/responses/:id") async remove(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
  ) {
    return this.ctx.inference.state.remove(
      await this.ctx.apiPrincipal(req),
      id,
    );
  }
  @Post(["v1/messages/count_tokens", "api/ai/v1/messages/count_tokens"])
  async count(@Req() req: FastifyRequest) {
    await this.ctx.apiPrincipal(req);
    throw new GatewayError(
      404,
      "not_found_error",
      "An exact token counter is not available for this model.",
    );
  }
  @Post("api/dashboard/chat") async playground(
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
    @Body() body: unknown,
  ) {
    return this.handle(
      await this.ctx.webPrincipal(req),
      "chat",
      req,
      reply,
      body,
    );
  }
}
