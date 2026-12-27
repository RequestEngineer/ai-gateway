import { randomUUID } from "node:crypto";
import { z } from "zod";
import { Database } from "./database";
import { audit, requireOwner, validate } from "./auth.service";
import { publicModel, type ModelRoute, type Principal } from "./contracts";
import { GatewayError } from "./errors";
import { decimalUsd, usd, withMarkup } from "./money";

const amount = z.string().refine((v) => {
  try {
    usd(v);
    return true;
  } catch {
    return false;
  }
}, "Use a positive decimal USD amount with at most 9 fractional digits.");
const modelSchema = z.object({
  id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,127}$/),
  label: z.string().trim().min(1).max(100),
  kind: z.enum(["text", "image", "video"]),
  provider: z.enum(["atmorouter", "kie"]).optional(),
  upstreamId: z.string().trim().min(1).max(256),
  enabled: z.boolean().default(false),
  contextLength: z.number().int().min(0).max(10_000_000),
  maxOutputTokens: z.number().int().min(1).max(2_000_000),
  capabilities: z
    .object({
      tools: z.boolean().optional(),
      customTools: z.boolean().optional(),
      images: z.boolean().optional(),
      cache: z.boolean().optional(),
      reasoning: z.boolean().optional(),
      structuredOutput: z.boolean().optional(),
      media: z
        .object({
          defaults: z.record(z.string(), z.unknown()).optional(),
          allowedParameters: z
            .record(
              z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
              z.array(z.union([z.string(), z.number(), z.boolean()])).max(30),
            )
            .optional(),
          durations: z
            .array(z.number().int().min(1).max(60))
            .max(20)
            .optional(),
          durationField: z
            .string()
            .regex(/^[a-z][a-z0-9_]{0,63}$/)
            .optional(),
          durationAsString: z.boolean().optional(),
          referenceField: z
            .string()
            .regex(/^[a-z][a-z0-9_]{0,63}$/)
            .optional(),
        })
        .optional(),
    })
    .default({}),
  pricing: z.object({
    input: amount.optional(),
    output: amount.optional(),
    cachedInput: amount.optional(),
    cacheWrite: amount.optional(),
    unit: amount.optional(),
    minimum: amount.optional(),
    verified: z.boolean().default(false),
    billingMode: z.enum(["receipt", "verified_rates"]).default("receipt"),
    updatedAt: z.string().optional(),
    maxAgeSeconds: z.number().int().min(30).max(31_536_000).default(86400),
  }),
  markupBps: z.number().int().min(0).max(1_000_000).nullable().default(null),
});
function route(row: any): ModelRoute & { version: string } {
  return {
    id: row.id,
    label: row.label,
    kind: row.kind,
    provider: row.provider,
    upstreamId: row.upstream_id,
    enabled: row.enabled,
    contextLength: row.context_length,
    maxOutputTokens: row.max_output_tokens,
    capabilities: row.capabilities,
    pricing: row.pricing,
    markupBps: row.markup_bps,
    version: row.current_version,
  };
}

