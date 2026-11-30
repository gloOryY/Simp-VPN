import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";

export type SafeOutbound = { protocol: "vless" | "hysteria2"; transport: "tcp-reality" | "websocket-tls" | "quic" };
type Parsed = { ok: true; metadata: SafeOutbound; canonical: string } | { ok: false };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VLESS_FIELDS = new Set(["type", "security", "sni", "fp", "pbk", "sid", "spx", "flow", "path", "host", "alpn", "encryption"]);
const HY_FIELDS = new Set(["sni", "insecure", "obfs", "obfs-password", "pinSHA256", "peer", "alpn"]);

/** Conservative supported subset. Parsing verifies syntax, not connectivity or authorization. */
export function parseUpstream(raw: string): Parsed {
  if (raw.length > 8192 || /[\s\u0000-\u001f]/.test(raw)) return {ok:false};
  try {
    const u = new URL(raw);
    const port = Number(u.port);
    if (!u.hostname || !u.port || !Number.isInteger(port) || port < 1 || port > 65535 || !u.username) return {ok:false};
    const fields = u.protocol === "vless:" ? VLESS_FIELDS : HY_FIELDS;
    const seen = new Set<string>();
    for (const [key] of u.searchParams) { if (!fields.has(key) || seen.has(key)) return {ok:false}; seen.add(key); }
    let metadata: SafeOutbound;
    if (u.protocol === "vless:") {
      if (!UUID.test(u.username) || u.password || (u.pathname && u.pathname !== "/")) return {ok:false};
      const transport = u.searchParams.get("type") ?? "tcp";
      const security = u.searchParams.get("security");
      if (transport === "tcp" && security === "reality" && u.searchParams.get("pbk") && u.searchParams.get("sni")) metadata = {protocol:"vless",transport:"tcp-reality"};
      else if (transport === "ws" && security === "tls") metadata = {protocol:"vless",transport:"websocket-tls"};
      else return {ok:false};
      if (u.searchParams.get("encryption") && u.searchParams.get("encryption") !== "none") return {ok:false};
    } else if (u.protocol === "hysteria2:" || u.protocol === "hy2:") {
      if (u.pathname && u.pathname !== "/") return {ok:false};
      metadata = {protocol:"hysteria2",transport:"quic"};
    } else return {ok:false};
    // Ignore cosmetic fragments in the keyed deduplication fingerprint.
    u.hash = "";
    u.searchParams.sort();
    return {ok:true, metadata, canonical:u.toString()};
  } catch { return {ok:false}; }
}

function key(): Buffer {
  const value = process.env.UPSTREAM_ENCRYPTION_KEY?.trim();
  if (!value || !/^[0-9a-f]{64}$/i.test(value)) throw new Error("UPSTREAM_ENCRYPTION_KEY must be 32 bytes in hex");
  return Buffer.from(value,"hex");
}
export function upstreamFingerprint(canonical: string): string { return createHmac("sha256",key()).update("upstream-fingerprint-v1\0").update(canonical).digest("hex"); }
export function encryptUpstream(raw: string): string {
  const iv=randomBytes(12);const cipher=createCipheriv("aes-256-gcm",key(),iv);cipher.setAAD(Buffer.from("upstream-link-v1"));
  const data=Buffer.concat([cipher.update(raw,"utf8"),cipher.final()]);
  return ["v1",iv.toString("base64url"),cipher.getAuthTag().toString("base64url"),data.toString("base64url")].join(".");
}
/** Server-only, reserved for a future authorized gateway adapter; never returned to browser. */
export function decryptUpstream(value: string): string {
  const [version,iv,tag,data,...extra]=value.split(".");if(version!=="v1" || !iv || !tag || !data || extra.length) throw new Error("Invalid encrypted upstream");
  const decipher=createDecipheriv("aes-256-gcm",key(),Buffer.from(iv,"base64url"));decipher.setAAD(Buffer.from("upstream-link-v1"));decipher.setAuthTag(Buffer.from(tag,"base64url"));
  return Buffer.concat([decipher.update(Buffer.from(data,"base64url")),decipher.final()]).toString("utf8");
}
