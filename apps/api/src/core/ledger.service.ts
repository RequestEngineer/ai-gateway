import { randomUUID } from "node:crypto";
import { z } from "zod";
import { Database } from "./database";
import type { Principal } from "./contracts";
import { GatewayError } from "./errors";
import { audit, requireOwner } from "./auth.service";
import { decimalUsd, usd, withMarkup, type TokenUsage } from "./money";

export interface ReservationInput {
  requestId: string;
  model: string;
  protocol: string;
  maximumCostNanos: bigint;
  bodyHash: string;
  idempotencyKey?: string;
  priceSnapshot: Record<string, any>;
}
interface ManualReconciliation {
  actor: Principal;
  evidence: string;
}
function validateManual(manual?: ManualReconciliation) {
  if (!manual) return;
  requireOwner(manual.actor);
  if (
    typeof manual.evidence !== "string" ||
    manual.evidence.trim().length < 5 ||
    manual.evidence.length > 500
  )
    throw new GatewayError(
      400,
      "invalid_request_error",
      "Reconciliation evidence is required.",
    );
}

function customerId(value: string) {
  if (!z.uuid().safeParse(value).success)
    throw new GatewayError(404, "not_found_error", "Account not found.");
}
function snapshot(row: any) {
  return {
    requestId: row.id,
    isExisting: true,
    status: row.status,
    reservedNanos: BigInt(row.reserved_nanos),
    resultEncrypted: row.result_encrypted,
  };
}

