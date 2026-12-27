import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Post,
  Req,
  Res,
} from "@nestjs/common";
import type { FastifyReply, FastifyRequest } from "fastify";
import { AppContext, CONTEXT } from "../context";

@Controller()
export class OnboardingController {
  constructor(@Inject(CONTEXT) private readonly ctx: AppContext) {}
  @Get("api/auth/config") config() {
    return { registrationEnabled: this.ctx.onboarding.enabled };
  }
  @Get("api/public/models") models() {
    return this.ctx.catalog.listPublic();
  }
  @Post("api/auth/register") @HttpCode(202) register(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ) {
    this.ctx.checkOrigin(req);
    return this.ctx.onboarding.register(body, req.ip);
  }
  @Post("api/auth/resend-verification") @HttpCode(202) resend(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ) {
    this.ctx.checkOrigin(req);
    return this.ctx.onboarding.requestEmail(body, req.ip, "verify");
  }
  @Post("api/auth/forgot-password") @HttpCode(202) forgot(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ) {
    this.ctx.checkOrigin(req);
    return this.ctx.onboarding.requestEmail(body, req.ip, "reset");
  }
  @Post("api/auth/verify-email") @HttpCode(200) async verify(
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Body() body: unknown,
  ) {
    this.ctx.checkOrigin(req);
    const result = await this.ctx.onboarding.verify(body, req.ip);
    const session = await this.ctx.auth.login(
      result.email,
      (body as any).password,
      req.ip,
    );
    reply.header(
      "set-cookie",
      `gateway_session=${session.token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=86400${this.ctx.config.publicUrl.startsWith("https:") ? "; Secure" : ""}`,
    );
    return { user: session.user, csrfToken: session.csrfToken };
  }
  @Post("api/auth/reset-password") @HttpCode(200) reset(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ) {
    this.ctx.checkOrigin(req);
    return this.ctx.onboarding.reset(body, req.ip);
  }
  private clear(reply: FastifyReply) {
    reply.header(
      "set-cookie",
      `gateway_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${this.ctx.config.publicUrl.startsWith("https:") ? "; Secure" : ""}`,
    );
  }
  @Post("api/auth/change-password") @HttpCode(200) async change(
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Body() body: unknown,
  ) {
    const result = await this.ctx.onboarding.changePassword(
      await this.ctx.webPrincipal(req),
      body,
    );
    this.clear(reply);
    return result;
  }
  @Post("api/auth/logout-all") @HttpCode(200) async logoutAll(
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const result = await this.ctx.onboarding.logoutAll(
      await this.ctx.webPrincipal(req),
    );
    this.clear(reply);
    return result;
  }
}
