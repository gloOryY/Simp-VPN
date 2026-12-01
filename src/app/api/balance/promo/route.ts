import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { balanceAccounts, balanceTransactions, promoCodes, promoRedemptions, discountPromoCodes, discountPromoRedemptions } from "@/db/schema";
import { isSameOrigin } from "@/lib/admin-access";
import { isDemoGatewayEnabled } from "@/lib/gateway";
import { isDemoAuthEnabled } from "@/lib/demo-auth";
import { jsonError, noStoreHeaders, readJsonObject } from "@/lib/http";
import { checkRateLimit } from "@/lib/rate-limit";
import { requireUser } from "@/lib/route-auth";
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  if (!isDemoAuthEnabled()) return jsonError(403,"demo_disabled","Демо-промокоды отключены.");
  const auth = await requireUser(); if (!auth.user) return auth.response;
  if (!checkRateLimit(request,`promo:${auth.user.id}`,10,60000).allowed) return jsonError(429,"rate_limited","Слишком много попыток.");
  const body = await readJsonObject(request); const code = typeof body?.code === "string" ? body.code.trim().toUpperCase() : "";
  if (!/^[A-Z0-9_-]{3,40}$/.test(code)) return jsonError(400,"invalid_promo","Некорректный промокод.");
  try {
    const [discountPromo] = await db.select({id:discountPromoCodes.id}).from(discountPromoCodes).where(eq(discountPromoCodes.code,code));
    if (discountPromo) {
      if (!isDemoGatewayEnabled()) return jsonError(403,"demo_disabled","Скидки доступны только в демо-режиме.");
      if (!isSameOrigin(request)) return jsonError(403,"origin_forbidden","Недопустимый источник запроса.");
      const discount = await db.transaction(async tx => {
        const [promo] = await tx.select().from(discountPromoCodes).where(eq(discountPromoCodes.id,discountPromo.id)).for("update");
        if (!promo || promo.expiresAt <= new Date() || promo.usedCount >= promo.maxUses) return null;
        const [redemption] = await tx.insert(discountPromoRedemptions).values({promoId:promo.id,userId:auth.user!.id}).onConflictDoNothing().returning();
        if (!redemption) return null;
        await tx.update(discountPromoCodes).set({usedCount:sql`${discountPromoCodes.usedCount}+1`}).where(eq(discountPromoCodes.id,promo.id));
        return {percent:promo.percent,expiresAt:promo.expiresAt.toISOString()};
      });
      return discount ? Response.json({ok:true,kind:"discount",discount,demo:true},{headers:noStoreHeaders()}) : jsonError(409,"promo_unavailable","Промокод недействителен, закончился или уже использован.");
    }
    const result = await db.transaction(async tx => {
      const [promo] = await tx.select().from(promoCodes).where(and(eq(promoCodes.code,code),eq(promoCodes.isActive,true))).for("update");
      if (!promo || promo.bonusKopecks <= 0 || (promo.expiresAt && promo.expiresAt <= new Date()) || (promo.maxUses !== null && promo.usedCount >= promo.maxUses)) return false;
      const [redeemed] = await tx.insert(promoRedemptions).values({promoId:promo.id,userId:auth.user!.id,amountKopecks:promo.bonusKopecks}).onConflictDoNothing().returning();
      if (!redeemed) return false;
      await tx.update(promoCodes).set({usedCount:sql`${promoCodes.usedCount}+1`}).where(eq(promoCodes.id,promo.id));
      await tx.insert(balanceAccounts).values({userId:auth.user!.id,amountKopecks:promo.bonusKopecks}).onConflictDoUpdate({target:balanceAccounts.userId,set:{amountKopecks:sql`${balanceAccounts.amountKopecks}+${promo.bonusKopecks}`,updatedAt:new Date()}});
      await tx.insert(balanceTransactions).values({userId:auth.user!.id,type:"promo",status:"succeeded",amountKopecks:promo.bonusKopecks,provider:"demo",reference:`promo:${redeemed.id}`,description:`Промокод ${code}`});
      return true;
    });
    return result ? Response.json({ok:true,demo:true},{headers:noStoreHeaders()}) : jsonError(409,"promo_unavailable","Промокод недействителен или уже использован.");
  } catch { return jsonError(503,"promo_unavailable","Не удалось применить промокод."); }
}
