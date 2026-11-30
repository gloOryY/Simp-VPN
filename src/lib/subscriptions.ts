import { and, eq, inArray, lte, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  auditEvents,
  entitlements,
  gatewayCredentials,
  gatewayHealth,
  orders,
  outboxJobs,
  plans,
  subscriptionUrls,
} from "@/db/schema";
import { isEntitlementExpired } from "@/lib/domain";
import { demoGateway } from "@/lib/gateway";
import { processOutboxJob } from "@/lib/provisioning";
import {
  createSubscriptionToken,
  decryptSubscriptionToken,
  encryptSubscriptionToken,
  hashSubscriptionToken,
  subscriptionUrl,
} from "@/lib/subscription-tokens";

export async function scheduleExpiryIfDue(userId: string) {
  let revokeJobId: string | null = null;
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${userId}, 0))`);
    const [entitlement] = await tx
      .select()
      .from(entitlements)
      .where(eq(entitlements.userId, userId))
      .limit(1)
      .for("update");
    if (!entitlement || !isEntitlementExpired(entitlement.expiresAt) || entitlement.status === "revoked") return;

    const now = new Date();
    if (entitlement.status !== "expired") {
      await tx
        .update(entitlements)
        .set({ status: "expired", updatedAt: now })
        .where(eq(entitlements.id, entitlement.id));
      await tx.insert(auditEvents).values({
        userId,
        actor: "system",
        eventType: "entitlement_expired",
        reference: `expiry:${entitlement.id}`,
        details: { expiresAt: entitlement.expiresAt.toISOString() },
      });
    }

    const idempotencyKey = `revoke:${entitlement.id}:${entitlement.expiresAt.toISOString()}`;
    const [inserted] = await tx
      .insert(outboxJobs)
      .values({
        type: "revoke_client",
        status: "pending",
        idempotencyKey,
        userId,
        entitlementId: entitlement.id,
        payload: { expectedExpiresAt: entitlement.expiresAt.toISOString() },
        availableAt: now,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing({ target: outboxJobs.idempotencyKey })
      .returning({ id: outboxJobs.id });
    if (inserted) {
      revokeJobId = inserted.id;
    } else {
      const [existing] = await tx
        .select({ id: outboxJobs.id, status: outboxJobs.status })
        .from(outboxJobs)
        .where(eq(outboxJobs.idempotencyKey, idempotencyKey))
        .limit(1);
      if (existing && ["pending", "retry", "running"].includes(existing.status)) revokeJobId = existing.id;
    }
  });

  if (revokeJobId) await processOutboxJob(revokeJobId);
}

export async function reconcileDueEntitlements() {
  const due = await db
    .select({ userId: entitlements.userId })
    .from(entitlements)
    .where(
      and(
        inArray(entitlements.status, ["active", "provisioning", "support_required"]),
        lte(entitlements.expiresAt, new Date()),
      ),
    )
    .limit(100);
  for (const row of due) await scheduleExpiryIfDue(row.userId);
}

export async function retryOutboxJob(jobId: string, userId: string) {
  const [job] = await db
    .select()
    .from(outboxJobs)
    .where(and(eq(outboxJobs.id, jobId), eq(outboxJobs.userId, userId)))
    .limit(1);
  if (!job || job.type !== "ensure_client" || job.status !== "failed" || !job.entitlementId) return null;

  const now = new Date();
  let retryAllowed = false;
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${userId}, 0))`);
    const [entitlement] = await tx
      .select()
      .from(entitlements)
      .where(eq(entitlements.id, job.entitlementId!))
      .limit(1)
      .for("update");
    if (!entitlement || isEntitlementExpired(entitlement.expiresAt, now)) return;

    retryAllowed = true;
    await tx
      .update(outboxJobs)
      .set({
        status: "pending",
        availableAt: now,
        lockedAt: null,
        lastError: null,
        payload: { simulateFailure: false },
        updatedAt: now,
      })
      .where(eq(outboxJobs.id, jobId));
    await tx
      .update(orders)
      .set({ status: "provisioning", updatedAt: now })
      .where(eq(orders.id, job.orderId ?? ""));
    await tx
      .update(entitlements)
      .set({ status: "provisioning", updatedAt: now })
      .where(eq(entitlements.id, job.entitlementId!));
    await tx.insert(auditEvents).values({
      userId,
      orderId: job.orderId,
      actor: "demo-user",
      eventType: "provisioning_retry_requested",
      reference: job.idempotencyKey,
      details: { retryCount: job.attempts },
    });
  });

  if (!retryAllowed) return null;
  await processOutboxJob(jobId);
  const [updated] = await db.select().from(outboxJobs).where(eq(outboxJobs.id, jobId)).limit(1);
  return updated ?? null;
}

