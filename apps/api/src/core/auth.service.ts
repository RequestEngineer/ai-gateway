import {
  createHmac,
  randomBytes,
  randomUUID,
  scrypt as scryptCallback,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";
import { z } from "zod";
import { Database, type SqlClient } from "./database";
import type { Principal } from "./contracts";
import { GatewayError } from "./errors";
import { decimalUsd, usd } from "./money";

const scrypt = promisify(scryptCallback);
const passwordSchema = z.string().min(12).max(256);
const keyInput = z.object({
  name: z.string().trim().min(1).max(100),
  rpm: z.number().int().min(1).max(10000).default(60),
  concurrency: z.number().int().min(1).max(100).default(4),
  allowedModels: z.array(z.string().max(128)).max(200).optional(),
  budget: z.string().optional(),
});

export function requireOwner(principal: Principal) {
  if (principal.role !== "owner")
    throw new GatewayError(403, "permission_error", "Owner access required.");
}
export function validate<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success)
    throw new GatewayError(
      400,
      "invalid_request_error",
      result.error.issues
        .map((i) => `${i.path.join(".") || "input"}: ${i.message}`)
        .join("; ")
        .slice(0, 500),
    );
  return result.data;
}
export async function audit(
  client: SqlClient,
  principal: Principal,
  action: string,
  target: string,
  details: Record<string, unknown> = {},
) {
  await client.query(
    "INSERT INTO admin_audit(id,actor_id,action,target,details) VALUES($1,$2,$3,$4,$5)",
    [
      randomUUID(),
      principal.userId ?? null,
      action,
      target,
      JSON.stringify(details),
    ],
  );
}

