import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { Agent, fetch } from "undici";
import { GatewayError } from "../core/errors";

const blocked4 = new BlockList(),
  blocked6 = new BlockList();
for (const [ip, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 3],
] as const)
  blocked4.addSubnet(ip, bits, "ipv4");
for (const [ip, bits] of [
  ["::", 128],
  ["::1", 128],
  ["::ffff:0:0", 96],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
  ["2001:db8::", 32],
] as const)
  blocked6.addSubnet(ip, bits, "ipv6");
export function isPublicAddress(ip: string) {
  const family = isIP(ip);
  if (!family) return false;
  if (family === 6 && !/^[23]/i.test(ip)) return false;
  return family === 6
    ? !blocked6.check(ip, "ipv6")
    : !blocked4.check(ip, "ipv4");
}
export interface DownloadPolicy {
  allowedHosts: string[];
  production: boolean;
  allowPrivateOrigin?: string;
}
export async function validateDownloadUrl(
  value: string,
  policy: DownloadPolicy,
) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new GatewayError(502, "api_error", "Invalid media result address.");
  }
  const trusted =
    !policy.production &&
    policy.allowPrivateOrigin &&
    url.origin === new URL(policy.allowPrivateOrigin).origin;
  if (
    url.username ||
    url.password ||
    url.hash ||
    (!trusted &&
      (url.protocol !== "https:" ||
        !policy.allowedHosts.includes(url.hostname)))
  )
    throw new GatewayError(
      502,
      "api_error",
      "Media result address is not permitted.",
    );
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(host)
    ? [{ address: host, family: isIP(host) }]
    : await lookup(host, { all: true });
  if (
    !addresses.length ||
    (!trusted && addresses.some((entry) => !isPublicAddress(entry.address)))
  )
    throw new GatewayError(
      502,
      "api_error",
      "Media result address is not public.",
    );
  return { url, address: addresses[0]!.address, family: addresses[0]!.family };
}
export async function downloadMedia(value: string, policy: DownloadPolicy) {
  const approved = await validateDownloadUrl(value, policy);
  const agent = new Agent({
    connect: {
      lookup: ((_hostname: any, options: any, callback: any) =>
        options.all
          ? callback(null, [
              { address: approved.address, family: approved.family },
            ])
          : callback(null, approved.address, approved.family)) as any,
    },
  });
  try {
    const response = await fetch(approved.url, {
      dispatcher: agent,
      redirect: "manual",
      signal: AbortSignal.timeout(120000),
    } as any);
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new GatewayError(
        502,
        "api_error",
        "Media result could not be downloaded.",
      );
    }
    const contentType = (response.headers.get("content-type") ?? "").split(
      ";",
    )[0]!;
    if (
      ![
        "image/png",
        "image/jpeg",
        "image/webp",
        "image/gif",
        "video/mp4",
        "video/webm",
      ].includes(contentType)
    ) {
      await response.body.cancel();
      throw new GatewayError(
        502,
        "api_error",
        "Unsupported media result type.",
      );
    }
    const chunks: Uint8Array[] = [];
    let length = 0;
    for await (const chunk of response.body as any as AsyncIterable<Uint8Array>) {
      length += chunk.length;
      if (length > 128 * 1024 * 1024)
        throw new GatewayError(
          502,
          "api_error",
          "Media result exceeds the storage limit.",
        );
      chunks.push(chunk);
    }
    return { body: Buffer.concat(chunks), contentType };
  } finally {
    await agent.destroy();
  }
}
