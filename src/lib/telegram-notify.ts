import { eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { getBotToken, miniAppUrl, telegramApi } from "@/lib/telegram";

/**
 * Best-effort Telegram notification about an order provisioning outcome.
 * Only users who logged in via the Mini App (stored telegramId) are messaged.
 * Failures never affect the outbox pipeline.
 */
export async function notifyProvisioningOutcome(userId: string, outcome: "succeeded" | "failed"): Promise<void> {
  const token = getBotToken();
  if (!token) return;
  try {
    const [user] = await db
      .select({ telegramId: users.telegramId })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    if (!user?.telegramId) return;

    const text =
      outcome === "succeeded"
        ? "✅ Simpsons VPN: доступ оформлен. Ссылка профиля уже ждёт вас в мини-аппе."
        : "⚠️ Simpsons VPN: не удалось выдать доступ по заказу. Откройте приложение и повторите выдачу.";
    const url = miniAppUrl();
    await telegramApi(
      "sendMessage",
      {
        chat_id: user.telegramId,
        text,
        ...(url
          ? {
              reply_markup: {
                inline_keyboard: [[{ text: "Открыть приложение", web_app: { url } }]],
              },
            }
          : {}),
      },
      token,
    );
  } catch {
    // Notifications are advisory; never break provisioning.
  }
}
