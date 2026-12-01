import { and, desc, eq, gt } from "drizzle-orm";
import { db } from "@/db";
import { discountPromoCodes, discountPromoRedemptions } from "@/db/schema";
import { activeRouletteDiscount } from "@/lib/roulette-store";

/** Discounts never stack. A promo expires at its original creation deadline. */
export async function activeDiscount(userId: string, now = new Date()) {
  const [roulette, [promo]] = await Promise.all([
    activeRouletteDiscount(userId, now),
    db.select({percent:discountPromoCodes.percent,expiresAt:discountPromoCodes.expiresAt})
      .from(discountPromoRedemptions).innerJoin(discountPromoCodes,eq(discountPromoRedemptions.promoId,discountPromoCodes.id))
      .where(and(eq(discountPromoRedemptions.userId,userId),gt(discountPromoCodes.expiresAt,now)))
      .orderBy(desc(discountPromoCodes.percent),desc(discountPromoCodes.expiresAt)).limit(1),
  ]);
  const candidate = promo ? {percent:promo.percent,expiresAt:promo.expiresAt.toISOString()} : null;
  if (!roulette) return candidate;
  if (!candidate) return roulette;
  return candidate.percent > roulette.percent || (candidate.percent === roulette.percent && candidate.expiresAt > roulette.expiresAt) ? candidate : roulette;
}
