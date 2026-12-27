import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";
import { Database } from "../core/database";
import type { Principal } from "../core/contracts";
import { GatewayError } from "../core/errors";

export class ResponseState {
  private readonly key: Buffer;
  constructor(
    private readonly db: Database,
    secret: string,
  ) {
    this.key = createHash("sha256").update(`gateway-state:${secret}`).digest();
  }
  seal(customerId: string, model: string, kind: string, data: unknown) {
    const iv = randomBytes(12),
      cipher = createCipheriv("aes-256-gcm", this.key, iv);
    cipher.setAAD(Buffer.from(`${customerId}\0${model}\0${kind}`));
    const encrypted = Buffer.concat([
      cipher.update(
        JSON.stringify({
          expires: kind === "media-job" ? null : Date.now() + 7 * 86400_000,
          data,
        }),
        "utf8",
      ),
      cipher.final(),
    ]);
    return `gw1.${Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64url")}`;
  }
  open<T = any>(
    customerId: string,
    model: string,
    kind: string,
    value: string,
  ): T {
    try {
      if (
        typeof value !== "string" ||
        !/^gw1\.[\w-]+$/.test(value) ||
        value.length > 16 * 1024 * 1024
      )
        throw new Error("Invalid state");
      const buffer = Buffer.from(value.slice(4), "base64url");
      const decipher = createDecipheriv(
        "aes-256-gcm",
        this.key,
        buffer.subarray(0, 12),
      );
      decipher.setAAD(Buffer.from(`${customerId}\0${model}\0${kind}`));
      decipher.setAuthTag(buffer.subarray(12, 28));
      const parsed = JSON.parse(
        Buffer.concat([
          decipher.update(buffer.subarray(28)),
          decipher.final(),
        ]).toString("utf8"),
      );
      // Internal durable jobs outlive both conversation tokens and their downloadable assets.
      // Also reads legacy job envelopes which contained a seven-day expiry.
      if (
        kind !== "media-job" &&
        (typeof parsed.expires !== "number" || parsed.expires < Date.now())
      )
        throw new Error("Expired");
      return parsed.data;
    } catch {
      throw new GatewayError(
        400,
        "invalid_request_error",
        "Conversation state is invalid, expired or belongs to another account or model.",
        "input",
      );
    }
  }
  async save(
    principal: Principal,
    model: string,
    response: any,
    messages: any[],
  ) {
    const token = this.seal(principal.customerId, model, "response", {
      response,
      messages,
    });
    await this.db.query(
      "INSERT INTO stored_responses(id,customer_id,model_id,payload_encrypted,expires_at) VALUES($1,$2,$3,$4,now()+interval '7 days')",
      [response.id, principal.customerId, model, token],
    );
  }
  async load(principal: Principal, id: string, model?: string) {
    const row = (
      await this.db.query(
        "SELECT * FROM stored_responses WHERE id=$1 AND customer_id=$2 AND expires_at>now()",
        [id, principal.customerId],
      )
    ).rows[0];
    if (!row)
      throw new GatewayError(
        404,
        "not_found_error",
        "Stored response was not found or has expired.",
      );
    if (model !== undefined && row.model_id !== model)
      throw new GatewayError(
        400,
        "invalid_request_error",
        "Conversation model cannot change when continuing a stored response.",
        "model",
      );
    return this.open<{ response: any; messages: any[] }>(
      principal.customerId,
      row.model_id,
      "response",
      row.payload_encrypted,
    );
  }
  async remove(principal: Principal, id: string) {
    const result = await this.db.query(
      "DELETE FROM stored_responses WHERE id=$1 AND customer_id=$2 RETURNING id",
      [id, principal.customerId],
    );
    if (!result.rows.length)
      throw new GatewayError(
        404,
        "not_found_error",
        "Stored response was not found.",
      );
    return { id, object: "response.deleted", deleted: true };
  }
}