export async function getSubscriptionSnapshot(userId: string, requestOrigin?: string) {
  await scheduleExpiryIfDue(userId);
  const [row] = await db
    .select({
      entitlement: entitlements,
      planTitle: plans.title,
      planDurationDays: plans.durationDays,
      credential: gatewayCredentials,
      url: subscriptionUrls,
    })
    .from(entitlements)
    .innerJoin(plans, eq(entitlements.planId, plans.id))
    .leftJoin(gatewayCredentials, eq(gatewayCredentials.userId, entitlements.userId))
    .leftJoin(subscriptionUrls, eq(subscriptionUrls.userId, entitlements.userId))
    .where(eq(entitlements.userId, userId))
    .limit(1);

  const fallbackHealth = await demoGateway.getHealth();
  const checks = await db.select().from(gatewayHealth);
  const checkMap = new Map(checks.map((check) => [check.component, { state: check.state, note: check.note }]));
  const health = {
    ingress: checkMap.get("ingress") ?? fallbackHealth.ingress,
    upstream: checkMap.get("upstream") ?? fallbackHealth.upstream,
  };

  if (!row) {
    return {
      status: "none" as const,
      plan: null,
      startsAt: null,
      expiresAt: null,
      profileUrl: null,
      credentialState: null,
      health,
      demo: true,
    };
  }

  const ent = row.entitlement;
  const expired = isEntitlementExpired(ent.expiresAt);
  const status = expired || ent.status === "expired"
    ? "expired"
    : ent.status === "provisioning"
      ? "provisioning"
      : ent.status === "support_required" || ent.status === "revoked" || row.credential?.observedState !== "active"
        ? "support_required"
        : "active";
  const profileToken = row.url ? decryptSubscriptionToken(row.url.encryptedToken) : null;

  return {
    status,
    plan: { title: row.planTitle, durationDays: row.planDurationDays },
    startsAt: ent.startsAt.toISOString(),
    expiresAt: ent.expiresAt.toISOString(),
    profileUrl: profileToken ? subscriptionUrl(profileToken, requestOrigin) : null,
    credentialState: row.credential?.observedState ?? null,
    health,
    demo: true,
  };
}

export async function rotateSubscriptionUrl(userId: string, requestOrigin?: string) {
  const snapshot = await getSubscriptionSnapshot(userId, requestOrigin);
  if (snapshot.status === "none" || snapshot.status === "provisioning") return null;

  let rotatedToken: string | null = null;
  const now = new Date();
  await db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(subscriptionUrls)
      .where(eq(subscriptionUrls.userId, userId))
      .limit(1)
      .for("update");
    if (!current) return;

    rotatedToken = createSubscriptionToken();
    await tx
      .update(subscriptionUrls)
      .set({
        tokenHash: hashSubscriptionToken(rotatedToken),
        encryptedToken: encryptSubscriptionToken(rotatedToken),
        rotatedAt: now,
      })
      .where(eq(subscriptionUrls.id, current.id));
    await tx.insert(auditEvents).values({
      userId,
      actor: "demo-user",
      eventType: "subscription_url_rotated",
      reference: "customer_request",
      details: { rotatedAt: now.toISOString() },
    });
  });
  return rotatedToken ? { profileUrl: subscriptionUrl(rotatedToken, requestOrigin) } : null;
}

export async function publicDemoProfile(tokenHash: string) {
  const [row] = await db
    .select({ entitlement: entitlements, url: subscriptionUrls })
    .from(subscriptionUrls)
    .innerJoin(entitlements, eq(subscriptionUrls.userId, entitlements.userId))
    .where(eq(subscriptionUrls.tokenHash, tokenHash))
    .limit(1);
  if (!row) return { status: "not_found" as const };

  const now = new Date();
  await db
    .update(subscriptionUrls)
    .set({ lastAccessedAt: now })
    .where(eq(subscriptionUrls.id, row.url.id));

  if (row.entitlement.status !== "active" || isEntitlementExpired(row.entitlement.expiresAt, now)) {
    return { status: "inactive" as const, expiresAt: row.entitlement.expiresAt };
  }
  return { status: "demo" as const, expiresAt: row.entitlement.expiresAt };
}

export async function expireDemoSubscriptionNow(userId: string) {
  const now = new Date();
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${userId}, 0))`);
    const [entitlement] = await tx
      .select()
      .from(entitlements)
      .where(eq(entitlements.userId, userId))
      .limit(1)
      .for("update");
    if (!entitlement) return;

    await tx
      .update(entitlements)
      .set({ expiresAt: now, status: "expired", updatedAt: now })
      .where(eq(entitlements.id, entitlement.id));
    await tx.insert(auditEvents).values({
      userId,
      actor: "demo-user",
      eventType: "demo_expiry_triggered",
      reference: `demo-expiry:${entitlement.id}:${now.toISOString()}`,
      details: { at: now.toISOString() },
    });
  });
  await scheduleExpiryIfDue(userId);
}
