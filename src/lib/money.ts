/** RUB money helpers. All amounts are integer kopecks (minor units). */

export const CURRENCY = "RUB" as const;

/** Top-up limits: 100 ₽ … 10 000 ₽ — the payment provider's per-transaction cap. */
export const TOPUP_MIN_KOPECKS = 10_000;
export const TOPUP_MAX_KOPECKS = 1_000_000;

export const REFERRAL_COMMISSION_PERCENT = 25;
export const TOPUP_PROVIDERS = ["platega", "rolly"] as const;
export type TopupProvider = (typeof TOPUP_PROVIDERS)[number];

export function isTopupProvider(value: unknown): value is TopupProvider {
  return typeof value === "string" && (TOPUP_PROVIDERS as readonly string[]).includes(value);
}

/** 25% commission, floored to a whole kopeck. */
export function referralCommissionKopecks(amountKopecks: number): number {
  return Math.floor((amountKopecks * REFERRAL_COMMISSION_PERCENT) / 100);
}

/**
 * Format kopecks as rubles: 29900 → "299 ₽", 3750 → "37,50 ₽".
 * `alwaysCents` forces two decimals (balances), like "0.00 ₽".
 */
export function formatKopecks(amountKopecks: number, options: { alwaysCents?: boolean } = {}): string {
  const negative = amountKopecks < 0;
  const abs = Math.abs(amountKopecks);
  const whole = Math.floor(abs / 100);
  const cents = abs % 100;
  const showCents = options.alwaysCents || cents !== 0;
  const wholeText = whole.toLocaleString("ru-RU");
  const body = showCents ? `${wholeText},${String(cents).padStart(2, "0")}` : wholeText;
  return `${negative ? "−" : ""}${body} ₽`;
}

export function isValidTopupAmount(amount: unknown): amount is number {
  return (
    typeof amount === "number" &&
    Number.isInteger(amount) &&
    amount >= TOPUP_MIN_KOPECKS &&
    amount <= TOPUP_MAX_KOPECKS
  );
}
