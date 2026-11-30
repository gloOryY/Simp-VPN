import { requireDemoUser } from "@/lib/route-auth";
import { jsonError, noStoreHeaders } from "@/lib/http";
import { checkRateLimit } from "@/lib/rate-limit";
import { rotateSubscriptionUrl } from "@/lib/subscriptions";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const auth = await requireDemoUser();
  if (!auth.user) return auth.response;
  const limit = checkRateLimit(request, `rotate:${auth.user.id}`, 3, 60_000);
  if (!limit.allowed) return jsonError(429, "rate_limited", "Ссылку можно менять не чаще одного раза в минуту.");

  try {
    const result = await rotateSubscriptionUrl(auth.user.id, new URL(request.url).origin);
    if (!result) return jsonError(409, "subscription_not_ready", "Ссылка появится после завершения выдачи доступа.");
    return Response.json(result, { headers: noStoreHeaders({ "X-NightLink-Demo": "true" }) });
  } catch {
    return jsonError(503, "rotation_failed", "Не удалось обновить ссылку. Попробуйте ещё раз.");
  }
}
