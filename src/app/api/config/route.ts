import { isDemoAuthEnabled } from "@/lib/demo-auth";
import { demoGateway } from "@/lib/gateway";
import { noStoreHeaders } from "@/lib/http";
import { getBotToken, miniAppUrl } from "@/lib/telegram";

export const dynamic = "force-dynamic";

export async function GET() {
  const health = await demoGateway.getHealth();
  return Response.json(
    {
      product: "NightLink",
      environment: "demo",
      demoAuthEnabled: isDemoAuthEnabled(),
      demoPaymentsEnabled: isDemoAuthEnabled(),
      telegramAuthEnabled: Boolean(getBotToken()),
      miniAppUrl: getBotToken() ? miniAppUrl() : null,
      liveConnectivity: false,
      health,
    },
    { headers: noStoreHeaders() },
  );
}
