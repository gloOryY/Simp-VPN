import { eq } from "drizzle-orm";
import { db } from "@/db";
import { users, referralClaims, botChats } from "@/db/schema";
import { jsonError, noStoreHeaders, readJsonObject } from "@/lib/http";
import { checkRateLimit } from "@/lib/rate-limit";
import { issueSessionForUser } from "@/lib/session";
import { getBotToken, verifyTelegramInitData, type TelegramInitUser } from "@/lib/telegram";

export const dynamic = "force-dynamic";

function displayNameFrom(user: TelegramInitUser) {
  const base = [user.firstName, user.lastName].filter(Boolean).join(" ");
  return user.username ? `${base} (@${user.username})` : base;
}

/**
 * Exchanges a verified Telegram Mini App initData payload for the shared
 * NightLink session cookie. The bot token never leaves the server.
 */
export async function POST(request: Request) {
  const botToken = getBotToken();
  if (!botToken) {
    return jsonError(404, "telegram_auth_disabled", "Telegram-вход не настроен: задайте TELEGRAM_BOT_TOKEN.");
  }

  const limit = checkRateLimit(request, "telegram-auth", 10, 60_000);
  if (!limit.allowed) {
    return jsonError(429, "rate_limited", "Слишком много попыток. Попробуйте позже.", {
      "Retry-After": String(limit.retryAfterSeconds),
    });
  }

  const body = await readJsonObject(request);
  const initData = body?.initData;
  if (typeof initData !== "string" || !initData) {
    return jsonError(400, "init_data_missing", "Не переданы данные авторизации Telegram.");
  }

  const verification = verifyTelegramInitData(initData, botToken);
  if (!verification.ok) {
    return jsonError(401, "init_data_invalid", "Подпись Telegram не прошла проверку. Откройте приложение заново.");
  }

  try {
    const tg = verification.user;
    const telegramId = String(tg.id);
    const [existing] = await db.select().from(users).where(eq(users.telegramId, telegramId)).limit(1);

    let user = existing;
    if (existing) {
      const displayName = displayNameFrom(tg);
      if (existing.displayName !== displayName && displayName) {
        const [updated] = await db
          .update(users)
          .set({ displayName, username: tg.username ?? null, lastSeenAt: new Date() })
          .where(eq(users.id, existing.id))
          .returning();
        user = updated ?? existing;
      } else {
        await db.update(users).set({ username: tg.username ?? null, lastSeenAt: new Date() }).where(eq(users.id, existing.id));
      }
    } else {
      const [claim] = await db.select().from(referralClaims).where(eq(referralClaims.telegramId, telegramId));
      // start_param is covered by the verified Telegram initData signature.
      const directCode = /^ref([a-f0-9]{18})$/.exec(new URLSearchParams(initData).get("start_param") ?? "")?.[1];
      const refCode = claim?.referralCode ?? directCode;
      const [referrer] = refCode ? await db.select().from(users).where(eq(users.referralCode, refCode)) : [];
      const [created] = await db.insert(users).values({ telegramId, displayName: displayNameFrom(tg), username: tg.username ?? null, referredBy: referrer?.telegramId === telegramId ? null : referrer?.id }).onConflictDoNothing({target:users.telegramId}).returning();
      const [raced] = created ? [] : await db.select().from(users).where(eq(users.telegramId, telegramId));
      user = created ?? raced;
    }
    if (!user) return jsonError(503, "session_unavailable", "Не удалось создать сессию Telegram.");

    await db.insert(botChats).values({telegramId}).onConflictDoNothing();
    const sessionUser = await issueSessionForUser(user);
    return Response.json(
      {
        user: { displayName: sessionUser.displayName },
        telegram: { id: tg.id, username: tg.username ?? null },
        demo: false,
      },
      { headers: noStoreHeaders({ "X-NightLink-Auth": "telegram" }) },
    );
  } catch {
    return jsonError(503, "session_unavailable", "Не удалось открыть сессию Telegram.");
  }
}
