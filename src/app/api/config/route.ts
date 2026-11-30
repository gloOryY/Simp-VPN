import { isDemoAuthEnabled } from "@/lib/demo-auth";
import { demoGateway } from "@/lib/gateway";
import { noStoreHeaders } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET() {
  const health = await demoGateway.getHealth();
  return Response.json(
    {
      product: "NightLink",
      environment: "demo",
      demoAuthEnabled: isDemoAuthEnabled(),
      demoPaymentsEnabled: isDemoAuthEnabled(),
      liveConnectivity: false,
      health,
    },
    { headers: noStoreHeaders() },
  );
}
