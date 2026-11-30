import { randomBytes } from "node:crypto";
import { eq, sql, desc } from "drizzle-orm";
import { db } from "@/db";
import { users, referralRewards, partnerApplications } from "@/db/schema";
import { requireUser } from "@/lib/route-auth";
import { noStoreHeaders } from "@/lib/http";
export const dynamic = "force-dynamic";
export async function GET() {
 const auth = await requireUser(); if (!auth.user) return auth.response;
 await db.update(users).set({referralCode:randomBytes(9).toString("hex")}).where(sql`${users.id} = ${auth.user.id} and ${users.referralCode} is null`);
 const [user] = await db.select({code:users.referralCode}).from(users).where(eq(users.id,auth.user.id));
 const referrals = await db.select({id:users.id,displayName:users.displayName,createdAt:users.createdAt}).from(users).where(eq(users.referredBy,auth.user.id)).orderBy(desc(users.createdAt));
 const rewards = await db.select({amount:sql<number>`coalesce(sum(${referralRewards.amountKopecks}),0)`.mapWith(Number)}).from(referralRewards).where(eq(referralRewards.userId,auth.user.id));
 const [application] = await db.select({status:partnerApplications.status}).from(partnerApplications).where(eq(partnerApplications.userId,auth.user.id));
 const bot = process.env.TELEGRAM_BOT_USERNAME?.replace(/^@/, "");
 const botUrl = bot && /^[A-Za-z0-9_]{5,32}$/.test(bot) ? `https://t.me/${bot}?start=ref${user?.code}` : null;
 const shortName = process.env.TELEGRAM_MINI_APP_SHORT_NAME;
 const appUrl = botUrl && shortName && /^[A-Za-z0-9_]{1,64}$/.test(shortName) ? `https://t.me/${bot}/${shortName}?startapp=ref${user?.code}` : null;
 return Response.json({code:user?.code,botUrl,appUrl,referrals,totalKopecks:rewards[0]?.amount ?? 0,partnerStatus:application?.status ?? null},{headers:noStoreHeaders()});
}
