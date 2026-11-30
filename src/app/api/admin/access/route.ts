import { requireAdmin } from "@/lib/admin-access";
import { noStoreHeaders } from "@/lib/http";
export const dynamic = "force-dynamic";
export async function GET() {
  const auth = await requireAdmin(); if (!auth.user) return auth.response;
  return Response.json({admin:true},{headers:noStoreHeaders()});
}