export class AuthService {
  constructor(
    private readonly db: Database,
    private readonly secret: string,
    private readonly publicUrl: string,
  ) {
    if (secret.length < 32)
      throw new Error("APP_SECRET must contain at least 32 characters");
  }
  hash(value: string) {
    return createHmac("sha256", this.secret).update(value).digest("hex");
  }
  async passwordHash(password: string) {
    validate(passwordSchema, password);
    const salt = randomBytes(16).toString("hex");
    const derived = (await scrypt(password, salt, 64)) as Buffer;
    return `scrypt:${salt}:${derived.toString("hex")}`;
  }
  async passwordMatches(password: string, stored?: string) {
    const [
      ,
      salt = "constant-dummy-password-salt",
      expected = "00".repeat(64),
    ] = (stored ?? "").split(":");
    const actual = (await scrypt(password.slice(0, 256), salt, 64)) as Buffer;
    const buffer = Buffer.from(expected, "hex");
    return (
      buffer.length === actual.length &&
      timingSafeEqual(buffer, actual) &&
      Boolean(stored)
    );
  }
  async createOwner(email: string, password: string, name: string) {
    email = validate(z.email(), email.trim().toLowerCase());
    const passwordHash = await this.passwordHash(password);
    return this.db.transaction(async (client) => {
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtext('gateway-owner-bootstrap'))",
      );
      const existing = await client.query(
        "SELECT id FROM users WHERE role='owner'",
      );
      if (existing.rows.length)
        throw new GatewayError(409, "conflict", "Owner already exists.");
      const customerId = randomUUID(),
        id = randomUUID();
      await client.query(
        "INSERT INTO customers(id,name,rpm,concurrency) VALUES($1,$2,1000,32)",
        [customerId, name],
      );
      await client.query(
        "INSERT INTO users(id,email,password_hash,role,customer_id,email_verified_at) VALUES($1,$2,$3,'owner',$4,now())",
        [id, email, passwordHash, customerId],
      );
      return { id, email, customerId };
    });
  }
  async createCustomer(actor: Principal, input: unknown) {
    requireOwner(actor);
    const data = validate(
      z.object({
        name: z.string().trim().min(1).max(100),
        email: z.email().transform((s) => s.toLowerCase()),
      }),
      input,
    );
    const token = randomBytes(32).toString("base64url");
    return this.db.transaction(async (client) => {
      if (
        (
          await client.query("SELECT id FROM users WHERE email=$1", [
            data.email,
          ])
        ).rows.length
      )
        throw new GatewayError(
          409,
          "conflict",
          "An account with this email already exists.",
        );
      const customerId = randomUUID(),
        id = randomUUID();
      await client.query("INSERT INTO customers(id,name) VALUES($1,$2)", [
        customerId,
        data.name,
      ]);
      await client.query(
        "INSERT INTO users(id,email,role,customer_id) VALUES($1,$2,'customer',$3)",
        [id, data.email, customerId],
      );
      await client.query(
        "INSERT INTO invitations(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '24 hours')",
        [this.hash(token), id],
      );
      await audit(client, actor, "customer.create", customerId, {
        email: data.email,
      });
      return {
        id,
        customerId,
        activationToken: token,
        activationUrl: `${this.publicUrl}/activate?token=${encodeURIComponent(token)}`,
      };
    });
  }
  async newActivation(actor: Principal, customerId: string) {
    requireOwner(actor);
    const token = randomBytes(32).toString("base64url");
    await this.db.transaction(async (client) => {
      const row = (
        await client.query(
          "SELECT id FROM users WHERE customer_id=$1 AND role='customer'",
          [customerId],
        )
      ).rows[0];
      if (!row)
        throw new GatewayError(404, "not_found_error", "Account not found.");
      await client.query("DELETE FROM invitations WHERE user_id=$1", [row.id]);
      await client.query("DELETE FROM sessions WHERE user_id=$1", [row.id]);
      await client.query(
        "INSERT INTO invitations(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '24 hours')",
        [this.hash(token), row.id],
      );
      await audit(client, actor, "customer.reset", customerId);
    });
    return {
      activationUrl: `${this.publicUrl}/activate?token=${encodeURIComponent(token)}`,
    };
  }
  async activate(token: string, password: string) {
    const passwordHash = await this.passwordHash(password);
    await this.db.transaction(async (client) => {
      const invite = (
        await client.query(
          "SELECT * FROM invitations WHERE token_hash=$1 AND used_at IS NULL AND expires_at>now() FOR UPDATE",
          [this.hash(token)],
        )
      ).rows[0];
      if (!invite)
        throw new GatewayError(
          400,
          "invalid_request_error",
          "Activation link is invalid or expired.",
        );
      await client.query(
        "UPDATE users SET password_hash=$1,email_verified_at=coalesce(email_verified_at,now()) WHERE id=$2",
        [passwordHash, invite.user_id],
      );
      await client.query(
        "UPDATE invitations SET used_at=now() WHERE token_hash=$1",
        [this.hash(token)],
      );
      await client.query("DELETE FROM sessions WHERE user_id=$1", [
        invite.user_id,
      ]);
      await client.query("DELETE FROM auth_tokens WHERE user_id=$1", [
        invite.user_id,
      ]);
    });
  }
  async login(email: string, password: string, remoteScope = "local") {
    if (
      typeof email !== "string" ||
      typeof password !== "string" ||
      email.length > 254 ||
      password.length > 256
    )
      throw new GatewayError(
        401,
        "authentication_error",
        "Invalid email or password.",
      );
    email = email.trim().toLowerCase();
    const scope = this.hash(`login:${remoteScope}:${email}`);
    const attempts = await this.db.query(
      `INSERT INTO auth_attempts(scope,attempts,window_started_at) VALUES($1,1,now())
      ON CONFLICT(scope) DO UPDATE SET attempts=CASE WHEN auth_attempts.window_started_at<now()-interval '15 minutes' THEN 1 ELSE auth_attempts.attempts+1 END,
      window_started_at=CASE WHEN auth_attempts.window_started_at<now()-interval '15 minutes' THEN now() ELSE auth_attempts.window_started_at END RETURNING attempts`,
      [scope],
    );
    if (attempts.rows[0].attempts > 10)
      throw new GatewayError(
        429,
        "rate_limit_error",
        "Too many sign-in attempts. Try again later.",
      );
    return this.db.transaction(async (client) => {
      const user = (
        await client.query(
          "SELECT u.*,c.name AS customer_name,c.status FROM users u JOIN customers c ON c.id=u.customer_id WHERE u.email=$1 FOR UPDATE OF u",
          [email],
        )
      ).rows[0];
      const matches = await this.passwordMatches(password, user?.password_hash);
      if (!user || !matches || user.status !== "active")
        throw new GatewayError(
          401,
          "authentication_error",
          "Invalid email or password.",
        );
      if (!user.email_verified_at)
        throw new GatewayError(
          403,
          "email_not_verified",
          "Подтвердите email перед входом. Запросите новое письмо, если ссылка истекла.",
        );
      const token = randomBytes(32).toString("base64url"),
        csrfToken = randomBytes(24).toString("base64url");
      await client.query(
        "INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at) VALUES($1,$2,$3,now()+interval '24 hours')",
        [this.hash(token), user.id, csrfToken],
      );
      await client.query("DELETE FROM auth_attempts WHERE scope=$1", [scope]);
      return { token, csrfToken, user: this.userDto(user) };
    });
  }
  private userDto(user: any) {
    return {
      id: user.id,
      email: user.email,
      role: user.role,
      customerId: user.customer_id,
      name: user.customer_name,
    };
  }
  async authenticateSession(token: string, csrfToken?: string) {
    if (!token || token.length > 200)
      throw new GatewayError(
        401,
        "authentication_error",
        "Sign in to continue.",
      );
    const row = (
      await this.db.query(
        `SELECT s.csrf_token,u.*,c.name AS customer_name,c.status,c.rpm,c.concurrency FROM sessions s
      JOIN users u ON u.id=s.user_id JOIN customers c ON c.id=u.customer_id
      WHERE s.token_hash=$1 AND s.expires_at>now() AND s.touched_at>now()-interval '30 minutes'`,
        [this.hash(token)],
      )
    ).rows[0];
    if (!row || row.status !== "active" || !row.email_verified_at)
      throw new GatewayError(
        401,
        "authentication_error",
        "Session expired. Sign in again.",
      );
    if (csrfToken !== undefined) {
      const expected = Buffer.from(row.csrf_token),
        supplied = Buffer.from(csrfToken);
      if (
        expected.length !== supplied.length ||
        !timingSafeEqual(expected, supplied)
      )
        throw new GatewayError(
          403,
          "permission_error",
          "Invalid CSRF token. Reload the page.",
        );
    }
    await this.db.query(
      "UPDATE sessions SET touched_at=now() WHERE token_hash=$1",
      [this.hash(token)],
    );
    return {
      principal: {
        customerId: row.customer_id,
        userId: row.id,
        role: row.role,
        rpm: row.rpm,
        concurrency: row.concurrency,
      } as Principal,
      user: this.userDto(row),
      csrfToken: row.csrf_token as string,
    };
  }
  async logout(token: string) {
    await this.db.query("DELETE FROM sessions WHERE token_hash=$1", [
      this.hash(token),
    ]);
  }
  async createApiKey(principal: Principal, input: unknown) {
    const data = validate(keyInput, input);
    if (data.rpm > principal.rpm || data.concurrency > principal.concurrency)
      throw new GatewayError(
        400,
        "invalid_request_error",
        "Key limits cannot exceed account limits.",
      );
    const key = `sk-gw-${randomBytes(32).toString("base64url")}`,
      id = randomUUID();
    const budget =
      data.budget === undefined || data.budget === ""
        ? null
        : usd(data.budget).toString();
    await this.db.query(
      `INSERT INTO api_keys(id,customer_id,name,prefix,last4,secret_hash,allowed_models,rpm,concurrency,budget_nanos)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        id,
        principal.customerId,
        data.name,
        key.slice(0, 12),
        key.slice(-4),
        this.hash(key),
        data.allowedModels ? JSON.stringify(data.allowedModels) : null,
        data.rpm,
        data.concurrency,
        budget,
      ],
    );
    return { id, name: data.name, key, last4: key.slice(-4) };
  }
  async listApiKeys(principal: Principal) {
    return (
      await this.db.query(
        `SELECT id,name,prefix,last4,allowed_models AS "allowedModels",rpm,concurrency,budget_nanos::text AS "budgetRaw",
      revoked_at AS "revokedAt",created_at AS "createdAt" FROM api_keys WHERE customer_id=$1 ORDER BY created_at DESC`,
        [principal.customerId],
      )
    ).rows.map(({ budgetRaw, ...row }) => ({
      ...row,
      budget: budgetRaw === null ? null : decimalUsd(BigInt(budgetRaw)),
    }));
  }
  async revokeApiKey(principal: Principal, id: string) {
    if (!z.uuid().safeParse(id).success)
      throw new GatewayError(404, "not_found_error", "Key not found.");
    const result = await this.db.query(
      "UPDATE api_keys SET revoked_at=coalesce(revoked_at,now()) WHERE id=$1 AND customer_id=$2 RETURNING id",
      [id, principal.customerId],
    );
    if (!result.rows.length)
      throw new GatewayError(404, "not_found_error", "Key not found.");
  }
  async authenticateApiKey(raw: string): Promise<Principal> {
    if (!/^sk-gw-[A-Za-z0-9_-]{43}$/.test(raw))
      throw new GatewayError(401, "authentication_error", "Invalid API key.");
    const row = (
      await this.db.query(
        `SELECT k.id,k.customer_id,k.allowed_models,least(k.rpm,c.rpm) AS rpm,
      least(k.concurrency,c.concurrency) AS concurrency FROM api_keys k JOIN customers c ON c.id=k.customer_id
      WHERE k.secret_hash=$1 AND k.revoked_at IS NULL AND c.status='active' AND EXISTS(SELECT 1 FROM users u WHERE u.customer_id=c.id AND u.email_verified_at IS NOT NULL)`,
        [this.hash(raw)],
      )
    ).rows[0];
    if (!row)
      throw new GatewayError(401, "authentication_error", "Invalid API key.");
    return {
      customerId: row.customer_id,
      keyId: row.id,
      role: "customer",
      rpm: row.rpm,
      concurrency: row.concurrency,
      ...(row.allowed_models ? { allowedModels: row.allowed_models } : {}),
    };
  }
}
