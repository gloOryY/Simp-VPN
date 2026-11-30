import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { users, balanceAccounts, balanceTransactions, referralRewards } from "@/db/schema";
import { isDemoAuthEnabled } from "@/lib/demo-auth";
import { jsonError, noStoreHeaders, readJsonObject } from "@/lib/http";
import { isTopupProvider, isValidTopupAmount, referralCommissionKopecks } from "@/lib/money";
import { checkRateLimit } from "@/lib/rate-limit";
import { requireUser } from "@/lib/route-auth";
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  if (!isDemoAuthEnabled()) return jsonError(403, "demo_disabled", "Демо-пополнение отключено; платёжные системы не подключены.");
  const auth = await requireUser(); if (!auth.user) return auth.response;
  if (!checkRateLimit(request, `topup:${auth.user.id}`, 10, 60000).allowed) return jsonError(429, "rate_limited", "Слишком много попыток.");
  const body = await readJsonObject(request); const amount = body?.amountKopecks; const provider = body?.provider;
  if (!isValidTopupAmount(amount) || !isTopupProvider(provider)) return jsonError(400, "invalid_topup", "Выберите Platega или Rolly Pay и сумму от 100 до 100 000 ₽.");
  const key = request.headers.get("idempotency-key");
  if (!key || !/^[a-zA-Z0-9_-]{16,80}$/.test(key)) return jsonError(400, "invalid_idempotency_key", "Некорректный ключ запроса.");
  const reference = `topup:${auth.user.id}:${key}`;
  try {
    const result = await db.transaction(async tx => {
      const [record] = await tx.insert(balanceTransactions).values({userId: auth.user!.id, type:"topup", status:"succeeded", amountKopecks:amount, provider, reference, description:`Демо-пополнение ${provider === "platega" ? "Platega" : "Rolly Pay"}`}).onConflictDoNothing({target:balanceTransactions.reference}).returning();
      if (!record) {
        const [old] = await tx.select().from(balanceTransactions).where(eq(balanceTransactions.reference, reference));
        if (!old || old.amountKopecks !== amount || old.provider !== provider) throw new Error("idempotency_conflict");
        return { duplicate: true };
      }
      await tx.insert(balanceAccounts).values({ userId:auth.user!.id, amountKopecks:amount }).onConflictDoUpdate({target:balanceAccounts.userId, set:{amountKopecks:sql`${balanceAccounts.amountKopecks} + ${amount}`, updatedAt:new Date()}});
      const [user] = await tx.select({ referredBy:users.referredBy }).from(users).where(eq(users.id,auth.user!.id));
      const commission = referralCommissionKopecks(amount);
      if (user?.referredBy && user.referredBy !== auth.user!.id && commission > 0) {
        await tx.insert(balanceAccounts).values({userId:user.referredBy, amountKopecks:commission}).onConflictDoUpdate({target:balanceAccounts.userId,set:{amountKopecks:sql`${balanceAccounts.amountKopecks} + ${commission}`,updatedAt:new Date()}});
        await tx.insert(balanceTransactions).values({userId:user.referredBy,type:"referral_commission",status:"succeeded",amountKopecks:commission,provider:"demo",reference:`referral:${record.id}`,description:"Реферальное начисление 25%"});
        await tx.insert(referralRewards).values({userId:user.referredBy,referredUserId:auth.user!.id,kind:"commission",amountKopecks:commission});
      }
      return {duplicate:false};
    });
    return Response.json({ ...result, demo:true, reference }, {headers:noStoreHeaders()});
  } catch (e) { return e instanceof Error && e.message === "idempotency_conflict" ? jsonError(409,"idempotency_conflict","Ключ уже использован с другими параметрами.") : jsonError(503,"topup_unavailable","Не удалось выполнить демо-пополнение."); }
}
