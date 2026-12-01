import { randomUUID } from "node:crypto";
import { and, eq, isNull, lte, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { auditEvents, providerSubscriptions } from "@/db/schema";
import { decryptUpstream, encryptUpstream } from "@/lib/upstream";
import { fetchProviderSubscription } from "@/lib/provider-fetch";

const REFRESH_MS = 24 * 60 * 60_000;
const RETRY_MS = 60 * 60_000;
const LEASE_MS = 60_000;
const SAFE_ERRORS = new Set(["invalid_url", "blocked_address", "timeout", "unsupported_encoding", "too_large", "too_many_configs", "no_supported_configs", "unsupported_format", "redirect_limit", "http_error"]);

/** Lease claims bound concurrent refreshes. A stale worker cannot overwrite a newer result. */
export async function refreshProvider(id?: string, actorId?: string): Promise<boolean> {
  const now = new Date(); const token = randomUUID();
  const candidate = id ? [{id}] : await db.select({id:providerSubscriptions.id}).from(providerSubscriptions)
    .where(and(lte(providerSubscriptions.nextRefreshAt, now), or(isNull(providerSubscriptions.leaseUntil), lte(providerSubscriptions.leaseUntil, now))))
    .orderBy(providerSubscriptions.nextRefreshAt).limit(1);
  if (!candidate.length) return false;
  const [claimed] = await db.update(providerSubscriptions).set({leaseToken:token, leaseUntil:new Date(now.getTime()+LEASE_MS),lastAttemptAt:now})
    .where(and(eq(providerSubscriptions.id,candidate[0].id), or(isNull(providerSubscriptions.leaseUntil),lte(providerSubscriptions.leaseUntil,now)), ...(id ? [] : [lte(providerSubscriptions.nextRefreshAt,now)]))).returning();
  if (!claimed) return false;
  let result: Awaited<ReturnType<typeof fetchProviderSubscription>> | undefined; let error: string | null = null;
  try { result = await fetchProviderSubscription(decryptUpstream(claimed.encryptedUrl)); }
  catch (e) { const code = e instanceof Error ? e.message : ""; error = SAFE_ERRORS.has(code) ? code : "fetch_failed"; }
  const finished = new Date();
  await db.transaction(async tx => {
    const [updated] = await tx.update(providerSubscriptions).set(result ? {
      encryptedConfigs:encryptUpstream(JSON.stringify(result.configs)), configCount:result.configs.length, metadata:result.metadata,
      lastSuccessAt:finished, lastError:null, nextRefreshAt:new Date(finished.getTime()+REFRESH_MS),leaseUntil:null,leaseToken:null,
    } : {lastError:error, nextRefreshAt:new Date(finished.getTime()+RETRY_MS),leaseUntil:null,leaseToken:null})
      .where(and(eq(providerSubscriptions.id,claimed.id),eq(providerSubscriptions.leaseToken,token))).returning({id:providerSubscriptions.id});
    if (updated) await tx.insert(auditEvents).values({userId:actorId ?? claimed.createdBy,actor:actorId ? "admin" : "system",eventType:result ? "provider_refresh_succeeded" : "provider_refresh_failed",reference:claimed.id,details:result ? {count:result.configs.length,types:[...new Set(result.types)]} : {error}});
  });
  return true;
}

export const providerSafeFields = {
  id:providerSubscriptions.id,label:providerSubscriptions.label,createdAt:providerSubscriptions.createdAt,
  lastAttemptAt:providerSubscriptions.lastAttemptAt,lastSuccessAt:providerSubscriptions.lastSuccessAt,
  lastError:providerSubscriptions.lastError,configCount:providerSubscriptions.configCount,
  metadata:providerSubscriptions.metadata,nextRefreshAt:providerSubscriptions.nextRefreshAt,
  refreshing:sql<boolean>`${providerSubscriptions.leaseUntil} > now()`,
};
