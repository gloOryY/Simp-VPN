import { and, eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { db } from "@/db";
import { orders, plans } from "@/db/schema";
import { activeDiscount } from "@/lib/discounts";
import { discountPrice } from "@/lib/roulette-prizes";
import { isDemoAuthEnabled } from "@/lib/demo-auth";
import { isDemoGatewayEnabled } from "@/lib/gateway";
import { jsonError, noStoreHeaders, readJsonObject } from "@/lib/http";
import { checkRateLimit } from "@/lib/rate-limit";
import { requireUser } from "@/lib/route-auth";

export const dynamic = "force-dynamic";

function createOrderReference() {
  const time = Date.now().toString(36).toUpperCase();
  const suffix = randomBytes(3).toString("hex").toUpperCase();
  return `NL-${time}-${suffix}`;
}

export async function POST(request: Request) {
  const auth = await requireUser();
  if (!auth.user) return auth.response;

  const limit = checkRateLimit(request, `orders:${auth.user.id}`, 8, 60_000);
  if (!limit.allowed) return jsonError(429, "rate_limited", "Слишком много заказов. Попробуйте позже.");

  const body = await readJsonObject(request);
  const code = body?.planCode;
  if (typeof code !== "string" || code.length > 40) {
    return jsonError(400, "invalid_plan", "Выберите тариф из каталога.");
  }

  const requestKey = request.headers.get("idempotency-key")?.trim() || null;
  if (requestKey && !/^[A-Za-z0-9_-]{16,80}$/.test(requestKey)) {
    return jsonError(400, "invalid_idempotency_key", "Некорректный ключ запроса.");
  }

  try {
    if (requestKey) {
      const [existing] = await db
        .select()
        .from(orders)
        .where(and(eq(orders.userId, auth.user.id), eq(orders.requestKey, requestKey)))
        .limit(1);
      if (existing) {
        return Response.json(
          { order: toOrderResponse(existing), duplicate: true },
          { status: 200, headers: noStoreHeaders({ "X-NightLink-Demo": "true" }) },
        );
      }
    }

    const [plan] = await db
      .select()
      .from(plans)
      .where(and(eq(plans.code, code), eq(plans.isActive, true)))
      .limit(1);
    if (!plan) return jsonError(404, "plan_not_found", "Тариф больше недоступен. Обновите список тарифов.");

    const discount = isDemoAuthEnabled() && isDemoGatewayEnabled() ? await activeDiscount(auth.user.id) : null;
    const [order] = await db
      .insert(orders)
      .values({
        reference: createOrderReference(),
        userId: auth.user.id,
        planId: plan.id,
        planCodeSnapshot: plan.code,
        planTitleSnapshot: plan.title,
        durationDaysSnapshot: plan.durationDays,
        priceKopecksSnapshot: discount ? discountPrice(plan.priceKopecks, discount.percent) : plan.priceKopecks,
        discountPercent: discount?.percent ?? 0,
        discountExpiresAt: discount ? new Date(discount.expiresAt) : null,
        currency: "RUB",
        status: "pending",
        requestKey,
      })
      .returning();

    return Response.json(
      { order: toOrderResponse(order), duplicate: false },
      { status: 201, headers: noStoreHeaders({ "X-NightLink-Demo": "true" }) },
    );
  } catch {
    if (requestKey) {
      try {
        const [existing] = await db
          .select()
          .from(orders)
          .where(and(eq(orders.userId, auth.user.id), eq(orders.requestKey, requestKey)))
          .limit(1);
        if (existing) {
          return Response.json(
            { order: toOrderResponse(existing), duplicate: true },
            { status: 200, headers: noStoreHeaders({ "X-NightLink-Demo": "true" }) },
          );
        }
      } catch {
        // Do not expose database or idempotency internals to the client.
      }
    }
    return jsonError(503, "order_unavailable", "Не удалось создать заказ. Попробуйте ещё раз.");
  }
}

function toOrderResponse(order: typeof orders.$inferSelect) {
  return {
    id: order.id,
    reference: order.reference,
    status: order.status,
    plan: { code: order.planCodeSnapshot, title: order.planTitleSnapshot, durationDays: order.durationDaysSnapshot },
    priceKopecks: order.currency === "RUB" ? order.priceKopecksSnapshot : null,
    legacyPriceStars: order.currency === "XTR" ? order.legacyPriceStarsSnapshot : null,
    currency: order.currency,
    createdAt: order.createdAt.toISOString(),
    paidAt: order.paidAt?.toISOString() ?? null,
  };
}
