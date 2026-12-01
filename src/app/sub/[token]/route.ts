import { getAdminTestProfile } from "@/lib/provider-passthrough";
import { isDemoGatewayEnabled } from "@/lib/gateway";
import { hashSubscriptionToken } from "@/lib/subscription-tokens";
import { noStoreHeaders } from "@/lib/http";
import { publicDemoProfile } from "@/lib/subscriptions";
import { checkRateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function textResponse(body: string, status: number) {
  return new Response(body, {
    status,
    headers: noStoreHeaders({
      "Content-Type": "text/plain; charset=utf-8",
      "X-NightLink-Demo": "true",
    }),
  });
}

export async function GET(
  request: Request,
  context: { params: Promise<{ token: string }> },
) {
  if (!isDemoGatewayEnabled()) return textResponse("# Шлюз не настроен.\n", 503);
  const limit = checkRateLimit(request, "public-subscription", 30, 60_000);
  if (!limit.allowed) {
    return textResponse("# Simpsons VPN\n# Слишком много запросов. Попробуйте позже.\n", 429);
  }

  const { token } = await context.params;
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
    return textResponse("# Simpsons VPN\n# Подписка не найдена.\n", 404);
  }

  try {
    const result = await publicDemoProfile(hashSubscriptionToken(token));
    if (result.status === "not_found") return textResponse("# Simpsons VPN\n# Подписка не найдена.\n", 404);
    if (result.status === "inactive") {
      return textResponse(
        `# Simpsons VPN — демо-подписка\n# Доступ не активен. Срок: ${result.expiresAt.toISOString()}\n`,
        410,
      );
    }
    const testProfile = await getAdminTestProfile(hashSubscriptionToken(token));
    if (testProfile) return textResponse(testProfile, 200);
    return textResponse(
      "# Simpsons VPN — демо-профиль\n# Реальный VPN-шлюз не подключён.\n# Это проверочная ссылка; в ней нет подключаемого узла или upstream-данных.\n",
      200,
    );
  } catch {
    return textResponse("# Simpsons VPN\n# Временно не удалось загрузить подписку.\n", 503);
  }
}
