import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { balanceAccounts, balanceTransactions } from "@/db/schema";
import { requireUser } from "@/lib/route-auth";
import { noStoreHeaders } from "@/lib/http";
export const dynamic = "force-dynamic";
export async function GET() {
  const auth = await requireUser(); if (!auth.user) return auth.response;
  const [account] = await db.select().from(balanceAccounts).where(eq(balanceAccounts.userId, auth.user.id));
  const transactions = await db.select().from(balanceTransactions).where(eq(balanceTransactions.userId, auth.user.id)).orderBy(desc(balanceTransactions.createdAt)).limit(100);
  return Response.json({ amountKopecks: account?.amountKopecks ?? 0, transactions }, { headers: noStoreHeaders() });
}
