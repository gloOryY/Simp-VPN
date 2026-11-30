/** Exact match against the server's configured numeric Telegram IDs. */
export function isAdminTelegramId(telegramId: string | null | undefined, configured = process.env.ADMIN_TELEGRAM_IDS): boolean {
  if (!telegramId || !/^[1-9]\d{0,19}$/.test(telegramId)) return false;
  const ids = (configured ?? "").split(",").map(v => v.trim()).filter(v => /^[1-9]\d{0,19}$/.test(v));
  return ids.includes(telegramId);
}
