import "dotenv/config";
import { getBotToken, miniAppUrl, telegramApi } from "@/lib/telegram";
import { isAdminTelegramId } from "@/lib/admin-identity";

/**
 * Simpsons VPN Telegram bot (long polling).
 *
 * Commands:
 *   /start   — welcome + open the Mini App
 *   /app     — open the Mini App
 *   /status  — current subscription state for the sender
 *   /help    — command reference
 *
 * The bot also registers the persistent menu button that opens the Mini App.
 * Requires TELEGRAM_BOT_TOKEN; NIGHTLINK_PUBLIC_URL (or TELEGRAM_WEBAPP_URL)
 * must be an HTTPS origin for web_app buttons to work.
 */

type TelegramUser = { id: number; first_name?: string; username?: string };
type TelegramMessage = {
  message_id: number;
  chat: { id: number; type: string };
  from?: TelegramUser;
  text?: string;
  photo?: unknown;
  video?: unknown;
  document?: unknown;
  media_group_id?: string;
};
type TelegramUpdate = { update_id: number; message?: TelegramMessage };

const token = getBotToken() ?? "";
if (!token) {
  process.stdout.write(
    "[bot] TELEGRAM_BOT_TOKEN is not set — Telegram bot is disabled. Set it in .env to enable.\n",
  );
  process.exit(0);
}

const webAppUrl = miniAppUrl();
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
let stopping = false;

process.on("SIGINT", () => {
  stopping = true;
});
process.on("SIGTERM", () => {
  stopping = true;
});

function appKeyboard() {
  if (!webAppUrl) return undefined;
  return [[{ text: "🚀 Открыть мини-апп", web_app: { url: webAppUrl } }]];
}

async function send(chatId: number | string, text: string, withAppButton = false) {
  const keyboard = withAppButton ? appKeyboard() : undefined;
  const result = await telegramApi(
    "sendMessage",
    {
      chat_id: chatId,
      text,
      ...(keyboard ? { reply_markup: { inline_keyboard: keyboard } } : {}),
    },
    token,
  );
  if (!result.ok) process.stderr.write(`[bot] sendMessage failed: ${result.description}\n`);
}

const HELP_TEXT = [
  "🤖 Simpsons VPN — управление VPN-подпиской (демо-среда).",
  "",
  "Команды:",
  "/app — открыть мини-апп",
  "/status — состояние вашей подписки",
  "/help — эта справка",
  "/stopads и /ads — выключить или включить рекламные сообщения",
  "/reminders_off и /reminders_on — уведомления о рулетке",
  "",
  webAppUrl
    ? "Мини-апп открывается кнопкой ниже или через кнопку меню в чате."
    : "Ссылка на мини-апп не настроена: задайте NIGHTLINK_PUBLIC_URL на сервере.",
].join("\n");

const START_TEXT = [
  "👋 Добро пожаловать в Simpsons VPN!",
  "",
  "Здесь живёт ваша VPN-подписка: тариф, срок действия и личная ссылка профиля — всё в одном мини-аппе.",
  "",
  "Команды: /app · /status · /help",
].join("\n");

const STATUS_LABEL: Record<string, string> = {
  none: "Подписки пока нет — выберите тариф в мини-аппе.",
  provisioning: "⚙️ Доступ готовится, подождите немного.",
  active: "✅ Подписка активна.",
  expired: "⌛ Срок подписки завершён — продлите в мини-аппе.",
  support_required: "🛠 Заказ оплачен, но выдача требует повтора — откройте приложение.",
};

function formatExpiry(value: string | null) {
  if (!value) return "";
  return new Intl.DateTimeFormat("ru-RU", {
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Moscow",
  }).format(new Date(value));
}

