import { and, eq, inArray, lte, lt, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { auditEvents, entitlements, gatewayCredentials, outboxJobs, orders, subscriptionUrls } from "@/db/schema";
import { isEntitlementExpired, shouldRevokeEntitlement } from "@/lib/domain";
import { demoGateway } from "@/lib/gateway";
import {
  createSubscriptionToken,
  encryptSubscriptionToken,
  hashSubscriptionToken,
} from "@/lib/subscription-tokens";
import { notifyProvisioningOutcome } from "@/lib/telegram-notify";

const LEASE_MS = 2 * 60 * 1000;
const MAX_AUTOMATIC_ATTEMPTS = 5;

type JobPayload = Record<string, unknown> & { simulateFailure?: boolean };

async function claimJob(jobId?: string) {
  return db.transaction(async (tx) => {
    const now = new Date();
    const staleBefore = new Date(now.getTime() - LEASE_MS);
    const query = jobId
      ? tx.select().from(outboxJobs).where(eq(outboxJobs.id, jobId)).limit(1)
      : tx
          .select()
          .from(outboxJobs)
          .where(
            and(
              inArray(outboxJobs.status, ["pending", "retry"]),
              lte(outboxJobs.availableAt, now),
            ),
          )
          .orderBy(outboxJobs.availableAt, outboxJobs.createdAt)
          .limit(1);
    const [job] = await query.for("update", { skipLocked: true });
    if (!job || job.status === "succeeded" || job.status === "failed") return null;
    if (job.status === "running" && (!job.lockedAt || job.lockedAt > staleBefore)) return null;
    if ((job.status === "pending" || job.status === "retry") && job.availableAt > now) return null;

    const [claimed] = await tx
      .update(outboxJobs)
      .set({
        status: "running",
        attempts: job.attempts + 1,
        lockedAt: now,
        updatedAt: now,
        lastError: null,
      })
      .where(eq(outboxJobs.id, job.id))
      .returning();
    return claimed ?? null;
  });
}

async function markJobFailed(job: typeof outboxJobs.$inferSelect, simulated: boolean) {
  const now = new Date();
  const permanent = simulated || job.attempts >= MAX_AUTOMATIC_ATTEMPTS;
  const nextStatus = permanent ? "failed" : "retry";  const retryDelay = Math.min(15 * 60_000, 30_000 * 2 ** Math.max(0, job.attempts - 1));

  await db.transaction(async (tx) => {
    await tx
      .update(outboxJobs)
      .set({
        status: nextStatus,
        availableAt: permanent ? now : new Date(now.getTime() + retryDelay),
        lockedAt: null,
        lastError: simulated ? "Демо-сбой выпуска доступа" : "Ошибка адаптера шлюза",
        updatedAt: now,
      })
      .where(eq(outboxJobs.id, job.id));

    if (job.type === "ensure_client" && job.entitlementId) {
      const [entitlement] = await tx
        .select()
        .from(entitlements)
        .where(eq(entitlements.id, job.entitlementId))
        .limit(1);
      if (entitlement) {
        await tx
          .update(entitlements)
          .set({
            status: isEntitlementExpired(entitlement.expiresAt, now) ? "expired" : "support_required",
            updatedAt: now,
          })
          .where(eq(entitlements.id, entitlement.id));
      }
    }

    if (job.orderId) {
      await tx
        .update(orders)
        .set({ status: "provisioning_failed", updatedAt: now })
        .where(eq(orders.id, job.orderId));
    }

    await tx.insert(auditEvents).values({
      userId: job.userId,
      orderId: job.orderId,
      actor: "demo-worker",
      eventType: "provisioning_failed",
      reference: job.idempotencyKey,
      details: { failureClass: simulated ? "demo_simulation" : "adapter_error", retryScheduled: !permanent },
    });
  });
  return permanent;
}

async function completeEnsure(job: typeof outboxJobs.$inferSelect) {
  const now = new Date();
  const payload = (job.payload ?? {}) as JobPayload;
  if (payload.simulateFailure === true) {
    const error = new Error("simulated provisioning failure");
    error.name = "NightLinkDemoProvisioningFailure";
    throw error;
  }

  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${job.userId}, 0))`);
    const [entitlement] = job.entitlementId
      ? await tx.select().from(entitlements).where(eq(entitlements.id, job.entitlementId)).limit(1).for("update")
      : [];
    if (!entitlement) throw new Error("entitlement_missing");
    if (
      entitlement.status === "expired" ||
      entitlement.status === "revoked" ||
      isEntitlementExpired(entitlement.expiresAt, now)
    ) {
      await tx
        .update(entitlements)
        .set({ status: "expired", updatedAt: now })
        .where(eq(entitlements.id, entitlement.id));
      if (job.orderId) {
        await tx
          .update(orders)
          .set({ status: "provisioning_failed", updatedAt: now })
          .where(eq(orders.id, job.orderId));
      }
      await tx
        .update(outboxJobs)
        .set({
          status: "failed",
          lockedAt: null,
          lastError: "Срок доступа завершился до обработки задания",
          updatedAt: now,
          completedAt: now,
        })
        .where(eq(outboxJobs.id, job.id));
      const revokeKey = `revoke:${entitlement.id}:${entitlement.expiresAt.toISOString()}`;
      await tx
        .insert(outboxJobs)
        .values({
          type: "revoke_client",
          status: "pending",
          idempotencyKey: revokeKey,
          userId: job.userId,
          entitlementId: entitlement.id,
          payload: { expectedExpiresAt: entitlement.expiresAt.toISOString() },
          availableAt: now,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing({ target: outboxJobs.idempotencyKey });
      await tx.insert(auditEvents).values({
        userId: job.userId,
        orderId: job.orderId,
        actor: "demo-worker",
        eventType: "provisioning_skipped_expired",
        reference: job.idempotencyKey,
        details: { entitlementExpiresAt: entitlement.expiresAt.toISOString() },
      });
      return;
    }

    // The demo adapter is deterministic and makes no outbound request.
    const client = await demoGateway.ensureClient(job.userId);
    await tx
      .insert(gatewayCredentials)
      .values({
        userId: job.userId,
        gatewayClientId: client.clientId,
        desiredState: "active",
        observedState: "active",
        lastAppliedAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: gatewayCredentials.userId,
        set: {
          gatewayClientId: client.clientId,
          desiredState: "active",
          observedState: "active",
          lastAppliedAt: now,
          lastError: null,
          updatedAt: now,
        },
      });

    const newToken = createSubscriptionToken();
    await tx
      .insert(subscriptionUrls)
      .values({
        userId: job.userId,
        tokenHash: hashSubscriptionToken(newToken),
        encryptedToken: encryptSubscriptionToken(newToken),
        createdAt: now,
        rotatedAt: now,
      })
      .onConflictDoNothing({ target: subscriptionUrls.userId });

    const currentlyExpired = isEntitlementExpired(entitlement.expiresAt, now);
    await tx
      .update(entitlements)
      .set({ status: currentlyExpired ? "expired" : "active", updatedAt: now })
      .where(eq(entitlements.id, entitlement.id));

    if (job.orderId) {
      await tx
        .update(orders)
        .set({ status: "provisioned", updatedAt: now, completedAt: now })
        .where(eq(orders.id, job.orderId));
    }

    await tx
      .update(outboxJobs)
      .set({ status: "succeeded", lockedAt: null, lastError: null, completedAt: now, updatedAt: now })
      .where(eq(outboxJobs.id, job.id));

    await tx.insert(auditEvents).values({
      userId: job.userId,
      orderId: job.orderId,
      actor: "demo-worker",
      eventType: "provisioning_succeeded",
      reference: job.idempotencyKey,
      details: { adapter: "demo", observedState: "active" },
    });
  });
}

async function completeRevoke(job: typeof outboxJobs.$inferSelect) {
  const now = new Date();
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${job.userId}, 0))`);
    const [entitlement] = job.entitlementId
      ? await tx.select().from(entitlements).where(eq(entitlements.id, job.entitlementId)).limit(1).for("update")
      : [];
    const stillExpired = Boolean(
      entitlement && shouldRevokeEntitlement(entitlement.status, entitlement.expiresAt, now),
    );

    const [credential] = await tx
      .select()
      .from(gatewayCredentials)
      .where(eq(gatewayCredentials.userId, job.userId))
      .limit(1)
      .for("update");

    if (!stillExpired) {
      // A newer renewal wins over a delayed expiry job.
      if (entitlement && !isEntitlementExpired(entitlement.expiresAt, now) && credential) {
        const client = await demoGateway.ensureClient(job.userId);
        await tx
          .update(gatewayCredentials)
          .set({
            gatewayClientId: client.clientId,
            desiredState: "active",
            observedState: "active",
            lastAppliedAt: now,
            lastError: null,
            updatedAt: now,
          })
          .where(eq(gatewayCredentials.id, credential.id));
      }
      await tx
        .update(outboxJobs)
        .set({ status: "succeeded", lockedAt: null, lastError: null, completedAt: now, updatedAt: now })
        .where(eq(outboxJobs.id, job.id));
      await tx.insert(auditEvents).values({
        userId: job.userId,
        actor: "demo-worker",
        eventType: "revocation_skipped_stale",
        reference: job.idempotencyKey,
        details: { reason: "entitlement_is_not_currently_expired" },
      });
      return;
    }

    if (credential) {
      await demoGateway.revokeClient(credential.gatewayClientId);
      await tx
        .update(gatewayCredentials)
        .set({
          desiredState: "revoked",
          observedState: "revoked",
          lastAppliedAt: now,
          lastError: null,
          updatedAt: now,
        })
        .where(eq(gatewayCredentials.id, credential.id));
    }

    await tx
      .update(outboxJobs)
      .set({ status: "succeeded", lockedAt: null, lastError: null, completedAt: now, updatedAt: now })
      .where(eq(outboxJobs.id, job.id));
    await tx.insert(auditEvents).values({
      userId: job.userId,
      actor: "demo-worker",
      eventType: "subscription_revoked",
      reference: job.idempotencyKey,
      details: { adapter: "demo", existingConnections: "not_applicable_no_live_gateway" },
    });
  });
}

