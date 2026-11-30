import { isDemoAuthEnabled } from "@/lib/demo-auth";
import { demoGateway, isDemoGatewayEnabled } from "@/lib/gateway";
import { noStoreHeaders } from "@/lib/http";
import { getBotToken, miniAppUrl } from "@/lib/telegram";

export const dynamic = "force-dynamic";

export async function GET() {
  const health = await demoGateway.getHealth();
  return Response.json(
    {
      product: "Simpsons VPN",
      environment: "demo",
      demoAuthEnabled: isDemoAuthEnabled(),
      demoPaymentsEnabled: isDemoAuthEnabled() && isDemoGatewayEnabled(),
      telegramAuthEnabled: Boolean(getBotToken()),
      miniAppUrl: getBotToken() ? miniAppUrl() : null,
      liveConnectivity: false,
      supportTelegramUrl: /^https:\/\/t\.me\/[A-Za-z0-9_]{5,32}$/.test(process.env.SUPPORT_TELEGRAM_URL ?? "") ? process.env.SUPPORT_TELEGRAM_URL : null,
      supportEmail: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(process.env.SUPPORT_EMAIL ?? "") ? process.env.SUPPORT_EMAIL : null,
      health,
    },
    { headers: noStoreHeaders() },
  );
}
