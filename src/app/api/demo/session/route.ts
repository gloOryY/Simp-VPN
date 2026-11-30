import { createOrResumeDemoSession, isDemoAuthEnabled } from "@/lib/demo-auth";
import { jsonError, noStoreHeaders } from "@/lib/http";
import { checkRateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  if (!isDemoAuthEnabled()) {
    return jsonError(404, "demo_auth_disabled", "Демо-вход доступен только в локальном окружении.");
  }
  const limit = checkRateLimit(request, "demo-session", 10, 60_000);
  if (!limit.allowed) {
    return jsonError(429, "rate_limited", "Слишком много попыток. Попробуйте позже.", {
      "Retry-After": String(limit.retryAfterSeconds),
    });
  }

  try {
    const user = await createOrResumeDemoSession();
    if (!user) return jsonError(404, "demo_auth_disabled", "Демо-вход отключён.");
    return Response.json(
      { user: { displayName: user.displayName }, demo: true },
      { headers: noStoreHeaders({ "X-NightLink-Demo": "true" }) },
    );
  } catch {
    return jsonError(503, "session_unavailable", "Не удалось открыть демо-сессию.");
  }
}
