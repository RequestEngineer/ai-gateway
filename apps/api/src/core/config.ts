import { z } from "zod";

export interface Config {
  databaseUrl: string;
  databaseSchema?: string;
  appSecret: string;
  publicUrl: string;
  port: number;
  atmoBaseUrl: string;
  atmoKey: string;
  kieBaseUrl: string;
  kieKey: string;
  redisUrl: string;
  storageEndpoint: string;
  storageBucket: string;
  storageAccessKey: string;
  storageSecretKey: string;
  production: boolean;
  mediaDirectory?: string;
  mediaDownloadHosts?: string[];
  inlineMediaWorker?: boolean;
  trustProxy?: boolean;
  mail?: {
    mode: "disabled" | "smtp" | "preview";
    host: string;
    port: number;
    secure: boolean;
    user: string;
    password: string;
    from: string;
  };
}
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const data = z
    .object({
      DATABASE_URL: z.string().min(1),
      APP_SECRET: z.string().min(32),
      PUBLIC_URL: z.url().default("http://localhost:8080"),
      PORT: z.coerce.number().int().min(0).max(65535).default(3000),
      DATABASE_SCHEMA: z.string().default("public"),
    })
    .parse(env);
  const production = env.NODE_ENV === "production";
  const mode = z
    .enum(["disabled", "smtp", "preview"])
    .parse(env.MAIL_MODE ?? "disabled");
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(
    new URL(data.PUBLIC_URL).hostname,
  );
  if (mode === "preview" && !local)
    throw new Error(
      "Mail preview is restricted to a loopback PUBLIC_URL; configure SMTP for a public domain",
    );
  if (
    mode === "smtp" &&
    !local &&
    new URL(data.PUBLIC_URL).protocol !== "https:"
  )
    throw new Error("Public email authentication requires HTTPS");
  const mail = {
    mode,
    host: env.SMTP_HOST ?? "",
    port: z.coerce
      .number()
      .int()
      .min(1)
      .max(65535)
      .parse(env.SMTP_PORT ?? (mode === "preview" ? 1025 : 587)),
    secure: env.SMTP_SECURE === "true",
    user: env.SMTP_USER ?? "",
    password: env.SMTP_PASSWORD ?? "",
    from: env.MAIL_FROM ?? "no-reply@gateway.local",
  };
  if (
    mode !== "disabled" &&
    (!mail.host ||
      !z.email().safeParse(mail.from).success ||
      (mail.user && !mail.password))
  )
    throw new Error("Valid SMTP host, sender and credentials are required");
  const atmoBaseUrl = env.ATMO_BASE_URL ?? "https://atmorouter.dev",
    kieBaseUrl = env.KIE_BASE_URL ?? "https://api.kie.ai";
  if (
    production &&
    [atmoBaseUrl, kieBaseUrl].some((url) => new URL(url).protocol !== "https:")
  )
    throw new Error("Provider URLs must use HTTPS in production");
  return {
    databaseUrl: data.DATABASE_URL,
    databaseSchema: data.DATABASE_SCHEMA,
    appSecret: data.APP_SECRET,
    publicUrl: data.PUBLIC_URL.replace(/\/$/, ""),
    port: data.PORT,
    atmoBaseUrl: atmoBaseUrl.replace(/\/$/, ""),
    atmoKey: env.ATMOROUTER_API_KEY ?? "",
    kieBaseUrl: kieBaseUrl.replace(/\/$/, ""),
    kieKey: env.KIE_API_KEY ?? "",
    redisUrl: env.REDIS_URL ?? "",
    storageEndpoint: env.S3_ENDPOINT ?? "",
    storageBucket: env.S3_BUCKET ?? "gateway-media",
    storageAccessKey: env.S3_ACCESS_KEY ?? "",
    storageSecretKey: env.S3_SECRET_KEY ?? "",
    production,
    mediaDirectory: env.MEDIA_DIRECTORY ?? ".local/media",
    mediaDownloadHosts: (
      env.MEDIA_DOWNLOAD_HOSTS ??
      "file.aiquickdraw.com,tempfile.aiquickdraw.com"
    )
      .split(",")
      .map((v) => v.trim())
      .filter(Boolean),
    inlineMediaWorker: env.INLINE_MEDIA_WORKER === "true",
    trustProxy: env.TRUST_PROXY === "true",
    mail,
  };
}
