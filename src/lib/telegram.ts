import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Telegram Mini App initData verification and a minimal Bot API client.
 * Spec: https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
 */

export type TelegramInitUser = {
  id: number;
  firstName: string;
  lastName?: string;
  username?: string;
  languageCode?: string;
};

export type InitDataVerification =
  | { ok: true; user: TelegramInitUser; authDate: Date }
  | { ok: false; error: "missing_hash" | "bad_signature" | "stale_auth_date" | "missing_user" | "malformed" };

export function getBotToken(): string | null {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  return token && /^\d+:[A-Za-z0-9_-]{10,}$/.test(token) ? token : null;
}

function safeEqualHex(aHex: string, bHex: string): boolean {
  if (aHex.length !== bHex.length) return false;
  try {
    return timingSafeEqual(Buffer.from(aHex, "hex"), Buffer.from(bHex, "hex"));
  } catch {
    return false;
  }
}

export function verifyTelegramInitData(
  initData: string,
  botToken: string,
  options: { maxAgeSeconds?: number; now?: Date } = {},
): InitDataVerification {
  if (!initData || initData.length > 8_192) return { ok: false, error: "malformed" };

  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash || !/^[0-9a-f]{64}$/i.test(hash)) return { ok: false, error: "missing_hash" };

  const authDateRaw = params.get("auth_date");
  const authDateSeconds = Number(authDateRaw);
  if (!authDateRaw || !Number.isFinite(authDateSeconds) || authDateSeconds <= 0) {
    return { ok: false, error: "malformed" };
  }
  const authDate = new Date(authDateSeconds * 1000);
  const maxAgeSeconds = options.maxAgeSeconds ?? 24 * 60 * 60;
  const now = options.now ?? new Date();
  if ((now.getTime() - authDate.getTime()) / 1000 > maxAgeSeconds) {
    return { ok: false, error: "stale_auth_date" };
  }

  const dataCheckString = [...params.entries()]
    .filter(([key]) => key !== "hash")
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");

  const secretKey = createHmac("sha256", "WebAppData").update(botToken).digest();
  const expected = createHmac("sha256", secretKey).update(dataCheckString).digest("hex");
  if (!safeEqualHex(expected, hash.toLowerCase())) return { ok: false, error: "bad_signature" };

  const userRaw = params.get("user");
  if (!userRaw) return { ok: false, error: "missing_user" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(userRaw);
  } catch {
    return { ok: false, error: "malformed" };
  }
  if (typeof parsed !== "object" || parsed === null) return { ok: false, error: "malformed" };
  const candidate = parsed as Record<string, unknown>;
  if (typeof candidate.id !== "number" || typeof candidate.first_name !== "string" || !candidate.first_name) {
    return { ok: false, error: "missing_user" };
  }

  const user: TelegramInitUser = {
    id: candidate.id,
    firstName: candidate.first_name,
    ...(typeof candidate.last_name === "string" && candidate.last_name ? { lastName: candidate.last_name } : {}),
    ...(typeof candidate.username === "string" && candidate.username ? { username: candidate.username } : {}),
    ...(typeof candidate.language_code === "string" && candidate.language_code
      ? { languageCode: candidate.language_code }
      : {}),
  };
  return { ok: true, user, authDate };
}

type TelegramApiResult<T> = { ok: true; result: T } | { ok: false; description: string; errorCode: number; retryAfterSeconds?: number };

/** Minimal Bot API caller. Never logs the token. */
export async function telegramApi<T = unknown>(
  method: string,
  payload: Record<string, unknown>,
  token: string = getBotToken() ?? "",
): Promise<TelegramApiResult<T>> {
  if (!token) return { ok: false, description: "bot token is not configured", errorCode: 0 };
  if (!/^[a-zA-Z_]+$/.test(method)) return { ok: false, description: "invalid method", errorCode: 0 };
  try {
    const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(method === "getUpdates" ? 65_000 : 15_000),
    });
    const body = (await response.json().catch(() => null)) as
      | { ok: true; result: T }
      | { ok: false; description?: string; error_code?: number; parameters?: { retry_after?: number } }
      | null;
    if (!body || typeof body !== "object") {
      return { ok: false, description: "empty Telegram response", errorCode: response.status };
    }
    if (body.ok) return { ok: true, result: body.result as T };
    return {
      ok: false,
      description: body.description ?? "telegram api error",
      errorCode: body.error_code ?? response.status,
      ...(typeof body.parameters?.retry_after === "number" ? {retryAfterSeconds:body.parameters.retry_after} : {}),
    };
  } catch (error) {
    return { ok: false, description: error instanceof Error ? error.name : "network error", errorCode: 0 };
  }
}

export function miniAppUrl(): string | null {
  const configured = process.env.TELEGRAM_WEBAPP_URL?.trim() || process.env.NIGHTLINK_PUBLIC_URL?.trim() || null;
  if (!configured) return null;
  try {
    const url = new URL(configured);
    return url.origin + url.pathname.replace(/\/$/, "");
  } catch {
    return null;
  }
}
