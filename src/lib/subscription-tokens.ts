import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

export function createSubscriptionToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashSubscriptionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function encryptionKey(): Buffer {
  const configured = process.env.SUBSCRIPTION_TOKEN_ENCRYPTION_KEY?.trim();
  if (configured) {
    const key = /^[0-9a-f]{64}$/i.test(configured)
      ? Buffer.from(configured, "hex")
      : Buffer.from(configured, "base64");
    if (key.length !== 32) throw new Error("SUBSCRIPTION_TOKEN_ENCRYPTION_KEY must encode exactly 32 bytes");
    return key;
  }

  if (process.env.NODE_ENV === "production") {
    throw new Error("SUBSCRIPTION_TOKEN_ENCRYPTION_KEY is required in production");
  }

  return createHash("sha256")
    .update(`nightlink-local-demo-only:${process.env.DATABASE_URL ?? "local"}`)
    .digest();
}

export function encryptSubscriptionToken(token: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv.toString("base64url"), tag.toString("base64url"), encrypted.toString("base64url")].join(".");
}

export function decryptSubscriptionToken(value: string): string {
  const [ivPart, tagPart, encryptedPart, extra] = value.split(".");
  if (!ivPart || !tagPart || !encryptedPart || extra) throw new Error("Invalid encrypted subscription token");
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(ivPart, "base64url"));
  decipher.setAuthTag(Buffer.from(tagPart, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(encryptedPart, "base64url")),
    decipher.final(),
  ]).toString("utf8");
}

export function subscriptionUrl(token: string, requestOrigin?: string): string {
  const configuredOrigin = process.env.NIGHTLINK_PUBLIC_URL?.trim();
  if (!configuredOrigin && process.env.NODE_ENV === "production") {
    throw new Error("NIGHTLINK_PUBLIC_URL is required in production");
  }
  const origin = configuredOrigin || requestOrigin;
  if (!origin) throw new Error("Could not determine public application URL");
  const url = new URL(`/sub/${encodeURIComponent(token)}`, origin);
  if (url.protocol !== "https:" && process.env.NODE_ENV === "production") {
    throw new Error("NIGHTLINK_PUBLIC_URL must use HTTPS in production");
  }
  return url.toString();
}
