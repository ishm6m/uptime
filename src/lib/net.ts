import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { AppError } from "./errors";
import { ProviderError } from "./integrations/http";

const PRIVATE = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3],
] as const) PRIVATE.addSubnet(net, bits, "ipv4");
// fc00::/7 unique local, fe80::/9 link- and site-local, ff00::/8 multicast, 64:ff9b::/96 NAT64, 2002::/16 6to4
for (const [net, bits] of [["::", 127], ["fc00::", 7], ["fe80::", 9], ["ff00::", 8], ["64:ff9b::", 96], ["2002::", 16]] as const) PRIVATE.addSubnet(net, bits, "ipv6");

/** IPv4-mapped IPv6 (::ffff:7f00:1) is matched against the IPv4 ranges by BlockList. */
export const isPrivateAddress = (ip: string) => PRIVATE.check(ip, isIP(ip) === 6 ? "ipv6" : "ipv4");

/**
 * SSRF guard: resolve the host and refuse loopback/private/link-local targets.
 * shortcut: fetch resolves the name again, so a DNS record that changes in between gets through; pin the address if untrusted people administer workspaces.
 */
export async function assertPublicUrl(url: URL, hint: string) {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addrs = isIP(host) ? [host] : (await lookup(host, { all: true })).map((a) => a.address);
  if (addrs.some(isPrivateAddress)) throw new AppError(`Refusing to connect to private address ${host} (${hint})`);
}

// Ollama and LM Studio on this machine, or on the Docker host
const LOCAL_MODELS = ["localhost", "127.0.0.1", "host.docker.internal"].flatMap((h) => [`${h}:11434`, `${h}:1234`]).join(",");

/**
 * User-configured provider URLs (AI base URL, self-hosted Sentry). Public addresses are always allowed;
 * private ones only if the operator listed the host:port in UPTIME_PRIVATE_PROVIDER_HOSTS or set it as the server's own AI URL.
 */
export async function assertProviderUrl(raw: string | null | undefined) {
  if (!raw) return;
  const url = new URL(raw);
  const hostPort = (u: URL) => `${u.hostname}:${u.port || (u.protocol === "https:" ? 443 : 80)}`;
  const allowed = (process.env.UPTIME_PRIVATE_PROVIDER_HOSTS ?? LOCAL_MODELS).split(",").map((h) => h.trim().toLowerCase());
  if (process.env.UPTIME_AI_BASE_URL) allowed.push(hostPort(new URL(process.env.UPTIME_AI_BASE_URL)));
  if (allowed.includes(hostPort(url))) return;
  await assertPublicUrl(url, `the server operator can allow it by adding ${hostPort(url)} to UPTIME_PRIVATE_PROVIDER_HOSTS`).catch((e) => {
    throw e instanceof AppError ? e : new ProviderError(`Could not reach ${url.host}: ${e.message}`, 0); // DNS failure: retryable
  });
}
