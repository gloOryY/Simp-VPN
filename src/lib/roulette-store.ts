import { and, desc, eq, gt } from "drizzle-orm";
import { db } from "@/db";
import { rouletteSpins } from "@/db/schema";
import { SPIN_INTERVAL_MS } from "@/lib/roulette-prizes";

export async function activeRouletteDiscount(userId: string, now = new Date()) {
  const [discount] = await db.select().from(rouletteSpins).where(and(eq(rouletteSpins.userId,userId),eq(rouletteSpins.kind,"discount"),gt(rouletteSpins.discountExpiresAt,now))).orderBy(desc(rouletteSpins.value),desc(rouletteSpins.discountExpiresAt)).limit(1);
  return discount ? {percent:discount.value,expiresAt:discount.discountExpiresAt!.toISOString()} : null;
}
export async function rouletteStatus(userId: string) {
  const [last] = await db.select().from(rouletteSpins).where(eq(rouletteSpins.userId,userId)).orderBy(desc(rouletteSpins.createdAt)).limit(1);
  const nextAt = last ? new Date(last.createdAt.getTime()+SPIN_INTERVAL_MS).toISOString() : null;
  return {last:last ? {kind:last.kind,value:last.value,createdAt:last.createdAt.toISOString()} : null,nextAt,discount:await activeRouletteDiscount(userId)};
}
