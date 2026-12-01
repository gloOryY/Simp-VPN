import { randomInt } from "node:crypto";
import { desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { balanceAccounts, balanceTransactions, rouletteSpins, users, botDeliveries } from "@/db/schema";
import { isDemoAuthEnabled } from "@/lib/demo-auth";
import { isDemoGatewayEnabled } from "@/lib/gateway";
import { isSameOrigin } from "@/lib/admin-access";
import { jsonError, noStoreHeaders } from "@/lib/http";
import { checkRateLimit } from "@/lib/rate-limit";
import { requireUser } from "@/lib/route-auth";
import { DISCOUNT_DURATION_MS, prizeForTicket, ROULETTE_PRIZES, SPIN_INTERVAL_MS, TOTAL_WEIGHT } from "@/lib/roulette-prizes";
import { rouletteStatus } from "@/lib/roulette-store";

export const dynamic = "force-dynamic";
const enabled = () => isDemoAuthEnabled() && isDemoGatewayEnabled();
export async function GET() {
  if (!enabled()) return jsonError(403,"demo_disabled","Рулетка доступна только в демо-режиме.");
  const auth = await requireUser(); if (!auth.user) return auth.response;
  try { return Response.json({...await rouletteStatus(auth.user.id), prizes:ROULETTE_PRIZES, demo:true},{headers:noStoreHeaders()}); }
  catch { return jsonError(503,"roulette_unavailable","Не удалось загрузить рулетку."); }
}
export async function POST(request: Request) {
  if (!enabled()) return jsonError(403,"demo_disabled","Рулетка доступна только в демо-режиме.");
  const auth=await requireUser(); if(!auth.user) return auth.response;
  if (!isSameOrigin(request)) return jsonError(403,"origin_forbidden","Недопустимый источник запроса.");
  if (!checkRateLimit(request,`roulette:${auth.user.id}`,10,60_000).allowed) return jsonError(429,"rate_limited","Слишком много попыток.");
  try {
    const result=await db.transaction(async tx=>{
      // Per-user row lock serializes simultaneous requests, including the first spin.
      await tx.select({id:users.id}).from(users).where(eq(users.id,auth.user!.id)).for("update");
      const [last]=await tx.select().from(rouletteSpins).where(eq(rouletteSpins.userId,auth.user!.id)).orderBy(desc(rouletteSpins.createdAt)).limit(1);
      const now=new Date();
      if(last && now.getTime()<last.createdAt.getTime()+SPIN_INTERVAL_MS) return null;
      const prize=prizeForTicket(randomInt(TOTAL_WEIGHT));
      const expires=prize.kind === "discount" ? new Date(now.getTime()+DISCOUNT_DURATION_MS) : null;
      const [spin]=await tx.insert(rouletteSpins).values({userId:auth.user!.id,kind:prize.kind,value:prize.value,createdAt:now,discountExpiresAt:expires}).returning();
      if (auth.user!.telegramId) await tx.insert(botDeliveries).values({key:`roulette:${spin.id}`,telegramId:auth.user!.telegramId,kind:"roulette",spinId:spin.id,availableAt:new Date(now.getTime()+SPIN_INTERVAL_MS)}).onConflictDoNothing();
      if(prize.kind === "cash") {
        const amount=prize.value*100;
        await tx.insert(balanceAccounts).values({userId:auth.user!.id,amountKopecks:amount}).onConflictDoUpdate({target:balanceAccounts.userId,set:{amountKopecks:sql`${balanceAccounts.amountKopecks} + ${amount}`,updatedAt:now}});
        await tx.insert(balanceTransactions).values({userId:auth.user!.id,type:"promo",status:"succeeded",amountKopecks:amount,provider:"demo",reference:`roulette:${spin.id}`,description:"Демо-приз рулетки"});
      }
      return {kind:spin.kind,value:spin.value,createdAt:spin.createdAt.toISOString()};
    });
    if (!result) return jsonError(409,"already_spun","Следующая прокрутка доступна через 24 часа после предыдущей.");
    return Response.json({result,...await rouletteStatus(auth.user.id),demo:true},{headers:noStoreHeaders()});
  } catch { return jsonError(503,"roulette_unavailable","Не удалось выполнить прокрутку."); }
}
