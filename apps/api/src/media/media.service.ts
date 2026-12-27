import {
  createHash,
  createHmac,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { Queue, Worker, type ConnectionOptions } from "bullmq";
import { z } from "zod";
import { Database } from "../core/database";
import { LedgerService } from "../core/ledger.service";
import { CatalogService } from "../core/catalog.service";
import { validate } from "../core/auth.service";
import { object, type Principal } from "../core/contracts";
import type { Config } from "../core/config";
import { GatewayError } from "../core/errors";
import { usd, withMarkup } from "../core/money";
import { ownId } from "../inference/native";
import { ResponseState } from "../inference/state";
import { StorageService } from "./storage";
import { downloadMedia } from "./download";

const jobInput = z.object({
  model: z.string().min(1).max(128),
  prompt: z.string().min(1).max(20000),
  seconds: z.number().int().min(1).max(60).optional(),
  options: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
    .default({}),
  referenceAssetId: z.string().optional(),
});
export class MediaService {
  readonly storage: StorageService;
  private readonly state: ResponseState;
  private queue?: Queue;
  private worker?: Worker;
  private timer?: NodeJS.Timeout;
  private readonly inlineTimers = new Set<NodeJS.Timeout>();
  constructor(
    private readonly db: Database,
    private readonly catalog: CatalogService,
    private readonly ledger: LedgerService,
    private readonly config: Config,
  ) {
    this.storage = new StorageService(config);
    this.state = new ResponseState(db, config.appSecret);
  }
  private connection(): ConnectionOptions {
    const url = new URL(this.config.redisUrl);
    return {
      host: url.hostname,
      port: Number(url.port) || 6379,
      username: url.username || undefined,
      password: url.password ? decodeURIComponent(url.password) : undefined,
      db: Number(url.pathname.slice(1)) || 0,
      ...(url.protocol === "rediss:" ? { tls: {} } : {}),
    };
  }
  private getQueue() {
    if (!this.queue) {
      this.queue = new Queue("gateway-media", {
        connection: this.connection(),
      });
      this.queue.on("error", () => {});
    }
    return this.queue;
  }
  private async enqueue(id: string, delay = 0) {
    if (this.config.redisUrl) {
      await this.getQueue().add(
        "process",
        { id },
        {
          jobId: `${id}-${randomUUID()}`,
          delay,
          removeOnComplete: 100,
          removeOnFail: 100,
        },
      );
      return;
    }
    if (this.config.inlineMediaWorker) {
      const timer = setTimeout(() => {
        this.inlineTimers.delete(timer);
        void this.process(id).catch(() => {});
      }, delay);
      timer.unref();
      this.inlineTimers.add(timer);
    }
  }
  async create(
    principal: Principal,
    input: unknown,
    idempotencyKey?: string,
    requestId = ownId("req"),
    protocol = "media",
  ) {
    const body = validate(jobInput, input),
      route = await this.catalog.resolve(body.model, principal);
    if (route.kind === "text")
      throw new GatewayError(
        400,
        "invalid_request_error",
        "Choose an image or video model.",
        "model",
      );
    if (!this.config.kieKey)
      throw new GatewayError(
        503,
        "api_error",
        "The selected media connection is not configured.",
      );
    if (this.config.production && !this.config.redisUrl)
      throw new GatewayError(
        503,
        "api_error",
        "The media queue is not configured.",
      );
    const media = route.capabilities.media ?? {},
      parameters: any = { ...media.defaults, prompt: body.prompt };
    for (const [key, value] of Object.entries(body.options)) {
      if (
        ["__proto__", "constructor", "prototype"].includes(key) ||
        !media.allowedParameters?.[key]?.includes(value)
      )
        throw new GatewayError(
          400,
          "invalid_request_error",
          "Unsupported media option or value.",
          key,
        );
      parameters[key] = value;
    }
    let units = 1;
    if (route.kind === "video") {
      const durations = media.durations ?? [5, 10],
        seconds = body.seconds ?? durations[0]!;
      if (!durations.includes(seconds))
        throw new GatewayError(
          400,
          "invalid_request_error",
          "Unsupported video duration.",
          "seconds",
        );
      units = seconds;
      parameters[media.durationField ?? "duration"] =
        media.durationAsString === false ? seconds : String(seconds);
    } else if (body.seconds !== undefined)
      throw new GatewayError(
        400,
        "invalid_request_error",
        "seconds applies to video only.",
        "seconds",
      );
    if (body.referenceAssetId) {
      const asset = await this.asset(principal, body.referenceAssetId);
      parameters[media.referenceField ?? "image_urls"] = [this.assetUrl(asset)];
    }
    const cost = usd(route.pricing.unit!) * BigInt(units);
    const reservation = await this.ledger.reserve(principal, {
      requestId,
      model: route.id,
      protocol,
      maximumCostNanos: withMarkup(cost, route.markupBps!),
      idempotencyKey,
      bodyHash: createHash("sha256").update(JSON.stringify(body)).digest("hex"),
      priceSnapshot: {
        markupBps: route.markupBps,
        pricing: route.pricing,
        version: route.version,
        units,
      },
    });
    if (reservation.isExisting) {
      const previous = (
        await this.db.query("SELECT id FROM media_jobs WHERE request_id=$1", [
          reservation.requestId,
        ])
      ).rows[0];
      if (!previous)
        throw new GatewayError(
          409,
          "conflict",
          "This media request is already being accepted.",
        );
      return this.get(principal, previous.id);
    }
    const id = ownId("job");
    try {
      await this.db.query(
        `INSERT INTO media_jobs(id,request_id,customer_id,model_id,payload_encrypted) VALUES($1,$2,$3,$4,$5)`,
        [
          id,
          requestId,
          principal.customerId,
          route.id,
          this.state.seal(principal.customerId, route.id, "media-job", {
            upstreamId: route.upstreamId,
            input: parameters,
            cost: cost.toString(),
            billingMode: route.pricing.billingMode,
            prompt: body.prompt,
            kind: route.kind,
          }),
        ],
      );
    } catch (error) {
      await this.ledger.release(requestId, "job_not_created");
      throw error;
    }
    await this.enqueue(id).catch(() => {});
    return this.get(principal, id);
  }
  private async row(id: string) {
    return (await this.db.query("SELECT * FROM media_jobs WHERE id=$1", [id]))
      .rows[0];
  }
  private async asset(principal: Principal, id: string) {
    const row = (
      await this.db.query(
        "SELECT * FROM media_assets WHERE id=$1 AND customer_id=$2 AND expires_at>now()",
        [id, principal.customerId],
      )
    ).rows[0];
    if (!row)
      throw new GatewayError(
        404,
        "not_found_error",
        "File not found or expired.",
      );
    return row;
  }
  private signature(id: string, customerId: string, expires: string) {
    return createHmac("sha256", this.config.appSecret)
      .update(`asset:${id}:${customerId}:${expires}`)
      .digest("base64url");
  }
  assetUrl(asset: any) {
    const expires = String(Math.floor(Date.now() / 1000) + 3600);
    return `${this.config.publicUrl}/media/assets/${asset.id}?expires=${expires}&token=${this.signature(asset.id, asset.customer_id, expires)}`;
  }
  async publicAsset(id: string, expires: string, token: string) {
    if (
      !/^\d{10}$/.test(expires) ||
      Number(expires) < Date.now() / 1000 ||
      Number(expires) > Date.now() / 1000 + 3601
    )
      throw new GatewayError(
        403,
        "permission_error",
        "File link is invalid or expired.",
      );
    const asset = (
      await this.db.query(
        "SELECT * FROM media_assets WHERE id=$1 AND expires_at>now()",
        [id],
      )
    ).rows[0];
    if (!asset)
      throw new GatewayError(
        404,
        "not_found_error",
        "File not found or expired.",
      );
    const expected = Buffer.from(
        this.signature(id, asset.customer_id, expires),
      ),
      supplied = Buffer.from(token ?? "");
    if (
      expected.length !== supplied.length ||
      !timingSafeEqual(expected, supplied)
    )
      throw new GatewayError(
        403,
        "permission_error",
        "File link is invalid or expired.",
      );
    return { asset, body: await this.storage.get(asset.object_key) };
  }
  async get(principal: Principal, id: string) {
    const row = await this.row(id);
    if (!row || row.customer_id !== principal.customerId)
      throw new GatewayError(404, "not_found_error", "Media task not found.");
    const payload = this.state.open(
      row.customer_id,
      row.model_id,
      "media-job",
      row.payload_encrypted,
    );
    let result: any;
    if (row.asset_id) {
      try {
        const asset = await this.asset(principal, row.asset_id);
        result = {
          url: this.assetUrl(asset),
          content_type: asset.content_type,
        };
      } catch {
        /* An expired asset is not silently re-generated. */
      }
    }
    return {
      id: row.id,
      object: "media.job",
      model: row.model_id,
      kind: payload.kind,
      prompt: payload.prompt,
      status: row.status,
      created_at: Math.floor(new Date(row.created_at).getTime() / 1000),
      ...(result ? { result } : {}),
      ...(row.status === "failed" || row.status === "unknown"
        ? {
            error: {
              code: row.error_code ?? "generation_failed",
              message:
                row.status === "unknown"
                  ? "Task status is awaiting verification."
                  : "Generation did not complete.",
            },
          }
        : {}),
    };
  }
  async list(principal: Principal) {
    const rows = (
      await this.db.query(
        "SELECT id FROM media_jobs WHERE customer_id=$1 ORDER BY created_at DESC LIMIT 100",
        [principal.customerId],
      )
    ).rows;
    return Promise.all(rows.map((row) => this.get(principal, row.id)));
  }
  async content(principal: Principal, id: string) {
    const row = await this.row(id);
    if (!row || row.customer_id !== principal.customerId || !row.asset_id)
      throw new GatewayError(
        404,
        "not_found_error",
        "Result is not available.",
      );
    const asset = await this.asset(principal, row.asset_id);
    return { asset, body: await this.storage.get(asset.object_key) };
  }
  async upload(principal: Principal, body: Buffer, contentType: string) {
    const valid =
      contentType === "image/png"
        ? body
            .subarray(0, 8)
            .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
        : contentType === "image/jpeg"
          ? body[0] === 255 && body[1] === 216 && body[2] === 255
          : contentType === "image/webp"
            ? body.subarray(0, 4).toString() === "RIFF" &&
              body.subarray(8, 12).toString() === "WEBP"
            : false;
    if (!valid || body.length > 20 * 1024 * 1024)
      throw new GatewayError(
        400,
        "invalid_request_error",
        "Upload a PNG, JPEG or WebP image up to 20 MB.",
      );
    const id = ownId("upload");
    await this.storage.put(id, body, contentType);
    const row = (
      await this.db.query(
        `INSERT INTO media_assets(id,customer_id,object_key,content_type,size_bytes,filename,expires_at)
      VALUES($1,$2,$1,$3,$4,$5,now()+interval '7 days') RETURNING *`,
        [
          id,
          principal.customerId,
          contentType,
          body.length,
          `${id}.${contentType.split("/")[1]}`,
        ],
      )
    ).rows[0];
    return { id, url: this.assetUrl(row) };
  }
  async process(id: string) {
    const locked = await this.db.transaction(async (client) => {
      const row = (
        await client.query("SELECT * FROM media_jobs WHERE id=$1 FOR UPDATE", [
          id,
        ])
      ).rows[0];
      if (!row || ["succeeded", "failed", "unknown"].includes(row.status))
        return;
      if (row.lease_until && new Date(row.lease_until).getTime() > Date.now())
        return;
      if (row.status === "running" && !row.provider_task_id) {
        await client.query(
          "UPDATE media_jobs SET status='unknown',error_code='creation_ambiguous',lease_until=NULL WHERE id=$1",
          [id],
        );
        await this.ledger.markPending(
          row.request_id,
          "media_creation_ambiguous",
        );
        return;
      }
      await client.query(
        "UPDATE media_jobs SET status='running',lease_until=now()+interval '90 seconds',polling_started_at=coalesce(polling_started_at,now()),updated_at=now() WHERE id=$1",
        [id],
      );
      return row;
    });
    if (!locked) return;
    const payload = this.state.open(
      locked.customer_id,
      locked.model_id,
      "media-job",
      locked.payload_encrypted,
    );
    if (locked.asset_id) {
      try {
        await this.complete(locked, payload);
      } catch {
        await this.retry(id);
      }
      return;
    }
    let taskId = locked.provider_task_id;
    if (!taskId) {
      try {
        const response = await fetch(
          `${this.config.kieBaseUrl}/api/v1/jobs/createTask`,
          {
            method: "POST",
            headers: {
              authorization: `Bearer ${this.config.kieKey}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({
              model: payload.upstreamId,
              input: payload.input,
            }),
            redirect: "error",
            signal: AbortSignal.timeout(30000),
          },
        );
        const data = (await response.json()) as any;
        if (
          !response.ok ||
          data.code !== 200 ||
          typeof data.data?.taskId !== "string"
        ) {
          if (
            response.status < 500 &&
            [400, 401, 402, 403, 422, 429].includes(
              data.code ?? response.status,
            )
          ) {
            await this.fail(locked, "generation_rejected");
            return;
          }
          throw new Error("Ambiguous media creation");
        }
        taskId = data.data.taskId;
        await this.db.query(
          "UPDATE media_jobs SET provider_task_id=$2,updated_at=now() WHERE id=$1",
          [id, taskId],
        );
      } catch {
        await this.db.query(
          "UPDATE media_jobs SET status='unknown',error_code='creation_ambiguous',lease_until=NULL,updated_at=now() WHERE id=$1",
          [id],
        );
        await this.ledger.markPending(
          locked.request_id,
          "media_creation_ambiguous",
        );
        return;
      }
    }
    try {
      const response = await fetch(
        `${this.config.kieBaseUrl}/api/v1/jobs/recordInfo?taskId=${encodeURIComponent(taskId)}`,
        {
          headers: { authorization: `Bearer ${this.config.kieKey}` },
          redirect: "error",
          signal: AbortSignal.timeout(30000),
        },
      );
      const result = (await response.json()) as any;
      if (!response.ok || result.code !== 200)
        throw new Error("Status unavailable");
      const data = result.data;
      if (data.state === "fail") {
        await this.fail(locked, "generation_failed");
        return;
      }
      if (data.state !== "success") {
        await this.retry(id);
        return;
      }
      const parsed =
        typeof data.resultJson === "string"
          ? JSON.parse(data.resultJson)
          : data.resultJson;
      const url = parsed?.resultUrls?.[0];
      if (typeof url !== "string") throw new Error("Missing result");
      const downloaded = await downloadMedia(url, {
        allowedHosts: this.config.mediaDownloadHosts ?? [
          "file.aiquickdraw.com",
          "tempfile.aiquickdraw.com",
        ],
        production: this.config.production,
        allowPrivateOrigin: this.config.kieBaseUrl,
      });
      await this.db.query(
        "UPDATE media_jobs SET lease_until=now()+interval '5 minutes' WHERE id=$1",
        [id],
      );
      const assetId = ownId("asset");
      await this.storage.put(assetId, downloaded.body, downloaded.contentType);
      await this.db.transaction(async (client) => {
        await client.query(
          `INSERT INTO media_assets(id,customer_id,object_key,content_type,size_bytes,filename,expires_at) VALUES($1,$2,$1,$3,$4,$5,now()+interval '7 days')`,
          [
            assetId,
            locked.customer_id,
            downloaded.contentType,
            downloaded.body.length,
            `${assetId}.${downloaded.contentType.split("/")[1]}`,
          ],
        );
        await client.query(
          "UPDATE media_jobs SET asset_id=$2,updated_at=now() WHERE id=$1",
          [id, assetId],
        );
      });
      await this.complete(locked, payload);
    } catch {
      await this.retry(id);
    }
  }
  private async complete(row: any, payload: any) {
    if (payload.billingMode === "verified_rates")
      await this.ledger.settle(row.request_id, {
        wholesaleNanos: BigInt(payload.cost),
      });
    else
      await this.ledger.markPending(
        row.request_id,
        "media_receipt_verification_required",
      );
    await this.db.query(
      "UPDATE media_jobs SET status='succeeded',lease_until=NULL,error_code=NULL,updated_at=now() WHERE id=$1",
      [row.id],
    );
  }
  private async fail(row: any, code: string) {
    await this.ledger.release(row.request_id, code);
    await this.db.query(
      "UPDATE media_jobs SET status='failed',error_code=$2,lease_until=NULL,updated_at=now() WHERE id=$1",
      [row.id, code],
    );
  }
  private async retry(id: string) {
    await this.db.query(
      "UPDATE media_jobs SET lease_until=NULL,updated_at=now(),error_code='status_retry' WHERE id=$1",
      [id],
    );
    await this.enqueue(id, 5000).catch(() => {});
  }
  async startWorker() {
    if (this.config.redisUrl) {
      this.worker = new Worker(
        "gateway-media",
        (job) => this.process(job.data.id),
        { connection: this.connection(), concurrency: 4 },
      );
      this.worker.on("error", () => {});
    }
    const recover = async () => {
      await this.ledger.recoverAbandoned();
      const pending = (
        await this.db.query(
          "SELECT id FROM media_jobs WHERE status IN ('queued','running') AND (lease_until IS NULL OR lease_until<now()) ORDER BY updated_at LIMIT 50",
        )
      ).rows;
      for (const row of pending) await this.process(row.id).catch(() => {});
      const expired = (
        await this.db.query(
          "SELECT id,object_key FROM media_assets WHERE expires_at<now() LIMIT 100",
        )
      ).rows;
      for (const row of expired) {
        await this.storage.remove(row.object_key);
        await this.db.query(
          "UPDATE media_jobs SET asset_id=NULL WHERE asset_id=$1",
          [row.id],
        );
        await this.db.query("DELETE FROM media_assets WHERE id=$1", [row.id]);
      }
      await this.db.query(
        "DELETE FROM stored_responses WHERE expires_at<now()",
      );
      await this.db.query("DELETE FROM sessions WHERE expires_at<now()");
    };
    await recover();
    this.timer = setInterval(() => {
      void recover().catch(() => {});
    }, 10000);
    this.timer.unref();
  }
  async close() {
    if (this.timer) clearInterval(this.timer);
    for (const timer of this.inlineTimers) clearTimeout(timer);
    await this.worker?.close();
    await this.queue?.close();
    this.storage.close();
  }
}
