import nodemailer from "nodemailer";
import type { Config } from "./config";
import { GatewayError } from "./errors";

export interface AuthMail {
  to: string;
  kind: "verify" | "reset";
  url: string;
}
export interface MailSender {
  readonly enabled: boolean;
  send(message: AuthMail): Promise<void>;
}
export class SmtpMailer implements MailSender {
  readonly enabled: boolean;
  private readonly transport;
  constructor(private readonly config: Config) {
    const mail = config.mail;
    this.enabled = Boolean(mail && mail.mode !== "disabled");
    this.transport = this.enabled
      ? nodemailer.createTransport({
          host: mail!.host,
          port: mail!.port,
          secure: mail!.secure,
          requireTLS: mail!.mode === "smtp" && !mail!.secure,
          auth: mail!.user
            ? { user: mail!.user, pass: mail!.password }
            : undefined,
          connectionTimeout: 10000,
          greetingTimeout: 10000,
          socketTimeout: 15000,
          disableFileAccess: true,
          disableUrlAccess: true,
          logger: false,
          debug: false,
        })
      : undefined;
  }
  async send(message: AuthMail) {
    if (!this.transport)
      throw new GatewayError(
        503,
        "api_error",
        "Email delivery is not configured.",
      );
    const verify = message.kind === "verify";
    try {
      const result = await this.transport.sendMail({
        from: { name: "Gateway", address: this.config.mail!.from },
        to: message.to,
        subject: verify
          ? "Подтвердите email в Gateway"
          : "Восстановление доступа к Gateway",
        text: verify
          ? `Подтвердите email по ссылке и введите пароль, который вы задали при регистрации. Ссылка действует 24 часа.\n\n${message.url}\n\nЕсли вы не создавали аккаунт, проигнорируйте письмо.`
          : `Задайте новый пароль по ссылке. Ссылка действует 30 минут и может быть использована один раз.\n\n${message.url}\n\nЕсли вы не запрашивали восстановление, проигнорируйте письмо.`,
      });
      if (!result.accepted?.length) throw new Error("Recipient rejected");
    } catch {
      throw new GatewayError(
        503,
        "api_error",
        "Не удалось отправить письмо. Повторите запрос немного позже.",
      );
    }
  }
}