async function handleStatus(chatId: number, fromId: number) {
  try {
    // Lazy imports: the bot must start (and report a missing token) even
    // when DATABASE_URL is not configured yet.
    const { eq } = await import("drizzle-orm");
    const { db } = await import("@/db");
    const { users } = await import("@/db/schema");
    const { getSubscriptionSnapshot } = await import("@/lib/subscriptions");
    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.telegramId, String(fromId)))
      .limit(1);
    if (!user) {
      await send(
        chatId,
        "Вы ещё не открывали мини-апп. Нажмите /app, войдите — и статус подписки появится здесь.",
        Boolean(webAppUrl),
      );
      return;
    }
    const snapshot = await getSubscriptionSnapshot(
      user.id,
      process.env.NIGHTLINK_PUBLIC_URL || undefined,
    );
    const lines = [`📋 Статус: ${STATUS_LABEL[snapshot.status] ?? snapshot.status}`];
    if (snapshot.status !== "none" && snapshot.plan) {
      lines.push(`Тариф: ${snapshot.plan.title} · ${snapshot.plan.durationDays} дней`);
    }
    if (snapshot.expiresAt && snapshot.status !== "none") {
      lines.push(`${snapshot.status === "expired" ? "Закончилась" : "Действует до"}: ${formatExpiry(snapshot.expiresAt)} МСК`);
    }
    if (snapshot.status === "active") lines.push("Ссылка профиля — в разделе «Подписка» мини-аппа.");
    await send(chatId, lines.join("\n"), Boolean(webAppUrl));
  } catch {
    await send(chatId, "Не удалось прочитать состояние подписки. Попробуйте позже.");
  }
}

async function handle(message: TelegramMessage) {
  const chatId = message.chat.id;
  const fromId = message.from?.id ?? chatId;
  const text = (message.text ?? "").trim();
  const command = text.split(/\s+/)[0]?.split("@")[0]?.toLowerCase() ?? "";

  // Only a private chat initiated by the user is eligible for outbound messages.
  const privateChat = message.chat.type === "private" && Boolean(message.from) && chatId === fromId;
  const audience = privateChat ? await import("@/lib/bot-audience") : null;
  if (audience) await audience.registerPrivateChat(String(fromId));
  const admin = privateChat && isAdminTelegramId(String(fromId));
  if (["/broadcast", "/broadcast_confirm", "/broadcast_cancel", "/broadcast_status"].includes(command)) {
    if (!admin || !audience) { await send(chatId, "Команда недоступна."); return; }
    const adminId=String(fromId);
    if(command === "/broadcast") {
      await audience.beginBroadcast(adminId);
      await send(chatId,"Отправьте следующим сообщением текст, фото, видео или документ для рассылки. Альбомы не поддерживаются. Публикация начнётся только после /broadcast_confirm. Отмена: /broadcast_cancel.");
    } else if(command === "/broadcast_cancel") {
      await audience.cancelBroadcast(adminId);await send(chatId,"Черновик удалён. Уже запущенные рассылки не отменены.");
    } else if(command === "/broadcast_confirm") {
      const result=await audience.confirmBroadcast(adminId);
      await send(chatId,result ? `Рассылка поставлена в очередь: ${result.queued} чатов. Результаты: /broadcast_status.` : "Нет подготовленного сообщения для рассылки. Используйте /broadcast.");
    } else {
      const counts=await audience.latestBroadcastStatus(adminId);
      await send(chatId,counts ? `Последняя рассылка: в очереди ${counts.pending??0}, отправлено ${counts.sent??0}, пропущено ${counts.skipped??0}, ошибок ${counts.failed??0}, результат не определён ${counts.sending??0}.` : "Рассылок пока нет.");
    }
    return;
  }
  if(admin && audience) {
    const draft=await audience.getBroadcastDraft(String(fromId));
    if(draft && !command.startsWith("/")) {
      if(message.media_group_id) {await send(chatId,"Альбомы пока не поддерживаются. Отправьте одно сообщение или /broadcast_cancel.");return;}
      if(!message.text && !message.photo && !message.video && !message.document) {await send(chatId,"Поддерживаются текст, фото, видео и документы. Отмена: /broadcast_cancel.");return;}
      await audience.saveBroadcastMessage(String(fromId),message.message_id);
      await send(chatId,"Сообщение сохранено как черновик. Проверьте его выше и отправьте /broadcast_confirm для рассылки или /broadcast_cancel для отмены.");return;
    }
  }
  switch (command) {
    case "/stopads":
    case "/ads":
    case "/reminders_off":
    case "/reminders_on": {
      if (!audience) {await send(chatId,"Настройки доступны только в личном чате с ботом.");return;}
      const ads=command==="/stopads"||command==="/ads";
      const enabled=command==="/ads"||command==="/reminders_on";
      await audience.setBotPreference(String(fromId),ads?"ads":"reminders",enabled);
      await send(chatId,ads ? (enabled ? "Рекламные сообщения включены. Учитывается также настройка «Акции и предложения» в мини-аппе." : "Рекламные сообщения отключены. Включить: /ads.") : (enabled ? "Напоминания о рулетке включены." : "Напоминания о рулетке отключены. Включить: /reminders_on."));return;
    }
    case "/start": {
      const match = /^ref([a-f0-9]{18})$/.exec(text.split(/\s+/)[1] ?? "");
      if (match && message.from && message.chat.type === "private") {
        const { eq } = await import("drizzle-orm");
        const { db } = await import("@/db");
        const { users, referralClaims } = await import("@/db/schema");
        const [existing] = await db.select({id:users.id}).from(users).where(eq(users.telegramId,String(fromId)));
        const [referrer] = await db.select({telegramId:users.telegramId}).from(users).where(eq(users.referralCode,match[1]));
        if (!existing && referrer && referrer.telegramId !== String(fromId)) await db.insert(referralClaims).values({telegramId:String(fromId),referralCode:match[1]}).onConflictDoNothing();
      }
      await send(chatId, START_TEXT, true);
      return;
    }
    case "/help":
      await send(chatId, HELP_TEXT);
      return;
    case "/app":
      if (webAppUrl) {
        await send(chatId, "Открывайте мини-апп кнопкой ниже 👇", true);
      } else {
        await send(chatId, "Ссылка на мини-апп не настроена. Задайте NIGHTLINK_PUBLIC_URL на сервере приложения.");
      }
      return;
    case "/status":
      await handleStatus(chatId, fromId);
      return;
    default:
      await send(
        chatId,
        "Неизвестная команда. Введите /help, чтобы увидеть список команд.",
      );
  }
}

