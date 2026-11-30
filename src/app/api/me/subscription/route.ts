import { requireDemoUser } from "@/lib/route-auth";
import { getSubscriptionSnapshot } from "@/lib/subscriptions";
import { jsonError, noStoreHeaders } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = await requireDemoUser();
  if (!auth.user) return auth.response;

  try {
    const subscription = await getSubscriptionSnapshot(auth.user.id, new URL(request.url).origin);
    return Response.json(subscription, { headers: noStoreHeaders({ "X-NightLink-Demo": "true" }) });
  } catch {
    return jsonError(503, "subscription_unavailable", "Не удалось загрузить подписку.");
  }
}
