import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { auditEvents, discountPromoCodes, promoCodes } from "@/db/schema";
import { isSameOrigin, requireAdmin } from "@/lib/admin-access";
import { isDemoAuthEnabled } from "@/lib/demo-auth";
import { isDemoGatewayEnabled } from "@/lib/gateway";
import { jsonError, noStoreHeaders, readJsonObject } from "@/lib/http";
import { checkRateLimit } from "@/lib/rate-limit";
export const dynamic = "force-dynamic";
export async function GET() {
  const auth=await requireAdmin(); if(!auth.user) return auth.response;
  try { const promos=await db.select().from(discountPromoCodes).orderBy(desc(discountPromoCodes.createdAt)).limit(200);return Response.json({promos,demo:true},{headers:noStoreHeaders()}); }
  catch { return jsonError(503,"promo_unavailable","Не удалось загрузить промокоды."); }
}
export async function POST(request:Request) {
  const auth=await requireAdmin(); if(!auth.user) return auth.response;
  if(!isDemoAuthEnabled()||!isDemoGatewayEnabled()) return jsonError(403,"demo_disabled","Создание промокодов доступно только в демо-режиме.");
  if(!isSameOrigin(request)) return jsonError(403,"origin_forbidden","Недопустимый источник запроса.");
  if(!checkRateLimit(request,`admin-promo:${auth.user.id}`,20,60000).allowed) return jsonError(429,"rate_limited","Слишком много запросов.");
  const b=await readJsonObject(request);const code=typeof b?.code === "string" ? b.code.trim().toUpperCase() : "";
  const percent=b?.percent,hours=b?.hours,maxUses=b?.maxUses;
  if(!/^[A-Z0-9_-]{3,40}$/.test(code) || !Number.isInteger(percent) || Number(percent)<1 || Number(percent)>99 || !Number.isInteger(hours) || Number(hours)<1 || Number(hours)>8760 || !Number.isInteger(maxUses) || Number(maxUses)<1 || Number(maxUses)>1000000) return jsonError(400,"invalid_promo","Укажите код (3–40 латинских символов), скидку 1–99%, срок 1–8760 часов и число активаций 1–1000000.");
  if(code === "WELCOME100") return jsonError(409,"promo_exists","Такой промокод зарезервирован.");
  try {
    const result=await db.transaction(async tx=>{
      const [legacy]=await tx.select({id:promoCodes.id}).from(promoCodes).where(eq(promoCodes.code,code));if(legacy) return null;
      const [promo]=await tx.insert(discountPromoCodes).values({code,percent:Number(percent),maxUses:Number(maxUses),expiresAt:new Date(Date.now()+Number(hours)*3600000),createdBy:auth.user!.id}).onConflictDoNothing({target:discountPromoCodes.code}).returning();
      if(!promo)return null;
      await tx.insert(auditEvents).values({userId:auth.user!.id,actor:"admin",eventType:"discount_promo_created",reference:promo.id,details:{code,percent:promo.percent,maxUses:promo.maxUses,expiresAt:promo.expiresAt.toISOString()}});
      return promo;
    });
    return result ? Response.json({promo:result,demo:true},{status:201,headers:noStoreHeaders()}) : jsonError(409,"promo_exists","Такой промокод уже существует.");
  }catch{return jsonError(503,"promo_unavailable","Не удалось создать промокод.");}
}
