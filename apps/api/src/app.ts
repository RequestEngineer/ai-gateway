import "reflect-metadata";
import {
  ArgumentsHost,
  Catch,
  Controller,
  ExceptionFilter,
  Get,
  HttpException,
  Module,
  type DynamicModule,
} from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from "@nestjs/platform-fastify";
import type { FastifyReply, FastifyRequest } from "fastify";
import { randomUUID } from "node:crypto";
import { AppContext, CONTEXT } from "./context";
import type { MailSender } from "./core/mail.service";
import { OnboardingController } from "./dashboard/onboarding.controller";
import { Database } from "./core/database";
import type { Config } from "./core/config";
import { errorBody, GatewayError } from "./core/errors";
import { AuthController } from "./dashboard/auth.controller";
import { DashboardController } from "./dashboard/dashboard.controller";
import { AdminController } from "./dashboard/admin.controller";
import { InferenceController } from "./inference/inference.controller";
import { MediaController } from "./media/media.controller";
import multipart from "@fastify/multipart";

@Catch()
class SafeExceptionFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp(),
      reply = http.getResponse<FastifyReply>(),
      req = http.getRequest<FastifyRequest>();
    if (reply.raw.headersSent) {
      if (!reply.raw.writableEnded) reply.raw.end();
      return;
    }
    const normalized =
      error instanceof GatewayError
        ? error
        : error instanceof HttpException
          ? new GatewayError(
              error.getStatus(),
              "invalid_request_error",
              error.getStatus() === 404
                ? "Endpoint not found."
                : "The request is invalid.",
            )
          : error;
    const status = normalized instanceof GatewayError ? normalized.status : 502;
    const protocol =
      req.url.startsWith("/v1/messages") || req.url.startsWith("/api/ai/")
        ? "messages"
        : "chat";
    reply
      .status(status)
      .header("x-request-id", req.id)
      .header("cache-control", "no-store")
      .send(errorBody(normalized, protocol, req.id));
  }
}
@Controller()
class HealthController {
  @Get("health") health() {
    return { status: "ok" };
  }
}
@Module({})
class GatewayModule {
  static register(ctx: AppContext): DynamicModule {
    return {
      module: GatewayModule,
      providers: [{ provide: CONTEXT, useValue: ctx }],
      controllers: [
        HealthController,
        AuthController,
        DashboardController,
        AdminController,
        InferenceController,
        MediaController,
        OnboardingController,
      ],
    };
  }
}
export async function createApplication(
  config: Config,
  options: { db?: Database; mailer?: MailSender } = {},
) {
  const db =
    options.db ?? new Database(config.databaseUrl, config.databaseSchema);
  await db.init();
  const ctx = new AppContext(config, db, !options.db, options.mailer);
  const adapter = new FastifyAdapter({
    bodyLimit: 16 * 1024 * 1024,
    genReqId: () => `req_${randomUUID().replaceAll("-", "")}`,
    trustProxy: config.trustProxy
      ? (_address: string, hop: number) => hop === 0
      : false,
    logger: false,
  });
  await adapter.getInstance().register(multipart, {
    limits: { fileSize: 20 * 1024 * 1024, files: 1, fields: 12, parts: 13 },
  });
  const app = await NestFactory.create<NestFastifyApplication>(
    GatewayModule.register(ctx),
    adapter,
    { logger: false },
  );
  app.useGlobalFilters(new SafeExceptionFilter());
  adapter.getInstance().addHook("onSend", async (_request, reply, payload) => {
    reply
      .header("cache-control", "no-store")
      .header("x-content-type-options", "nosniff")
      .header("referrer-policy", "no-referrer");
    return payload;
  });
  app.enableShutdownHooks();
  await app.init();
  await adapter.getInstance().ready();
  return app;
}
