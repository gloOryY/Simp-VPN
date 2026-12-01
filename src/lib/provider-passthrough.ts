import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { providerSubscriptions, subscriptionUrls, users } from "@/db/schema";
import { isAdminTelegramId } from "@/lib/admin-identity";
import { isDemoAuthEnabled } from "@/lib/demo-auth";
import { isDemoGatewayEnabled } from "@/lib/gateway";
import { decryptUpstream, parseUpstream } from "@/lib/upstream";

/** Test-only raw provider credentials escape to the client; never for real customers. */
export function isProviderPassthroughEnabled(): boolean {
  return process.env.NODE_ENV !== "production" && process.env.DEMO_AUTH_ENABLED === "true" && isDemoAuthEnabled() && isDemoGatewayEnabled() && process.env.PROVIDER_PASSTHROUGH_TEST === "true";
}
export function makeTestProfile(configs: string[]): string {
  const lines = configs.map((raw,index)=>{
    const parsed=parseUpstream(raw);if(!parsed.ok)throw new Error("invalid_snapshot");
    const url=new URL(raw);url.hash=`Simp-VPN%20Test%20${index+1}`;return url.toString();
  });
  if(!lines.length)throw new Error("empty_snapshot");
  // The body parameters are documented by Happ, but are not device-verified.
  return ["#profile-title: Simp-VPN Test", "#announce: TEST ONLY - upstream credentials are exposed", ...lines, ""].join("\n");
}
export async function getAdminTestProfile(tokenHash:string):Promise<string|null> {
  if(!isProviderPassthroughEnabled())return null;
  const id=process.env.PROVIDER_PASSTHROUGH_SOURCE_ID;
  if(!id || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))return null;
  const [owner]=await db.select({telegramId:users.telegramId}).from(subscriptionUrls).innerJoin(users,eq(users.id,subscriptionUrls.userId)).where(eq(subscriptionUrls.tokenHash,tokenHash)).limit(1);
  if(!owner || !isAdminTelegramId(owner.telegramId))return null;
  const [source]=await db.select({encryptedConfigs:providerSubscriptions.encryptedConfigs,lastSuccessAt:providerSubscriptions.lastSuccessAt,lastError:providerSubscriptions.lastError}).from(providerSubscriptions).where(and(eq(providerSubscriptions.id,id))).limit(1);
  if(!source?.encryptedConfigs || !source.lastSuccessAt || source.lastError) return null;
  const configs:unknown=JSON.parse(decryptUpstream(source.encryptedConfigs));
  if(!Array.isArray(configs) || configs.length>1000 || !configs.every(x=>typeof x==="string"))throw new Error("invalid_snapshot");
  return makeTestProfile(configs);
}