export class CatalogService {
  constructor(private readonly db: Database) {}
  async upsert(actor: Principal, input: unknown) {
    requireOwner(actor);
    const parsed = validate(modelSchema, input);
    const data = {
      ...parsed,
      provider:
        parsed.provider ?? (parsed.kind === "text" ? "atmorouter" : "kie"),
    };
    if ((data.kind === "text") !== (data.provider === "atmorouter"))
      throw new GatewayError(
        400,
        "invalid_request_error",
        "Text and media routes must use their configured service types.",
      );
    if (data.kind === "text" && (!data.pricing.input || !data.pricing.output))
      throw new GatewayError(
        400,
        "invalid_request_error",
        "Text input/output rates are required.",
      );
    if (data.kind !== "text" && !data.pricing.unit)
      throw new GatewayError(
        400,
        "invalid_request_error",
        "Media unit price is required.",
      );
    if (/atmorouter|kie\.ai|^kie[/-]|^atmo[/-]/i.test(data.id))
      throw new GatewayError(
        400,
        "invalid_request_error",
        "Use your own public model ID.",
      );
    const version = randomUUID();
    const pricing = {
      ...data.pricing,
      updatedAt: data.pricing.updatedAt ?? new Date().toISOString(),
    };
    await this.db.transaction(async (client) => {
      await client.query(
        `INSERT INTO models(id,label,kind,provider,upstream_id,enabled,context_length,max_output_tokens,capabilities,pricing,markup_bps,current_version)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT(id) DO UPDATE SET label=excluded.label,kind=excluded.kind,
        provider=excluded.provider,upstream_id=excluded.upstream_id,enabled=excluded.enabled,context_length=excluded.context_length,max_output_tokens=excluded.max_output_tokens,
        capabilities=excluded.capabilities,pricing=excluded.pricing,markup_bps=excluded.markup_bps,current_version=excluded.current_version,updated_at=now()`,
        [
          data.id,
          data.label,
          data.kind,
          data.provider,
          data.upstreamId,
          data.enabled,
          data.contextLength,
          data.maxOutputTokens,
          JSON.stringify(data.capabilities),
          JSON.stringify(pricing),
          data.markupBps,
          version,
        ],
      );
      await client.query(
        "INSERT INTO pricing_versions(id,model_id,pricing,markup_bps) VALUES($1,$2,$3,$4)",
        [version, data.id, JSON.stringify(pricing), data.markupBps],
      );
      await audit(client, actor, "model.configure", data.id, {
        version,
        enabled: data.enabled,
      });
    });
    return { ...data, pricing, version };
  }
  async setMarkup(actor: Principal, scope: string, bps: number | null) {
    requireOwner(actor);
    if (
      !["global", "text", "image", "video"].includes(scope) ||
      (bps !== null &&
        (!Number.isSafeInteger(bps) || bps < 0 || bps > 1_000_000))
    )
      throw new GatewayError(
        400,
        "invalid_request_error",
        "Invalid markup setting.",
      );
    await this.db.transaction(async (client) => {
      await client.query(
        "INSERT INTO settings(key,value) VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        [`markup:${scope}`, JSON.stringify({ bps, version: randomUUID() })],
      );
      await audit(client, actor, "pricing.markup", scope, { bps });
    });
  }
  async markups() {
    return (
      await this.db.query(
        "SELECT key,value FROM settings WHERE key LIKE 'markup:%'",
      )
    ).rows;
  }
  private async effectiveMarkup(model: ModelRoute): Promise<number | null> {
    if (model.markupBps !== null) return model.markupBps;
    const values = (
      await this.db.query(
        "SELECT key,value FROM settings WHERE key=ANY($1::text[])",
        [[`markup:${model.kind}`, "markup:global"]],
      )
    ).rows;
    const specific = values.find((v) => v.key === `markup:${model.kind}`)?.value
      ?.bps;
    return (
      specific ??
      values.find((v) => v.key === "markup:global")?.value?.bps ??
      null
    );
  }
  async resolve(id: string, principal: Principal) {
    if (principal.allowedModels && !principal.allowedModels.includes(id))
      throw new GatewayError(
        403,
        "permission_error",
        "This API key cannot use the requested model.",
      );
    const row = (
      await this.db.query("SELECT * FROM models WHERE id=$1 AND enabled=true", [
        id,
      ])
    ).rows[0];
    if (!row)
      throw new GatewayError(
        404,
        "model_not_found",
        "The requested model is not available.",
        "model",
      );
    const model = route(row);
    model.markupBps = await this.effectiveMarkup(model);
    const updated = Date.parse(model.pricing.updatedAt ?? "");
    if (
      model.markupBps === null ||
      !model.pricing.verified ||
      !Number.isFinite(updated) ||
      Date.now() - updated > (model.pricing.maxAgeSeconds ?? 86400) * 1000
    ) {
      throw new GatewayError(
        503,
        "api_error",
        "Pricing for this model is being updated. Try again later.",
      );
    }
    return model;
  }
  async listOwner(actor: Principal) {
    requireOwner(actor);
    return (
      await this.db.query("SELECT * FROM models ORDER BY kind,id")
    ).rows.map((row) => ({
      ...route(row),
      providerLabel: row.provider === "atmorouter" ? "AtmoRouter" : "KIE",
    }));
  }
  async listPublic(principal?: Principal) {
    const rows = (
      await this.db.query(
        "SELECT * FROM models WHERE enabled=true ORDER BY kind,id",
      )
    ).rows;
    const results = [];
    for (const row of rows) {
      if (principal?.allowedModels && !principal.allowedModels.includes(row.id))
        continue;
      const model = route(row),
        markup = await this.effectiveMarkup(model);
      if (markup === null || !model.pricing.verified) continue;
      const pricing: Record<string, string> = {};
      for (const key of [
        "input",
        "output",
        "cachedInput",
        "cacheWrite",
        "unit",
      ] as const) {
        if (model.pricing[key] !== undefined)
          pricing[key] = decimalUsd(
            withMarkup(usd(model.pricing[key]!), markup),
          );
      }
      const { media, ...capabilities } = model.capabilities;
      results.push({
        ...publicModel(model),
        label: model.label,
        kind: model.kind,
        capabilities: {
          ...capabilities,
          ...(media
            ? {
                mediaOptions: media.allowedParameters ?? {},
                durations: media.durations ?? [5, 10],
              }
            : {}),
        },
        pricing,
      });
    }
    return results;
  }
}