async function main() {
  const me = await telegramApi<{ id: number; username?: string }>("getMe", {}, token);
  if (!me.ok) {
    process.stderr.write(`[bot] getMe failed: ${me.description}. Check TELEGRAM_BOT_TOKEN.\n`);
    process.exit(1);
  }
  process.stdout.write(`[bot] running as @${me.result.username ?? me.result.id}\n`);

  const commands = [
    { command: "start", description: "Начало работы" },
    { command: "app", description: "Открыть мини-апп" },
    { command: "status", description: "Состояние подписки" },
    { command: "help", description: "Справка" },
    { command: "stopads", description: "Отключить рекламные сообщения" },
    { command: "ads", description: "Включить рекламные сообщения" },
    { command: "reminders_off", description: "Отключить напоминания о рулетке" },
    { command: "reminders_on", description: "Включить напоминания о рулетке" },
  ];
  const cmdResult = await telegramApi("setMyCommands", { commands }, token);
  if (!cmdResult.ok) process.stderr.write(`[bot] setMyCommands failed: ${cmdResult.description}\n`);

  if (webAppUrl) {
    const menuResult = await telegramApi(
      "setChatMenuButton",
      { menu_button: { type: "web_app", text: "Simpsons VPN", web_app: { url: webAppUrl } } },
      token,
    );
    if (!menuResult.ok) {
      process.stderr.write(`[bot] setChatMenuButton failed: ${menuResult.description}\n`);
    }
  } else {
    process.stderr.write(
      "[bot] NIGHTLINK_PUBLIC_URL / TELEGRAM_WEBAPP_URL is not set — web_app buttons are disabled.\n",
    );
  }

  let offset = 0;
  while (!stopping) {
    const updates = await telegramApi<TelegramUpdate[]>(
      "getUpdates",
      { timeout: 50, offset, allowed_updates: ["message"] },
      token,
    );
    if (!updates.ok) {
      process.stderr.write(`[bot] getUpdates failed: ${updates.description}; retrying…\n`);
      await wait(3_000);
      continue;
    }
    for (const update of updates.result) {
      offset = update.update_id + 1;
      if (!update.message) continue;
      try {
        await handle(update.message);
      } catch {
        process.stderr.write("[bot] handler failed for one update; continuing.\n");
      }
    }
    if (updates.result.length === 0) await wait(200);
  }
}

main().catch((error) => {
  process.stderr.write(`[bot] stopped: ${error instanceof Error ? error.name : "unknown error"}\n`);
  process.exitCode = 1;
});
