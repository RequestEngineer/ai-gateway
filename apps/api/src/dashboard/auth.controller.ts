import { Body, Controller, Get, Inject, Post, Req, Res } from "@nestjs/common";
import type { FastifyReply, FastifyRequest } from "fastify";
import { CONTEXT, AppContext } from "../context";
import { validate } from "../core/auth.service";
import { z } from "zod";

@Controller("api/auth")
export class AuthController {
  constructor(@Inject(CONTEXT) private readonly ctx: AppContext) {}
  private cookie(value: string, age: number) {
    return `gateway_session=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${new URL(this.ctx.config.publicUrl).protocol === "https:" ? "; Secure" : ""}`;
  }
  @Post("login") async login(
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Body() body: unknown,
  ) {
    this.ctx.checkOrigin(req);
    const input = validate(
      z.object({ email: z.string().max(254), password: z.string().max(256) }),
      body,
    );
    const session = await this.ctx.auth.login(
      input.email,
      input.password,
      req.ip,
    );
    reply
      .header("set-cookie", this.cookie(session.token, 86400))
      .header("cache-control", "no-store");
    return { user: session.user, csrfToken: session.csrfToken };
  }
  @Get("me") async me(
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const session = await this.ctx.webSession(req);
    reply.header("cache-control", "no-store");
    return { user: session.user, csrfToken: session.csrfToken };
  }
  @Post("logout") async logout(
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    await this.ctx.webPrincipal(req);
    await this.ctx.auth.logout(this.ctx.sessionToken(req));
    reply.header("set-cookie", this.cookie("", 0));
    return { ok: true };
  }
  @Post("activate") async activate(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ) {
    this.ctx.checkOrigin(req);
    const input = validate(
      z.object({
        token: z.string().min(20).max(200),
        password: z.string().min(12).max(256),
      }),
      body,
    );
    await this.ctx.auth.activate(input.token, input.password);
    return { ok: true };
  }
}
