import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { orders, outboxJobs } from "@/db/schema";
import { jsonError, noStoreHeaders } from "@/lib/http";
import { requireUser } from "@/lib/route-auth";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.user) return auth.response;
  const { id } = await context.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return jsonError(404, "order_not_found", "Заказ не найден.");

  try {
    const [order] = await db
      .select()
      .from(orders)
      .where(and(eq(orders.id, id), eq(orders.userId, auth.user.id)))
      .limit(1);
    if (!order) return jsonError(404, "order_not_found", "Заказ не найден.");

    const [job] = await db
      .select({ status: outboxJobs.status, lastError: outboxJobs.lastError })
      .from(outboxJobs)
      .where(and(eq(outboxJobs.orderId, order.id), eq(outboxJobs.userId, auth.user.id)))
      .limit(1);

    return Response.json(
      {
        order: {
          id: order.id,
          reference: order.reference,
          status: order.status,
          plan: {
            code: order.planCodeSnapshot,
            title: order.planTitleSnapshot,
            durationDays: order.durationDaysSnapshot,
          },
          priceKopecks: order.currency === "RUB" ? order.priceKopecksSnapshot : null,
    legacyPriceStars: order.currency === "XTR" ? order.legacyPriceStarsSnapshot : null,
          currency: order.currency,
          createdAt: order.createdAt.toISOString(),
          paidAt: order.paidAt?.toISOString() ?? null,
          completedAt: order.completedAt?.toISOString() ?? null,
          provisioning: job ? { status: job.status, error: job.lastError } : null,
        },
      },
      { headers: noStoreHeaders({ "X-NightLink-Demo": "true" }) },
    );
  } catch {
    return jsonError(503, "order_unavailable", "Не удалось загрузить заказ.");
  }
}
