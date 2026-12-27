import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Post,
  Query,
  Req,
} from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { CONTEXT, AppContext } from "../context";
import { decimalUsd } from "../core/money";

@Controller("api/dashboard")
export class DashboardController {
  constructor(@Inject(CONTEXT) private readonly ctx: AppContext) {}
  @Get("overview") async overview(@Req() req: FastifyRequest) {
    const principal = await this.ctx.webPrincipal(req);
    const [wallet, requests, stats] = await Promise.all([
      this.ctx.ledger.balance(principal.customerId),
      this.ctx.ledger.history(principal, { days: 30 }),
      this.ctx.db.query(
        `SELECT coalesce(sum(charged_nanos),0) AS spent,count(*)::integer AS requests,
        count(*) FILTER(WHERE status='pending_settlement')::integer AS pending FROM requests WHERE customer_id=$1 AND created_at>now()-interval '30 days'`,
        [principal.customerId],
      ),
    ]);
    const daily = (
      await this.ctx.db.query(
        `SELECT to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD') AS day,coalesce(sum(charged_nanos),0) AS cost
      FROM requests WHERE customer_id=$1 AND created_at>now()-interval '30 days' GROUP BY day ORDER BY day`,
        [principal.customerId],
      )
    ).rows;
    return {
      wallet,
      stats: {
        spent: decimalUsd(BigInt(stats.rows[0].spent)),
        requests: stats.rows[0].requests,
        pending: stats.rows[0].pending,
      },
      daily: daily.map((row) => ({
        day: row.day,
        cost: decimalUsd(BigInt(row.cost)),
      })),
      requests: requests.slice(0, 12),
    };
  }
  @Get("keys") async keys(@Req() req: FastifyRequest) {
    return this.ctx.auth.listApiKeys(await this.ctx.webPrincipal(req));
  }
  @Post("keys") async createKey(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ) {
    return this.ctx.auth.createApiKey(await this.ctx.webPrincipal(req), body);
  }
  @Delete("keys/:id") async revoke(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
  ) {
    await this.ctx.auth.revokeApiKey(await this.ctx.webPrincipal(req), id);
    return { ok: true };
  }
  @Get("models") async models(@Req() req: FastifyRequest) {
    return this.ctx.catalog.listPublic(await this.ctx.webPrincipal(req));
  }
  @Get("requests") async requests(
    @Req() req: FastifyRequest,
    @Query() query: Record<string, string>,
  ) {
    return this.ctx.ledger.history(await this.ctx.webPrincipal(req), {
      model: query.model || undefined,
      status: query.status || undefined,
      keyId: query.keyId || undefined,
      days: Number(query.days) || 30,
    });
  }
  @Get("requests/:id") async request(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
  ) {
    return this.ctx.ledger.request(await this.ctx.webPrincipal(req), id);
  }
  @Get("ledger") async ledger(@Req() req: FastifyRequest) {
    const principal = await this.ctx.webPrincipal(req);
    return (
      await this.ctx.db.query(
        "SELECT id,kind,amount_nanos,reason,created_at FROM wallet_ledger WHERE customer_id=$1 ORDER BY created_at DESC LIMIT 200",
        [principal.customerId],
      )
    ).rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      amount: decimalUsd(BigInt(row.amount_nanos)),
      reason: row.reason,
      createdAt: row.created_at,
    }));
  }
  @Get("connection") async connection(@Req() req: FastifyRequest) {
    await this.ctx.webPrincipal(req);
    return {
      baseUrl: `${this.ctx.config.publicUrl}/v1`,
      anthropicBaseUrl: `${this.ctx.config.publicUrl}/api/ai`,
      brand: "Gateway",
      verification: { cli: "pending", cache: "pending", billing: "pending" },
    };
  }
}
