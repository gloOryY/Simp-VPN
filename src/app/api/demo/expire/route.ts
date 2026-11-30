import { requireDemoUser } from "@/lib/route-auth";
import { jsonError, noStoreHeaders } from "@/lib/http";
import { checkRateLimit } from "@/lib/rate-limit";
import { expireDemoSubscriptionNow, getSubscriptionSnapshot } from "@/lib/subscriptions";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const auth = await requireDemoUser();
  if (!auth.user) return auth.response;
  const limit = checkRateLimit(request, `demo-expire:${auth.user.id}`, 2, 60_000);
  if (!limit.allowed) return jsonError(429, "rate_limited", "Попробуйте позже.");

  try {
    await expireDemoSubscriptionNow(auth.user.id);
    const subscription = await getSubscriptionSnapshot(auth.user.id, new URL(request.url).origin);
    return Response.json({ subscription, demo: true }, { headers: noStoreHeaders({ "X-NightLink-Demo": "true" }) });
  } catch {
    return jsonError(503, "expiry_simulation_failed", "Не удалось завершить демо-доступ.");
  }
}
