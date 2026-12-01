import { lookup } from "node:dns/promises";
import https from "node:https";
import net from "node:net";
import ipaddr from "ipaddr.js";
import { parseUpstream } from "@/lib/upstream";

const MAX_BYTES = 1024 * 1024;
const TIMEOUT_MS = 12_000;
const MAX_REDIRECTS = 3;
export type ProviderMetadata = {upload?: string; download?: string; total?: string; expire?: string; updateHours?: number; types?: string[]};
export type ProviderResult = {configs: string[]; metadata: ProviderMetadata; types: string[]};

/** Only globally routable IPs; no local, special, mapped transition, or reserved destinations. */
export function isPublicAddress(value: string): boolean {
  try {
    const addr = ipaddr.process(value);
    if (addr.range() !== "unicast") return false;
    if (addr.kind() === "ipv6") {
      const v6 = addr as ipaddr.IPv6;
      return v6.match(ipaddr.parse("2000::") as ipaddr.IPv6, 3) &&
        !v6.match(ipaddr.parse("2002::") as ipaddr.IPv6, 16) &&
        !v6.match(ipaddr.parse("2001::") as ipaddr.IPv6, 23) &&
        !v6.match(ipaddr.parse("3fff::") as ipaddr.IPv6, 20);
    }
    const v4 = addr as ipaddr.IPv4;
    return !([ ["192.0.0.0",24], ["192.88.99.0",24], ["192.0.2.0",24], ["198.51.100.0",24], ["203.0.113.0",24], ["198.18.0.0",15], ["100.64.0.0",10] ] as const)
      .some(([prefix, bits]) => v4.match(ipaddr.parse(prefix) as ipaddr.IPv4, bits));
  } catch { return false; }
}

export function validateProviderUrl(raw: string): URL {
  if (raw.length > 4096 || /[\u0000-\u0020\u007f\\]/.test(raw)) throw new Error("invalid_url");
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error("invalid_url"); }
  if (url.protocol !== "https:" || url.username || url.password || url.hash || (url.port && url.port !== "443")) throw new Error("invalid_url");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || (net.isIP(host) && !isPublicAddress(host))) throw new Error("blocked_address");
  return url;
}

async function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try { return await Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), ms); })]); }
  finally { if (timer) clearTimeout(timer); }
}

async function download(url: URL, deadline: number): Promise<{status: number; location?: string; body: string; headers: Record<string, string | string[] | undefined>}> {
  const remaining = () => Math.max(0, deadline - Date.now());
  if (!remaining()) throw new Error("timeout");
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = net.isIP(hostname) ? [{address: hostname, family: net.isIP(hostname)}] : await withDeadline(lookup(hostname, {all:true, verbatim:true}), remaining());
  // Reject the whole DNS answer if any address is forbidden (including rebinding and mixed answers).
  if (!addresses.length || addresses.some(x => !isPublicAddress(x.address))) throw new Error("blocked_address");
  const chosen = addresses[0];
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => req.destroy(new Error("timeout")), remaining());
    const req = https.request(url, { method: "GET", headers: {"Accept":"text/plain, application/octet-stream", "Accept-Encoding":"identity", "User-Agent":"Simp-VPN-import/1.0"},
      // Connect only to the address validated above, while preserving TLS verification for the hostname.
      lookup: ((_host, _options, callback) => callback(null, chosen.address, chosen.family)) as import("node:net").LookupFunction,
    }, res => {
      const chunks: Buffer[] = []; let size = 0;
      if (res.headers["content-encoding"] && res.headers["content-encoding"] !== "identity") { res.destroy(new Error("unsupported_encoding")); return; }
      res.on("data", (chunk: Buffer) => { size += chunk.length; if (size > MAX_BYTES) res.destroy(new Error("too_large")); else chunks.push(chunk); });
      res.on("error", reject);
      res.on("end", () => resolve({status:res.statusCode ?? 0, location:res.headers.location, body:Buffer.concat(chunks).toString("utf8"), headers:res.headers}));
    });
    req.on("error", reject); req.on("close", () => clearTimeout(timeout)); req.end();
  });
}

export function parseProviderBody(body: string, headers: Record<string, string | string[] | undefined>): ProviderResult {
  let content = body.trim();
  if (!content.includes("://") && /^[A-Za-z0-9+/_=\-\s]+$/.test(content)) {
    try { content = Buffer.from(content.replace(/\s/g, ""), "base64").toString("utf8"); } catch { throw new Error("unsupported_format"); }
  }
  const configs: string[] = []; const types: string[] = []; const seen = new Set<string>();
  for (const line of content.split(/\r?\n/)) {
    const raw = line.trim(); if (!raw || raw.startsWith("#")) continue;
    const parsed = parseUpstream(raw); if (!parsed.ok || seen.has(parsed.canonical)) continue;
    seen.add(parsed.canonical); configs.push(raw); types.push(`${parsed.metadata.protocol}/${parsed.metadata.transport}`);
    if (configs.length > 1000) throw new Error("too_many_configs");
  }
  if (!configs.length) throw new Error("no_supported_configs");
  const metadata: ProviderMetadata = {types:[...new Set(types)]};
  const bodyHeader = (name: string) => content.split(/\r?\n/).find(line => line.toLowerCase().startsWith(`#${name}:`))?.slice(name.length + 2).trim();
  const header = headers["subscription-userinfo"] ?? bodyHeader("subscription-userinfo");
  if (typeof header === "string" && header.length <= 512) for (const part of header.split(";")) {
    const m = /^\s*(upload|download|total|expire)=(\d{1,20})\s*$/.exec(part);
    if (m) metadata[m[1] as "upload"|"download"|"total"|"expire"] = m[2];
  }
  const interval = headers["profile-update-interval"] ?? bodyHeader("profile-update-interval");
  if (typeof interval === "string" && /^\d{1,4}$/.test(interval)) { const n=Number(interval); if(n>=1 && n<=8760) metadata.updateHours=n; }
  return {configs, metadata, types};
}

export async function fetchProviderSubscription(raw: string): Promise<ProviderResult> {
  let url = validateProviderUrl(raw); const deadline = Date.now() + TIMEOUT_MS;
  for (let redirect = 0; redirect <= MAX_REDIRECTS; redirect++) {
    const result = await download(url, deadline);
    if ([301,302,303,307,308].includes(result.status)) {
      if (!result.location || redirect === MAX_REDIRECTS) throw new Error("redirect_limit");
      let next: URL; try { next = new URL(result.location, url); } catch { throw new Error("invalid_url"); }
      url = validateProviderUrl(next.toString()); continue;
    }
    if (result.status !== 200) throw new Error("http_error");
    return parseProviderBody(result.body, result.headers);
  }
  throw new Error("redirect_limit");
}
