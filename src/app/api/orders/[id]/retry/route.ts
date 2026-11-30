import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { orders, outboxJobs } from "@/db/schema";
import { jsonError, noStoreHeaders } from "@/lib/http";
import { retryOutboxJob } from "@/lib/subscriptions";
import { isDemoAuthEnabled } from "@/lib/demo-auth";
import { isDemoGatewayEnabled } from "@/lib/gateway";
import { requireUser } from "@/lib/route-auth";

export const dynamic = "force-dynamic";

export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  if (!isDemoAuthEnabled() || !isDemoGatewayEnabled()) return jsonError(403, "demo_disabled", "Демо-симуляция отключена.");
  const auth = await requireUser();
  if (!auth.user) return auth.response;
  const { id } = await context.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return jsonError(404, "order_not_found", "Заказ не найден.");

  try {
    const [order] = await db
      .select({ id: orders.id })
      .from(orders)
      .where(and(eq(orders.id, id), eq(orders.userId, auth.user.id)))
      .limit(1);
    if (!order) return jsonError(404, "order_not_found", "Заказ не найден.");

    const [job] = await db
      .select({ id: outboxJobs.id, status: outboxJobs.status })
      .from(outboxJobs)
      .where(and(eq(outboxJobs.orderId, id), eq(outboxJobs.userId, auth.user.id)))
      .limit(1);
    if (!job) return jsonError(409, "provisioning_job_missing", "Не найдено задание выдачи доступа.");

    const updated = await retryOutboxJob(job.id, auth.user.id);
    if (!updated) return jsonError(409, "retry_not_available", "Повторная выдача сейчас недоступна.");
    const [latest] = await db.select().from(outboxJobs).where(eq(outboxJobs.id, job.id)).limit(1);
    return Response.json(
      { status: latest?.status ?? updated.status, demo: true },
      { headers: noStoreHeaders({ "X-NightLink-Demo": "true" }) },
    );
  } catch {
    return jsonError(503, "retry_failed", "Не удалось повторить выдачу. Попробуйте позже.");
  }
}
