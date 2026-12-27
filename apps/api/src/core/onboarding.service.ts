import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { AuthService, validate } from "./auth.service";
import { Database, type SqlClient } from "./database";
import type { Principal } from "./contracts";
import type { AuthMail } from "./mail.service";
import { AuthMailQueue } from "./auth-mail-queue";
import { GatewayError } from "./errors";

export const deliveryAccepted = {
  message:
    "Если для этого адреса доступно действие, мы отправим письмо. Проверьте входящие и папку «Спам».",
};
const emailSchema = z.string().trim().toLowerCase().max(254).pipe(z.email());
const passwordSchema = z.string().min(12).max(256);
const badLink = () =>
  new GatewayError(
    400,
    "invalid_request_error",
    "Ссылка недействительна, истекла или пароль неверен. Запросите новое письмо.",
  );

export class OnboardingService {
  constructor(
    private readonly db: Database,
    private readonly auth: AuthService,
    private readonly mail: AuthMailQueue,
    private readonly publicUrl: string,
  ) {}
  get enabled() {
    return this.mail.enabled;
  }
  private requireMail() {
    if (!this.enabled)
      throw new GatewayError(
        503,
        "api_error",
        "Отправка писем пока не настроена. Обратитесь к владельцу сервиса.",
      );
  }
  private async budget(
    client: SqlClient,
    scope: string,
    limit: number,
    seconds: number,
  ) {
    const result = (
      await client.query(
        `INSERT INTO auth_attempts(scope,attempts,window_started_at) VALUES($1,1,now()) ON CONFLICT(scope) DO UPDATE SET attempts=CASE WHEN auth_attempts.window_started_at<now()-($2::integer*interval '1 second') THEN 1 ELSE auth_attempts.attempts+1 END,window_started_at=CASE WHEN auth_attempts.window_started_at<now()-($2::integer*interval '1 second') THEN now() ELSE auth_attempts.window_started_at END RETURNING attempts`,
        [this.auth.hash(scope), seconds],
      )
    ).rows[0];
    return result.attempts <= limit;
  }
  private async ipLimit(ip: string, completion = false) {
    const ok = await this.budget(
      this.db,
      `onboarding:${completion ? "complete" : "mail"}:${ip}`,
      completion ? 20 : 10,
      900,
    );
    if (!ok)
      throw new GatewayError(
        429,
        "rate_limit_error",
        "Слишком много запросов. Попробуйте позже.",
      );
  }
  private async issue(
    client: SqlClient,
    user: any,
    kind: AuthMail["kind"],
  ): Promise<AuthMail | undefined> {
    if (
      !(await this.budget(client, `mail-cooldown:${kind}:${user.email}`, 1, 60))
    )
      return;
    if (
      !(await this.budget(client, `mail-hour:${kind}:${user.email}`, 5, 3600))
    )
      return;
    const raw = randomBytes(32).toString("base64url");
    await client.query(
      "DELETE FROM auth_tokens WHERE user_id=$1 AND purpose=$2",
      [user.id, kind],
    );
    await client.query(
      "INSERT INTO auth_tokens(token_hash,user_id,purpose,expires_at) VALUES($1,$2,$3,now()+($4::integer*interval '1 minute'))",
      [this.auth.hash(raw), user.id, kind, kind === "verify" ? 1440 : 30],
    );
    const message: AuthMail = {
      to: user.email,
      kind,
      url: `${this.publicUrl}/${kind === "verify" ? "verify-email" : "reset-password"}#token=${raw}`,
    };
    await this.mail.enqueue(client, user, this.auth.hash(raw), message);
    return message;
  }
  async register(input: unknown, ip: string) {
    this.requireMail();
    const data = validate(
      z.object({ email: emailSchema, password: passwordSchema }),
      input,
    );
    await this.ipLimit(ip);
    const hash = await this.auth.passwordHash(data.password);
    await this.db.transaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
        this.auth.hash("signup:" + data.email),
      ]);
      const existing = (
        await client.query(
          "SELECT u.*,c.status FROM users u JOIN customers c ON c.id=u.customer_id WHERE u.email=$1 FOR UPDATE OF u",
          [data.email],
        )
      ).rows[0];
      if (existing) {
        if (!existing.email_verified_at && existing.status === "active")
          await this.issue(client, existing, "verify");
        return;
      }
      const customerId = randomUUID(),
        id = randomUUID();
      await client.query("INSERT INTO customers(id,name) VALUES($1,$2)", [
        customerId,
        data.email.split("@")[0],
      ]);
      await client.query(
        "INSERT INTO users(id,email,password_hash,role,customer_id,signup_source) VALUES($1,$2,$3,'customer',$4,'public')",
        [id, data.email, hash, customerId],
      );
      return this.issue(
        client,
        { id, email: data.email, customer_id: customerId },
        "verify",
      );
    });
    this.mail.kick();
    return deliveryAccepted;
  }
  async requestEmail(input: unknown, ip: string, kind: AuthMail["kind"]) {
    this.requireMail();
    const { email } = validate(z.object({ email: emailSchema }), input);
    await this.ipLimit(ip);
    await this.db.transaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
        this.auth.hash("signup:" + email),
      ]);
      const user = (
        await client.query(
          "SELECT u.* FROM users u JOIN customers c ON c.id=u.customer_id WHERE u.email=$1 AND c.status='active' FOR UPDATE OF u",
          [email],
        )
      ).rows[0];
      if (!user || (kind === "verify" && user.email_verified_at)) return;
      return this.issue(client, user, kind);
    });
    this.mail.kick();
    return deliveryAccepted;
  }
  private async consume(input: unknown, ip: string, kind: AuthMail["kind"]) {
    const data = validate(
      z.object({
        token: z.string().regex(/^[\w-]{43}$/),
        password: passwordSchema,
      }),
      input,
    );
    await this.ipLimit(ip, true);
    const newHash =
      kind === "reset"
        ? await this.auth.passwordHash(data.password)
        : undefined;
    const email = await this.db.transaction(async (client) => {
      const hash = this.auth.hash(data.token);
      const initial = (
        await client.query(
          "SELECT user_id FROM auth_tokens WHERE token_hash=$1 AND purpose=$2",
          [hash, kind],
        )
      ).rows[0];
      if (!initial) throw badLink();
      const user = (
        await client.query(
          "SELECT u.*,c.status FROM users u JOIN customers c ON c.id=u.customer_id WHERE u.id=$1 FOR UPDATE OF u",
          [initial.user_id],
        )
      ).rows[0];
      const token = (
        await client.query(
          "SELECT token_hash FROM auth_tokens WHERE token_hash=$1 AND purpose=$2 AND expires_at>now() FOR UPDATE",
          [hash, kind],
        )
      ).rows[0];
      if (!token || !user || user.status !== "active") throw badLink();
      if (kind === "verify") {
        if (
          user.email_verified_at ||
          !(await this.auth.passwordMatches(data.password, user.password_hash))
        )
          throw badLink();
        await client.query(
          "UPDATE users SET email_verified_at=now() WHERE id=$1",
          [user.id],
        );
        await client.query(
          "DELETE FROM auth_tokens WHERE user_id=$1 AND purpose='verify'",
          [user.id],
        );
      } else {
        await client.query(
          "UPDATE users SET password_hash=$2,email_verified_at=coalesce(email_verified_at,now()) WHERE id=$1",
          [user.id, newHash],
        );
        await this.invalidate(client, user.id);
      }
      return user.email as string;
    });
    return { ok: true, email };
  }
  verify(input: unknown, ip: string) {
    return this.consume(input, ip, "verify");
  }
  reset(input: unknown, ip: string) {
    return this.consume(input, ip, "reset");
  }
  private async invalidate(client: SqlClient, userId: string) {
    await client.query("DELETE FROM sessions WHERE user_id=$1", [userId]);
    await client.query("DELETE FROM auth_tokens WHERE user_id=$1", [userId]);
    await client.query("DELETE FROM invitations WHERE user_id=$1", [userId]);
  }
  async changePassword(principal: Principal, input: unknown) {
    const data = validate(
      z.object({
        currentPassword: z.string().max(256),
        password: passwordSchema,
      }),
      input,
    );
    const hash = await this.auth.passwordHash(data.password);
    await this.db.transaction(async (client) => {
      const user = (
        await client.query("SELECT * FROM users WHERE id=$1 FOR UPDATE", [
          principal.userId,
        ])
      ).rows[0];
      if (
        !user ||
        !(await this.auth.passwordMatches(
          data.currentPassword,
          user.password_hash,
        ))
      )
        throw new GatewayError(
          400,
          "invalid_request_error",
          "Текущий пароль неверен.",
        );
      await client.query("UPDATE users SET password_hash=$2 WHERE id=$1", [
        user.id,
        hash,
      ]);
      await this.invalidate(client, user.id);
    });
    return { ok: true };
  }
  async logoutAll(principal: Principal) {
    await this.db.transaction(async (client) => {
      await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [
        principal.userId,
      ]);
      await client.query("DELETE FROM sessions WHERE user_id=$1", [
        principal.userId,
      ]);
    });
    return { ok: true };
  }
}
