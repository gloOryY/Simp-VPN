import { getSessionUser } from "@/lib/session";
import { activeDiscount } from "@/lib/discounts";
import { discountPrice } from "@/lib/roulette-prizes";
import { isDemoAuthEnabled } from "@/lib/demo-auth";
import { isDemoGatewayEnabled } from "@/lib/gateway";
import { jsonError, noStoreHeaders } from "@/lib/http";
import { listActivePlans } from "@/lib/plans";
import { checkRateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const limit = checkRateLimit(request, "plans", 60, 60_000);
  if (!limit.allowed) {
    return jsonError(429, "rate_limited", "Слишком много запросов. Попробуйте позже.", {
      "Retry-After": String(limit.retryAfterSeconds),
    });
  }

  try {
    const catalog = await listActivePlans();
    const user = await getSessionUser();
    const discount = user && isDemoAuthEnabled() && isDemoGatewayEnabled() ? await activeDiscount(user.id) : null;
    return Response.json(
      {
        currency: "RUB",
        discount,
        plans: catalog.map((plan) => ({
          id: plan.id,
          code: plan.code,
          title: plan.title,
          durationDays: plan.durationDays,
          originalPriceKopecks: plan.priceKopecks,
          priceKopecks: discount ? discountPrice(plan.priceKopecks, discount.percent) : plan.priceKopecks,
        })),
      },
      { headers: noStoreHeaders() },
    );
  } catch {
    return jsonError(503, "catalog_unavailable", "Не удалось загрузить тарифы. Попробуйте ещё раз.");
  }
}
