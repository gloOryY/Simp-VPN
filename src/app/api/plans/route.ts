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
    return Response.json(
      {
        currency: "RUB",
        plans: catalog.map((plan) => ({
          id: plan.id,
          code: plan.code,
          title: plan.title,
          durationDays: plan.durationDays,
          priceKopecks: plan.priceKopecks,
        })),
      },
      { headers: noStoreHeaders() },
    );
  } catch {
    return jsonError(503, "catalog_unavailable", "Не удалось загрузить тарифы. Попробуйте ещё раз.");
  }
}
