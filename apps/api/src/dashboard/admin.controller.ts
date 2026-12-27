import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import { CONTEXT, AppContext } from "../context";
import { audit, requireOwner, validate } from "../core/auth.service";
import { decimalUsd, usd } from "../core/money";
import { GatewayError } from "../core/errors";

@Controller("api/admin")
export class AdminController {
  constructor(@Inject(CONTEXT) private readonly ctx: AppContext) {}
  private async owner(req: FastifyRequest) {
    const actor = await this.ctx.webPrincipal(req);
    requireOwner(actor);
    return actor;
  }
  @Get("customers") async customers(@Req() req: FastifyRequest) {
    await this.owner(req);
    return (
      await this.ctx.db.query(
        `SELECT c.*,u.email,u.role,u.signup_source,(u.email_verified_at IS NOT NULL AND u.password_hash IS NOT NULL) AS activated FROM customers c JOIN users u ON u.customer_id=c.id ORDER BY c.created_at DESC`,
      )
    ).rows.map((row) => ({
      id: row.id,
      name: row.name,
      email: row.email,
      role: row.role,
      status: row.status,
      activated: row.activated,
      signupSource: row.signup_source,
      rpm: row.rpm,
      concurrency: row.concurrency,
      balance: decimalUsd(BigInt(row.balance_nanos)),
      reserved: decimalUsd(BigInt(row.reserved_nanos)),
      available: decimalUsd(
        BigInt(row.balance_nanos) - BigInt(row.reserved_nanos),
      ),
      createdAt: row.created_at,
    }));
  }
  @Post("customers") async create(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ) {
    return this.ctx.auth.createCustomer(await this.owner(req), body);
  }
  @Post("customers/:id/activation") async activation(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
  ) {
    return this.ctx.auth.newActivation(await this.owner(req), id);
  }
  @Patch("customers/:id") async update(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const actor = await this.owner(req);
    const data = validate(
      z.object({
        name: z.string().min(1).max(100),
        status: z.enum(["active", "blocked"]),
        rpm: z.number().int().min(1).max(10000),
        concurrency: z.number().int().min(1).max(100),
      }),
      body,
    );
    validate(z.uuid(), id);
    if (id === actor.customerId && data.status === "blocked")
      throw new GatewayError(
        400,
        "invalid_request_error",
        "Cannot block your own owner account.",
      );
    await this.ctx.db.transaction(async (client) => {
      const result = await client.query(
        "UPDATE customers SET name=$1,status=$2,rpm=$3,concurrency=$4 WHERE id=$5 RETURNING id",
        [data.name, data.status, data.rpm, data.concurrency, id],
      );
      if (!result.rows.length)
        throw new GatewayError(404, "not_found_error", "Account not found.");
      if (data.status === "blocked")
        await client.query(
          "DELETE FROM sessions WHERE user_id IN(SELECT id FROM users WHERE customer_id=$1)",
          [id],
        );
      await audit(client, actor, "customer.update", id, data);
    });
    return { ok: true };
  }
  @Post("customers/:id/credits") async credit(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const actor = await this.owner(req),
      data = validate(
        z.object({
          amount: z.string(),
          reference: z.string().min(1).max(128),
          reason: z.string().min(1).max(500),
        }),
        body,
      );
    return this.ctx.ledger.credit(
      actor,
      id,
      data.amount,
      data.reference,
      data.reason,
    );
  }
  @Get("models") async models(@Req() req: FastifyRequest) {
    return this.ctx.catalog.listOwner(await this.owner(req));
  }
  @Put("models") async configure(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ) {
    return this.ctx.catalog.upsert(await this.owner(req), body);
  }
  @Get("pricing") async pricing(@Req() req: FastifyRequest) {
    await this.owner(req);
    return this.ctx.catalog.markups();
  }
  @Put("pricing/:scope") async markup(
    @Req() req: FastifyRequest,
    @Param("scope") scope: string,
    @Body() body: unknown,
  ) {
    const actor = await this.owner(req),
      data = validate(
        z.object({
          markupBps: z.number().int().min(0).max(1000000).nullable(),
        }),
        body,
      );
    await this.ctx.catalog.setMarkup(actor, scope, data.markupBps);
    return { ok: true };
  }
  @Get("requests") async requests(
    @Req() req: FastifyRequest,
    @Query() query: Record<string, string>,
  ) {
    await this.owner(req);
    return (
      await this.ctx.db.query(
        `SELECT r.*,c.name AS customer_name FROM requests r JOIN customers c ON c.id=r.customer_id
      WHERE ($1::text IS NULL OR r.status=$1) AND ($2::text IS NULL OR r.customer_id::text=$2) ORDER BY r.created_at DESC LIMIT 200`,
        [query.status || null, query.customerId || null],
      )
    ).rows.map((row) => ({
      id: row.id,
      customerId: row.customer_id,
      customerName: row.customer_name,
      model: row.model_id,
      protocol: row.protocol,
      status: row.status,
      cost:
        row.charged_nanos === null
          ? null
          : decimalUsd(BigInt(row.charged_nanos)),
      wholesale:
        row.wholesale_nanos === null
          ? null
          : decimalUsd(BigInt(row.wholesale_nanos)),
      profit:
        row.wholesale_nanos === null || row.charged_nanos === null
          ? null
          : decimalUsd(BigInt(row.charged_nanos) - BigInt(row.wholesale_nanos)),
      reserved: decimalUsd(BigInt(row.reserved_nanos)),
      usage: row.usage,
      errorCode: row.error_code,
      createdAt: row.created_at,
      latencyMs: row.latency_ms,
    }));
  }
  @Post("requests/:id/settle") async settle(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const actor = await this.owner(req),
      data = validate(
        z.object({
          wholesale: z.string(),
          evidence: z.string().min(5).max(500),
        }),
        body,
      );
    await this.ctx.ledger.settle(id, {
      wholesaleNanos: usd(data.wholesale),
      manual: { actor, evidence: data.evidence },
    });
    return { ok: true };
  }
  @Post("requests/:id/release") async release(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const actor = await this.owner(req),
      data = validate(
        z.object({
          confirmedNoCharge: z.literal(true),
          evidence: z.string().min(5).max(500),
        }),
        body,
      );
    await this.ctx.ledger.release(id, "operator_verified_no_charge", {
      actor,
      evidence: data.evidence,
    });
    return { ok: true };
  }
  @Get("status") async status(@Req() req: FastifyRequest) {
    await this.owner(req);
    await this.ctx.db.query("SELECT 1");
    return {
      database: "ready",
      email: {
        enabled: this.ctx.onboarding.enabled,
        mode: this.ctx.config.mail?.mode ?? "disabled",
        queue: await this.ctx.mailQueue.status(),
      },
      providers: [
        {
          kind: "text",
          label: "AtmoRouter",
          configured: Boolean(this.ctx.config.atmoKey),
          liveVerified: false,
        },
        {
          kind: "media",
          label: "KIE",
          configured: Boolean(this.ctx.config.kieKey),
          liveVerified: false,
        },
      ],
      redis: { configured: Boolean(this.ctx.config.redisUrl) },
      storage: { configured: Boolean(this.ctx.config.storageEndpoint) },
      verification: { cli: "pending", cache: "pending", billing: "pending" },
    };
  }
  @Get("audit") async audits(@Req() req: FastifyRequest) {
    await this.owner(req);
    return (
      await this.ctx.db.query(
        "SELECT id,action,target,details,created_at FROM admin_audit ORDER BY created_at DESC LIMIT 200",
      )
    ).rows;
  }
}
