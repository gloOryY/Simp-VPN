import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { auditEvents, balanceAccounts, balanceTransactions, entitlementGrants, entitlements, orders, outboxJobs, payments } from "@/db/schema";
import { isDemoGatewayEnabled } from "@/lib/gateway";
import { isDemoAuthEnabled } from "@/lib/demo-auth";
import { canTransitionOrder, renewalWindow } from "@/lib/domain";
import { jsonError, noStoreHeaders, readJsonObject } from "@/lib/http";
import { processOutboxJob } from "@/lib/provisioning";
import { checkRateLimit } from "@/lib/rate-limit";
import { requireUser } from "@/lib/route-auth";
import { sql } from "drizzle-orm";

export const dynamic = "force-dynamic";

type Scenario = "success" | "cancelled" | "provisioning_failure" | "amount_mismatch";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  if (!isDemoAuthEnabled() || !isDemoGatewayEnabled()) return jsonError(403, "demo_disabled", "Демо-оплата отключена.");
  const auth = await requireUser();
  if (!auth.user) return auth.response;
  const limit = checkRateLimit(request, `demo-pay:${auth.user.id}`, 8, 60_000);
  if (!limit.allowed) return jsonError(429, "rate_limited", "Слишком много попыток оплаты.");

  const { id } = await context.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return jsonError(404, "order_not_found", "Заказ не найден.");
  const body = await readJsonObject(request);
  const scenario = body?.scenario;
  if (
    scenario !== "success" &&
    scenario !== "cancelled" &&
    scenario !== "provisioning_failure" &&
    scenario !== "amount_mismatch"
  ) {
    return jsonError(400, "invalid_scenario", "Выберите сценарий демо-оплаты.");
  }

  let processJobId: string | null = null;
  let immediateError: Response | null = null;

  try {
    const result = await db.transaction(async (tx) => {
      const [order] = await tx
        .select()
        .from(orders)
        .where(and(eq(orders.id, id), eq(orders.userId, auth.user!.id)))
        .limit(1)
        .for("update");
      if (!order) return { error: "not_found" as const };

      if (scenario === "amount_mismatch") {
        if (order.status !== "pending") return { error: "not_pending" as const };
        await tx.insert(auditEvents).values({
          userId: auth.user!.id,
          orderId: order.id,
          actor: "demo-simulator",
          eventType: "payment_mismatch_rejected",
          reference: order.reference,
          details: { expectedKopecks: order.priceKopecksSnapshot, simulatedReceivedKopecks: order.priceKopecksSnapshot + 1 },
        });
        return { error: "amount_mismatch" as const };
      }

      if (scenario === "cancelled") {
        if (order.status !== "pending") return { error: "not_pending" as const };
        if (!canTransitionOrder(order.status, "cancelled")) return { error: "invalid_transition" as const };
        const now = new Date();
        await tx.update(orders).set({ status: "cancelled", updatedAt: now }).where(eq(orders.id, order.id));
        await tx.insert(auditEvents).values({
          userId: auth.user!.id,
          orderId: order.id,
          actor: "demo-simulator",
          eventType: "demo_payment_cancelled",
          reference: order.reference,
          details: { paymentCreated: false },
        });
        return { orderId: order.id, state: "cancelled" as const, duplicate: false };
      }

      if (order.status !== "pending") {
        const [existingPayment] = await tx.select().from(payments).where(eq(payments.orderId, order.id)).limit(1);
        if (existingPayment && (existingPayment.amountKopecks !== order.priceKopecksSnapshot || existingPayment.currency !== "RUB")) {
          return { error: "payment_mismatch" as const };
        }
        const [job] = await tx.select({ id: outboxJobs.id }).from(outboxJobs).where(eq(outboxJobs.orderId, order.id)).limit(1);
        return { orderId: order.id, state: order.status, duplicate: true, jobId: job?.id ?? null };
      }

      if (order.discountPercent > 0 && (!order.discountExpiresAt || order.discountExpiresAt.getTime() <= Date.now())) return { error: "discount_expired" as const };
      if (order.currency !== "RUB") return { error: "legacy_order" as const };
      if (!canTransitionOrder(order.status, "paid") || !canTransitionOrder("paid", "provisioning")) return { error: "invalid_transition" as const };
      const [account] = await tx.update(balanceAccounts)
        .set({ amountKopecks: sql`${balanceAccounts.amountKopecks} - ${order.priceKopecksSnapshot}`, updatedAt: new Date() })
        .where(and(eq(balanceAccounts.userId, auth.user!.id), sql`${balanceAccounts.amountKopecks} >= ${order.priceKopecksSnapshot}`))
        .returning();
      if (!account) return { error: "insufficient_balance" as const };
      if (order.priceKopecksSnapshot > 0) await tx.insert(balanceTransactions).values({ userId: auth.user!.id, type: "purchase", status: "succeeded", amountKopecks: -order.priceKopecksSnapshot, provider: "balance", reference: `purchase:${order.id}`, orderId: order.id, description: `Подписка ${order.planTitleSnapshot}` });
      const now = new Date();
      const chargeId = `demo-charge:${order.id}`;
      const [payment] = await tx
        .insert(payments)
        .values({
          orderId: order.id,
          provider: "balance",
          providerChargeId: chargeId,
          status: "succeeded",
          amountKopecks: order.priceKopecksSnapshot,
          currency: "RUB",
          createdAt: now,
        })
        .onConflictDoNothing({ target: payments.orderId })
        .returning();
      if (!payment) {
        const [existingPayment] = await tx.select().from(payments).where(eq(payments.orderId, order.id)).limit(1);
        if (
          !existingPayment ||
          existingPayment.amountKopecks !== order.priceKopecksSnapshot ||
          existingPayment.currency !== "RUB"
        ) {
          throw new Error("payment_mismatch");
        }
      }

      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${auth.user!.id}, 0))`);
      const [priorGrant] = await tx
        .select()
        .from(entitlementGrants)
        .where(eq(entitlementGrants.orderId, order.id))
        .limit(1);

      let entitlementId: string;
      if (priorGrant) {
        entitlementId = priorGrant.entitlementId;
      } else {
        const [current] = await tx
          .select()
          .from(entitlements)
          .where(eq(entitlements.userId, auth.user!.id))
          .limit(1)
          .for("update");
        const window = renewalWindow(current?.expiresAt ?? null, now, order.durationDaysSnapshot);
        let entitlement;
        if (current) {
          [entitlement] = await tx
            .update(entitlements)
            .set({
              planId: order.planId,
              status: "provisioning",
              startsAt: window.startsAt,
              expiresAt: window.expiresAt,
              updatedAt: now,
              revokedAt: null,
            })
            .where(eq(entitlements.id, current.id))
            .returning();
        } else {
          [entitlement] = await tx
            .insert(entitlements)
            .values({
              userId: auth.user!.id,
              planId: order.planId,
              status: "provisioning",
              startsAt: window.startsAt,
              expiresAt: window.expiresAt,
              updatedAt: now,
            })
            .returning();
        }
        entitlementId = entitlement.id;
        await tx.insert(entitlementGrants).values({
          entitlementId,
          orderId: order.id,
          planId: order.planId,
          durationDays: order.durationDaysSnapshot,
          startsAt: window.startsAt,
          expiresAt: window.expiresAt,
          createdAt: now,
        });
        await tx.insert(auditEvents).values({
          userId: auth.user!.id,
          orderId: order.id,
          actor: "demo-simulator",
          eventType: current ? "entitlement_extended" : "entitlement_activated",
          reference: order.reference,
          details: {
            durationDays: order.durationDaysSnapshot,
            startsAt: window.startsAt.toISOString(),
            expiresAt: window.expiresAt.toISOString(),
          },
        });
      }

      if (!canTransitionOrder(order.status, "paid") || !canTransitionOrder("paid", "provisioning")) {
        return { error: "invalid_transition" as const };
      }
      await tx
        .update(orders)
        .set({ status: "provisioning", paidAt: now, updatedAt: now })
        .where(eq(orders.id, order.id));

      await tx.insert(auditEvents).values({
        userId: auth.user!.id,
        orderId: order.id,
        actor: "demo-simulator",
        eventType: "payment_succeeded",
        reference: order.reference,
        details: { provider: "balance", amountKopecks: order.priceKopecksSnapshot, currency: "RUB" },
      });

      const idempotencyKey = `ensure-client:${order.id}`;
      const [job] = await tx
        .insert(outboxJobs)
        .values({
          type: "ensure_client",
          status: "pending",
          idempotencyKey,
          userId: auth.user!.id,
          orderId: order.id,
          entitlementId,
          payload: { simulateFailure: scenario === "provisioning_failure" },
          availableAt: now,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing({ target: outboxJobs.idempotencyKey })
        .returning({ id: outboxJobs.id });
      const [existingJob] = job
        ? [job]
        : await tx.select({ id: outboxJobs.id }).from(outboxJobs).where(eq(outboxJobs.idempotencyKey, idempotencyKey)).limit(1);
      return { orderId: order.id, state: "provisioning" as const, duplicate: false, jobId: existingJob?.id ?? null };
    });

    if ("error" in result) {
      const codes: Record<string, [number, string]> = {
        insufficient_balance: [409, "insufficient_balance"],
        discount_expired: [409, "discount_expired"],
        legacy_order: [409, "legacy_order"],
        not_found: [404, "order_not_found"],
        not_pending: [409, "order_not_pending"],
        invalid_transition: [409, "invalid_order_transition"],
        amount_mismatch: [409, "payment_mismatch"],
        payment_mismatch: [409, "payment_mismatch"],
      };
      const errorCode: string = typeof result.error === "string" ? result.error : "order_conflict";
      const [status, code] = codes[errorCode] ?? [409, "order_conflict"];
      const message = errorCode === "discount_expired" ? "Срок скидки закончился. Выберите тариф заново." : errorCode === "insufficient_balance" ? "Недостаточно средств на балансе. Пополните баланс." : errorCode === "legacy_order" ? "Старый заказ недоступен. Создайте новый." : errorCode === "amount_mismatch" || errorCode === "payment_mismatch"
        ? "Сумма или валюта платежа не совпала. Доступ не выдан."
        : errorCode === "not_found"
          ? "Заказ не найден."
          : "Этот заказ уже нельзя оплатить выбранным сценарием.";
      immediateError = jsonError(status, code, message);
      return immediateError;
    }

    processJobId = result.jobId ?? null;
    if (processJobId) await processOutboxJob(processJobId);
    const [finalOrder] = await db
      .select()
      .from(orders)
      .where(and(eq(orders.id, result.orderId), eq(orders.userId, auth.user.id)))
      .limit(1);
    const [job] = await db
      .select({ status: outboxJobs.status, lastError: outboxJobs.lastError })
      .from(outboxJobs)
      .where(and(eq(outboxJobs.orderId, result.orderId), eq(outboxJobs.userId, auth.user.id)))
      .limit(1);

    return Response.json(
      {
        order: finalOrder
          ? {
              id: finalOrder.id,
              reference: finalOrder.reference,
              status: finalOrder.status,
              plan: {
                code: finalOrder.planCodeSnapshot,
                title: finalOrder.planTitleSnapshot,
                durationDays: finalOrder.durationDaysSnapshot,
              },
              priceKopecks: finalOrder.currency === "RUB" ? finalOrder.priceKopecksSnapshot : null,
              legacyPriceStars: finalOrder.currency === "XTR" ? finalOrder.legacyPriceStarsSnapshot : null,
              currency: finalOrder.currency,
              paidAt: finalOrder.paidAt?.toISOString() ?? null,
            }
          : null,
        provisioning: job ?? null,
        duplicate: result.duplicate,
        demo: true,
      },
      { headers: noStoreHeaders({ "X-NightLink-Demo": "true" }) },
    );
  } catch {
    return jsonError(503, "payment_processing_unavailable", "Не удалось обработать демо-сценарий. Заказ сохранён; обновите статус.");
  }
}
