import {
  Controller,
  Get,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
  Body,
} from "@nestjs/common";
import type { FastifyRequest, FastifyReply } from "fastify";
import { AppContext, CONTEXT } from "../context";
import { object, type Principal } from "../core/contracts";
import { GatewayError } from "../core/errors";
import { ownId } from "../inference/native";

@Controller()
export class MediaController {
  constructor(@Inject(CONTEXT) private readonly ctx: AppContext) {}
  private async principal(req: FastifyRequest) {
    return req.url.startsWith("/api/dashboard")
      ? this.ctx.webPrincipal(req)
      : this.ctx.apiPrincipal(req);
  }
  private idempotency(req: FastifyRequest) {
    return typeof req.headers["idempotency-key"] === "string"
      ? req.headers["idempotency-key"]
      : undefined;
  }
  @Post(["v1/media/jobs", "api/dashboard/media/jobs"]) async create(
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Body() body: unknown,
  ) {
    const job = await this.ctx.media.create(
      await this.principal(req),
      body,
      this.idempotency(req),
      req.id,
    );
    reply.header("x-request-id", req.id);
    return job;
  }
  @Get("api/dashboard/media/jobs") async list(@Req() req: FastifyRequest) {
    return this.ctx.media.list(await this.principal(req));
  }
  @Get(["v1/media/jobs/:id", "api/dashboard/media/jobs/:id"]) async get(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
  ) {
    return this.ctx.media.get(await this.principal(req), id);
  }
  @Get(["v1/media/jobs/:id/content", "api/dashboard/media/jobs/:id/content"])
  async content(
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
    @Param("id") id: string,
  ) {
    return this.sendAsset(
      reply,
      await this.ctx.media.content(await this.principal(req), id),
      req.headers.range,
    );
  }
  @Get("media/assets/:id") async asset(
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
    @Param("id") id: string,
    @Query() query: Record<string, string>,
  ) {
    return this.sendAsset(
      reply,
      await this.ctx.media.publicAsset(
        id,
        query.expires ?? "",
        query.token ?? "",
      ),
      req.headers.range,
    );
  }
  private sendAsset(
    reply: FastifyReply,
    result: { asset: any; body: Buffer },
    range?: string,
  ) {
    const { asset, body } = result;
    reply
      .header("content-type", asset.content_type)
      .header("content-disposition", `inline; filename="${asset.filename}"`)
      .header("accept-ranges", "bytes")
      .header("cache-control", "private, no-store");
    if (range) {
      const match = /^bytes=(\d+)-(\d*)$/.exec(range);
      if (!match)
        return reply
          .code(416)
          .header("content-range", `bytes */${body.length}`)
          .send();
      const start = Number(match[1]),
        end = match[2] ? Number(match[2]) : body.length - 1;
      if (
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start > end ||
        end >= body.length
      )
        return reply
          .code(416)
          .header("content-range", `bytes */${body.length}`)
          .send();
      return reply
        .code(206)
        .header("content-range", `bytes ${start}-${end}/${body.length}`)
        .send(body.subarray(start, end + 1));
    }
    return reply.code(200).send(body);
  }
  @Post(["v1/uploads", "api/dashboard/uploads"]) async upload(
    @Req() req: FastifyRequest,
  ) {
    const principal = await this.principal(req),
      file = await req.file();
    if (!file)
      throw new GatewayError(
        400,
        "invalid_request_error",
        "An image file is required.",
      );
    return this.ctx.media.upload(
      principal,
      await file.toBuffer(),
      file.mimetype,
    );
  }
  @Post("v1/images/generations") async image(
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
    @Body() value: unknown,
  ) {
    return this.imageResult(
      await this.principal(req),
      req,
      reply,
      object(value),
    );
  }
  @Post("v1/images/edits") async edit(
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
  ) {
    const principal = await this.principal(req),
      fields: any = {};
    let referenceAssetId: string | undefined;
    for await (const part of req.parts()) {
      if (part.type === "file") {
        if (part.fieldname !== "image" || referenceAssetId)
          throw new GatewayError(
            400,
            "invalid_request_error",
            "A single image file is supported.",
          );
        referenceAssetId = (
          await this.ctx.media.upload(
            principal,
            await part.toBuffer(),
            part.mimetype,
          )
        ).id;
      } else fields[part.fieldname] = part.value;
    }
    if (!referenceAssetId)
      throw new GatewayError(
        400,
        "invalid_request_error",
        "An image file is required.",
        "image",
      );
    return this.imageResult(principal, req, reply, {
      ...fields,
      referenceAssetId,
      n: fields.n === undefined ? 1 : Number(fields.n),
    });
  }
  private async imageResult(
    principal: Principal,
    req: FastifyRequest,
    reply: FastifyReply,
    body: any,
  ) {
    for (const key of Object.keys(body))
      if (
        ![
          "model",
          "prompt",
          "n",
          "response_format",
          "options",
          "referenceAssetId",
          "user",
        ].includes(key)
      )
        throw new GatewayError(
          400,
          "invalid_request_error",
          "Unsupported image parameter. Use a configured media option.",
          key,
        );
    if (body.n !== undefined && body.n !== 1)
      throw new GatewayError(
        400,
        "invalid_request_error",
        "This model supports one image per request.",
        "n",
      );
    if (
      body.response_format !== undefined &&
      !["url", "b64_json"].includes(body.response_format)
    )
      throw new GatewayError(
        400,
        "invalid_request_error",
        "Unsupported image response format.",
        "response_format",
      );
    const route = await this.ctx.catalog.resolve(body.model, principal);
    if (route.kind !== "image")
      throw new GatewayError(
        400,
        "invalid_request_error",
        "Choose an image model.",
        "model",
      );
    let job = await this.ctx.media.create(
      principal,
      {
        model: body.model,
        prompt: body.prompt,
        options: body.options,
        referenceAssetId: body.referenceAssetId,
      },
      this.idempotency(req),
      req.id,
      "images",
    );
    const deadline = Date.now() + 120000;
    while (
      !["succeeded", "failed", "unknown"].includes(job.status) &&
      Date.now() < deadline &&
      !reply.raw.destroyed
    ) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      job = await this.ctx.media.get(principal, job.id);
    }
    reply.header("x-request-id", req.id);
    if (job.status !== "succeeded")
      throw new GatewayError(
        job.status === "failed" ? 502 : 504,
        "api_error",
        `Image generation ${job.status === "failed" ? "failed" : "is still pending"}. Track the accepted task with request ID ${req.id}.`,
      );
    if (body.response_format === "b64_json") {
      const result = await this.ctx.media.content(principal, job.id);
      return reply
        .code(200)
        .send({
          created: job.created_at,
          data: [{ b64_json: result.body.toString("base64") }],
        });
    }
    return reply
      .code(200)
      .send({ created: job.created_at, data: [{ url: job.result!.url }] });
  }
}
