import type { FastifyRequest } from "fastify";
import { AuthService } from "./core/auth.service";
import { CatalogService } from "./core/catalog.service";
import { LedgerService } from "./core/ledger.service";
import { Database } from "./core/database";
import { GatewayError } from "./core/errors";
import type { Config } from "./core/config";
import type { Principal } from "./core/contracts";
import { InferenceService } from "./inference/inference.service";
import { MediaService } from "./media/media.service";
import { SmtpMailer, type MailSender } from "./core/mail.service";
import { OnboardingService } from "./core/onboarding.service";
import { AuthMailQueue } from "./core/auth-mail-queue";

export const CONTEXT = Symbol("gateway-context");
export class AppContext {
  readonly auth: AuthService;
  readonly catalog: CatalogService;
  readonly ledger: LedgerService;
  readonly inference: InferenceService;
  readonly media: MediaService;
  readonly onboarding: OnboardingService;
  readonly mailQueue: AuthMailQueue;
  constructor(
    readonly config: Config,
    readonly db: Database,
    private readonly ownsDb = true,
    mailer?: MailSender,
  ) {
    this.auth = new AuthService(db, config.appSecret, config.publicUrl);
    this.mailQueue = new AuthMailQueue(
      db,
      this.auth,
      mailer ?? new SmtpMailer(config),
    );
    this.onboarding = new OnboardingService(
      db,
      this.auth,
      this.mailQueue,
      config.publicUrl,
    );
    this.catalog = new CatalogService(db);
    this.ledger = new LedgerService(db);
    this.inference = new InferenceService(
      db,
      this.catalog,
      this.ledger,
      config,
    );
    this.media = new MediaService(db, this.catalog, this.ledger, config);
  }
  checkOrigin(request: FastifyRequest) {
    const origin = request.headers.origin;
    if (origin && origin !== new URL(this.config.publicUrl).origin)
      throw new GatewayError(
        403,
        "permission_error",
        "Request origin is not allowed.",
      );
  }
  sessionToken(request: FastifyRequest) {
    const cookie = request.headers.cookie
      ?.split(";")
      .map((v) => v.trim())
      .find((v) => v.startsWith("gateway_session="));
    return cookie?.slice("gateway_session=".length) ?? "";
  }
  async webSession(request: FastifyRequest) {
    this.checkOrigin(request);
    const safe = ["GET", "HEAD", "OPTIONS"].includes(request.method);
    return this.auth.authenticateSession(
      this.sessionToken(request),
      safe ? undefined : String(request.headers["x-csrf-token"] ?? ""),
    );
  }
  async webPrincipal(request: FastifyRequest): Promise<Principal> {
    return (await this.webSession(request)).principal;
  }
  async apiPrincipal(request: FastifyRequest) {
    const bearer =
      request.headers.authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
    const apiKey = request.headers["x-api-key"];
    if (Array.isArray(apiKey) || (bearer && apiKey && bearer !== apiKey))
      throw new GatewayError(
        401,
        "authentication_error",
        "Ambiguous credentials.",
      );
    return this.auth.authenticateApiKey(bearer ?? apiKey ?? "");
  }
  onModuleInit() {
    this.mailQueue.start();
  }
  async onModuleDestroy() {
    await this.mailQueue.close();
    await this.media.close();
    if (this.ownsDb) await this.db.close();
  }
}
