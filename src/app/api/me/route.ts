import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { orders } from "@/db/schema";
import { requireDemoUser } from "@/lib/route-auth";
import { getSubscriptionSnapshot } from "@/lib/subscriptions";
import { jsonError, noStoreHeaders } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = await requireDemoUser();
  if (!auth.user) return auth.response;

  try {
    const subscription = await getSubscriptionSnapshot(auth.user.id, new URL(request.url).origin);
    const [latestOrder] = await db
      .select({ id: orders.id, reference: orders.reference, status: orders.status })
      .from(orders)
      .where(eq(orders.userId, auth.user.id))
      .orderBy(desc(orders.createdAt))
      .limit(1);
    const [retryOrder] = await db
      .select({ id: orders.id, reference: orders.reference, status: orders.status })
      .from(orders)
      .where(and(eq(orders.userId, auth.user.id), eq(orders.status, "provisioning_failed")))
      .orderBy(desc(orders.createdAt))
      .limit(1);
    return Response.json(
      { user: { displayName: auth.user.displayName }, subscription, lastOrder: latestOrder ?? null, retryOrder: retryOrder ?? null },
      { headers: noStoreHeaders({ "X-NightLink-Demo": "true" }) },
    );
  } catch {
    return jsonError(503, "account_unavailable", "Не удалось загрузить данные подписки.");
  }
}