export class LedgerService {
  constructor(private readonly db: Database) {}
  async balance(id: string) {
    customerId(id);
    const row = (
      await this.db.query(
        "SELECT balance_nanos,reserved_nanos FROM customers WHERE id=$1",
        [id],
      )
    ).rows[0];
    if (!row)
      throw new GatewayError(404, "not_found_error", "Account not found.");
    const balance = BigInt(row.balance_nanos),
      reserved = BigInt(row.reserved_nanos);
    return {
      balance: decimalUsd(balance),
      reserved: decimalUsd(reserved),
      available: decimalUsd(balance - reserved),
    };
  }
  async credit(
    actor: Principal,
    id: string,
    amount: string,
    reference: string,
    reason: string,
  ) {
    requireOwner(actor);
    customerId(id);
    const value = usd(amount);
    if (
      value <= 0n ||
      !reference ||
      reference.length > 128 ||
      !reason.trim() ||
      reason.length > 500
    )
      throw new GatewayError(
        400,
        "invalid_request_error",
        "Positive amount, reference and reason are required.",
      );
    await this.db.transaction(async (client) => {
      if (
        !(
          await client.query(
            "SELECT id FROM customers WHERE id=$1 FOR UPDATE",
            [id],
          )
        ).rows[0]
      )
        throw new GatewayError(404, "not_found_error", "Account not found.");
      const existing = (
        await client.query(
          "SELECT amount_nanos,kind FROM wallet_ledger WHERE customer_id=$1 AND reference=$2",
          [id, reference],
        )
      ).rows[0];
      if (existing) {
        if (
          existing.kind !== "credit" ||
          BigInt(existing.amount_nanos) !== value
        )
          throw new GatewayError(
            409,
            "conflict",
            "This reference was already used for another operation.",
          );
        return;
      }
      await client.query(
        "UPDATE customers SET balance_nanos=balance_nanos+$1 WHERE id=$2",
        [value.toString(), id],
      );
      await client.query(
        "INSERT INTO wallet_ledger(id,customer_id,kind,amount_nanos,reference,reason,actor_id) VALUES($1,$2,'credit',$3,$4,$5,$6)",
        [
          randomUUID(),
          id,
          value.toString(),
          reference,
          reason,
          actor.userId ?? null,
        ],
      );
      await audit(client, actor, "wallet.credit", id, {
        amount: decimalUsd(value),
        reference,
        reason,
      });
    });
    return this.balance(id);
  }
  async reserve(principal: Principal, input: ReservationInput) {
    if (
      input.maximumCostNanos < 0n ||
      !Number.isSafeInteger(input.priceSnapshot.markupBps) ||
      input.priceSnapshot.markupBps < 0
    )
      throw new GatewayError(
        400,
        "invalid_request_error",
        "Pricing is not configured.",
      );
    if (
      input.idempotencyKey &&
      (input.idempotencyKey.length > 128 ||
        !/^[\x21-\x7e]+$/.test(input.idempotencyKey))
    )
      throw new GatewayError(
        400,
        "invalid_request_error",
        "Invalid Idempotency-Key.",
      );
    return this.db.transaction(async (client) => {
      const customer = (
        await client.query("SELECT * FROM customers WHERE id=$1 FOR UPDATE", [
          principal.customerId,
        ])
      ).rows[0];
      if (!customer || customer.status !== "active")
        throw new GatewayError(
          403,
          "permission_error",
          "Account is unavailable.",
        );
      if (input.idempotencyKey) {
        const prior = (
          await client.query(
            "SELECT * FROM requests WHERE customer_id=$1 AND protocol=$2 AND idempotency_key=$3",
            [principal.customerId, input.protocol, input.idempotencyKey],
          )
        ).rows[0];
        if (prior) {
          if (prior.body_hash !== input.bodyHash)
            throw new GatewayError(
              409,
              "conflict",
              "Idempotency-Key was used with a different request.",
            );
          return snapshot(prior);
        }
      }
      const counts = (
        await client.query(
          `SELECT count(*) FILTER(WHERE created_at>now()-interval '1 minute')::integer AS recent,
        count(*) FILTER(WHERE finished_at IS NULL)::integer AS running FROM requests WHERE customer_id=$1`,
          [principal.customerId],
        )
      ).rows[0];
      if (
        counts.recent >= customer.rpm ||
        counts.running >= customer.concurrency
      )
        throw new GatewayError(
          429,
          "rate_limit_error",
          "Account request limit reached.",
        );
      if (principal.keyId) {
        const key = (
          await client.query(
            "SELECT * FROM api_keys WHERE id=$1 AND customer_id=$2 AND revoked_at IS NULL",
            [principal.keyId, principal.customerId],
          )
        ).rows[0];
        if (!key)
          throw new GatewayError(
            401,
            "authentication_error",
            "Invalid API key.",
          );
        const keyStats = (
          await client.query(
            `SELECT count(*) FILTER(WHERE created_at>now()-interval '1 minute')::integer AS recent,
          count(*) FILTER(WHERE finished_at IS NULL)::integer AS running,
          coalesce(sum(CASE WHEN status='settled' THEN charged_nanos WHEN status IN ('reserved','pending_settlement') THEN reserved_nanos ELSE 0 END),0) AS allocated
          FROM requests WHERE key_id=$1`,
            [principal.keyId],
          )
        ).rows[0];
        if (keyStats.recent >= key.rpm || keyStats.running >= key.concurrency)
          throw new GatewayError(
            429,
            "rate_limit_error",
            "API key request limit reached.",
          );
        if (
          key.budget_nanos !== null &&
          BigInt(keyStats.allocated) + input.maximumCostNanos >
            BigInt(key.budget_nanos)
        )
          throw new GatewayError(
            402,
            "insufficient_quota",
            "API key spending limit reached.",
          );
      }
      if (
        BigInt(customer.balance_nanos) - BigInt(customer.reserved_nanos) <
        input.maximumCostNanos
      )
        throw new GatewayError(
          402,
          "insufficient_quota",
          "Insufficient available balance for this request.",
        );
      await client.query(
        "UPDATE customers SET reserved_nanos=reserved_nanos+$1 WHERE id=$2",
        [input.maximumCostNanos.toString(), principal.customerId],
      );
      await client.query(
        `INSERT INTO requests(id,customer_id,key_id,user_id,model_id,protocol,price_snapshot,reserved_nanos,idempotency_key,body_hash)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [
          input.requestId,
          principal.customerId,
          principal.keyId ?? null,
          principal.userId ?? null,
          input.model,
          input.protocol,
          JSON.stringify(input.priceSnapshot),
          input.maximumCostNanos.toString(),
          input.idempotencyKey ?? null,
          input.bodyHash,
        ],
      );
      return {
        requestId: input.requestId,
        isExisting: false,
        status: "reserved",
        reservedNanos: input.maximumCostNanos,
        resultEncrypted: null,
      };
    });
  }
  async markPending(id: string, code = "usage_missing") {
    await this.db.query(
      "UPDATE requests SET status='pending_settlement',finished_at=coalesce(finished_at,now()),error_code=$2,updated_at=now() WHERE id=$1 AND status='reserved'",
      [id, code],
    );
  }
  async renewLease(id: string) {
    await this.db.query(
      "UPDATE requests SET lease_until=now()+interval '90 seconds' WHERE id=$1 AND status='reserved'",
      [id],
    );
  }
  keepAlive(id: string) {
    const timer = setInterval(() => {
      void this.renewLease(id).catch(() => {});
    }, 20_000);
    timer.unref();
    return () => clearInterval(timer);
  }
  async recoverAbandoned() {
    await this.db
      .query(`UPDATE requests r SET status='pending_settlement',finished_at=now(),updated_at=now(),error_code='execution_interrupted'
      WHERE r.status='reserved' AND r.lease_until<now()
      AND NOT EXISTS(SELECT 1 FROM media_jobs j WHERE j.request_id=r.id AND j.status IN ('queued','running'))`);
  }
  async settle(
    id: string,
    data: {
      wholesaleNanos: bigint;
      usage?: TokenUsage;
      latencyMs?: number;
      resultEncrypted?: string;
      manual?: ManualReconciliation;
    },
  ) {
    if (data.wholesaleNanos < 0n) throw new Error("Negative settlement");
    validateManual(data.manual);
    await this.db.transaction(async (client) => {
      const initial = (
        await client.query("SELECT customer_id FROM requests WHERE id=$1", [id])
      ).rows[0];
      if (!initial)
        throw new GatewayError(404, "not_found_error", "Request not found.");
      await client.query("SELECT id FROM customers WHERE id=$1 FOR UPDATE", [
        initial.customer_id,
      ]);
      const request = (
        await client.query("SELECT * FROM requests WHERE id=$1 FOR UPDATE", [
          id,
        ])
      ).rows[0];
      if (request.status === "settled") {
        if (BigInt(request.wholesale_nanos) !== data.wholesaleNanos)
          throw new GatewayError(
            409,
            "conflict",
            "This request already has a different settlement.",
          );
        return;
      }
      if (!["reserved", "pending_settlement"].includes(request.status))
        throw new GatewayError(
          409,
          "conflict",
          "Request is not available for settlement.",
        );
      if (data.manual && request.status !== "pending_settlement")
        throw new GatewayError(
          409,
          "conflict",
          "Active executions cannot be manually reconciled.",
        );
      const requested = withMarkup(
        data.wholesaleNanos,
        request.price_snapshot.markupBps,
      );
      const reserved = BigInt(request.reserved_nanos);
      // A public maximum quote is binding. Unexpected supplier overage belongs to the operator.
      const charge = requested > reserved ? reserved : requested;
      const overage = requested > reserved ? requested - reserved : 0n;
      await client.query(
        "UPDATE customers SET balance_nanos=balance_nanos-$1,reserved_nanos=reserved_nanos-$2 WHERE id=$3",
        [charge.toString(), reserved.toString(), request.customer_id],
      );
      await client.query(
        `INSERT INTO wallet_ledger(id,customer_id,request_id,kind,amount_nanos,reference,reason)
        VALUES($1,$2,$3,'charge',$4,$5,'API usage')`,
        [
          randomUUID(),
          request.customer_id,
          id,
          (-charge).toString(),
          `request:${id}`,
        ],
      );
      await client.query(
        `UPDATE requests SET status='settled',charged_nanos=$2,wholesale_nanos=$3,usage=coalesce($4::jsonb,usage),
        latency_ms=$5,result_encrypted=$6,overage_nanos=$7,error_code=CASE WHEN $7::numeric>0 THEN 'quote_exceeded' ELSE NULL END,
        finished_at=coalesce(finished_at,now()),updated_at=now() WHERE id=$1`,
        [
          id,
          charge.toString(),
          data.wholesaleNanos.toString(),
          data.usage ? JSON.stringify(data.usage) : null,
          data.latencyMs ?? null,
          data.resultEncrypted ?? null,
          overage.toString(),
        ],
      );
      if (data.manual)
        await audit(
          client,
          data.manual.actor,
          "request.manual_settlement",
          id,
          {
            evidence: data.manual.evidence,
            wholesale: decimalUsd(data.wholesaleNanos),
          },
        );
    });
  }
  async release(
    id: string,
    code = "not_executed",
    manual?: ManualReconciliation,
  ) {
    validateManual(manual);
    await this.db.transaction(async (client) => {
      const initial = (
        await client.query("SELECT customer_id FROM requests WHERE id=$1", [id])
      ).rows[0];
      if (!initial) return;
      await client.query("SELECT id FROM customers WHERE id=$1 FOR UPDATE", [
        initial.customer_id,
      ]);
      const request = (
        await client.query("SELECT * FROM requests WHERE id=$1 FOR UPDATE", [
          id,
        ])
      ).rows[0];
      if (request.status === "released") return;
      if (!["reserved", "pending_settlement"].includes(request.status))
        throw new GatewayError(
          409,
          "conflict",
          "A settled request cannot be released.",
        );
      if (manual && request.status !== "pending_settlement")
        throw new GatewayError(
          409,
          "conflict",
          "Active executions cannot be manually reconciled.",
        );
      await client.query(
        "UPDATE customers SET reserved_nanos=reserved_nanos-$1 WHERE id=$2",
        [request.reserved_nanos, request.customer_id],
      );
      await client.query(
        "UPDATE requests SET status='released',error_code=$2,finished_at=now(),updated_at=now() WHERE id=$1",
        [id, code],
      );
      if (manual)
        await audit(client, manual.actor, "request.manual_release", id, {
          evidence: manual.evidence,
        });
    });
  }
  private publicRequest(row: any) {
    return {
      id: row.id,
      model: row.model_id,
      protocol: row.protocol,
      status: row.status,
      cost:
        row.charged_nanos === null
          ? null
          : decimalUsd(BigInt(row.charged_nanos)),
      reserved: decimalUsd(BigInt(row.reserved_nanos)),
      usage: row.usage,
      latencyMs: row.latency_ms,
      errorCode: row.error_code,
      createdAt: row.created_at,
      finishedAt: row.finished_at,
      keyId: row.key_id,
    };
  }
  async request(principal: Principal, id: string) {
    const row = (
      await this.db.query(
        "SELECT * FROM requests WHERE id=$1 AND customer_id=$2",
        [id, principal.customerId],
      )
    ).rows[0];
    if (!row)
      throw new GatewayError(404, "not_found_error", "Request not found.");
    return this.publicRequest(row);
  }
  async history(
    principal: Principal,
    filters: {
      model?: string;
      status?: string;
      keyId?: string;
      days?: number;
    } = {},
  ) {
    const days = Math.min(
      365,
      Math.max(
        1,
        Number.isFinite(filters.days) ? Math.floor(filters.days!) : 30,
      ),
    );
    const rows = (
      await this.db.query(
        `SELECT * FROM requests WHERE customer_id=$1 AND created_at>now()-($2::integer*interval '1 day')
      AND ($3::text IS NULL OR model_id=$3) AND ($4::text IS NULL OR status=$4) AND ($5::text IS NULL OR key_id::text=$5)
      ORDER BY created_at DESC LIMIT 200`,
        [
          principal.customerId,
          days,
          filters.model ?? null,
          filters.status ?? null,
          filters.keyId ?? null,
        ],
      )
    ).rows;
    return rows.map((row) => this.publicRequest(row));
  }
}