export async function processOutboxJob(jobId: string): Promise<boolean> {
  const job = await claimJob(jobId);
  if (!job) return false;

  try {
    if (job.type === "ensure_client") await completeEnsure(job);
    else await completeRevoke(job);
    if (job.type === "ensure_client") await notifyProvisioningOutcome(job.userId, "succeeded");
    return true;
  } catch (error) {
    const simulated = error instanceof Error && error.name === "NightLinkDemoProvisioningFailure";
    const permanent = await markJobFailed(job, simulated);
    // Only permanent failures notify the user; transient retries stay silent.
    if (job.type === "ensure_client" && permanent) {
      await notifyProvisioningOutcome(job.userId, "failed");
    }
    return false;
  }
}

export async function processNextOutboxJob(): Promise<boolean> {
  const now = new Date();
  const staleBefore = new Date(now.getTime() - LEASE_MS);
  const [candidate] = await db
    .select({ id: outboxJobs.id })
    .from(outboxJobs)
    .where(
      or(
        and(inArray(outboxJobs.status, ["pending", "retry"]), lte(outboxJobs.availableAt, now)),
        and(eq(outboxJobs.status, "running"), lt(outboxJobs.lockedAt, staleBefore)),
      ),
    )
    .orderBy(outboxJobs.availableAt, outboxJobs.createdAt)
    .limit(1);
  if (!candidate) return false;
  return processOutboxJob(candidate.id);
}

export async function scheduleAndProcessExpiryJob(jobId: string | null) {
  if (!jobId) return;
  await processOutboxJob(jobId);
}
