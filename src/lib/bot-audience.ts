import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { botBroadcastDrafts, botBroadcasts, botChats, botDeliveries } from "@/db/schema";

export async function registerPrivateChat(telegramId:string) {
  await db.insert(botChats).values({telegramId}).onConflictDoUpdate({target:botChats.telegramId,set:{blocked:false,updatedAt:new Date()}});
}
export async function setBotPreference(telegramId:string, kind:"ads"|"reminders", enabled:boolean) {
  await db.update(botChats).set(kind === "ads" ? {adsEnabled:enabled,updatedAt:new Date()} : {remindersEnabled:enabled,updatedAt:new Date()}).where(eq(botChats.telegramId,telegramId));
}
export async function beginBroadcast(adminId:string) {
  await db.insert(botBroadcastDrafts).values({adminTelegramId:adminId,sourceChatId:adminId,sourceMessageId:null}).onConflictDoUpdate({target:botBroadcastDrafts.adminTelegramId,set:{sourceChatId:adminId,sourceMessageId:null,createdAt:new Date()}});
}
export async function cancelBroadcast(adminId:string) { await db.delete(botBroadcastDrafts).where(eq(botBroadcastDrafts.adminTelegramId,adminId)); }
export async function getBroadcastDraft(adminId:string) {
  const [draft]=await db.select().from(botBroadcastDrafts).where(eq(botBroadcastDrafts.adminTelegramId,adminId));return draft??null;
}
export async function saveBroadcastMessage(adminId:string,messageId:number) {
  await db.update(botBroadcastDrafts).set({sourceMessageId:messageId}).where(eq(botBroadcastDrafts.adminTelegramId,adminId));
}
/** Lock the draft so repeated confirmations cannot enqueue a second broadcast. */
export async function confirmBroadcast(adminId:string) {
  return db.transaction(async tx=>{
    const [draft]=await tx.select().from(botBroadcastDrafts).where(eq(botBroadcastDrafts.adminTelegramId,adminId)).for("update");
    if (!draft?.sourceMessageId || draft.sourceChatId !== adminId) return null;
    const [broadcast]=await tx.insert(botBroadcasts).values({adminTelegramId:adminId,sourceChatId:draft.sourceChatId,sourceMessageId:draft.sourceMessageId}).onConflictDoNothing().returning();
    if (!broadcast) {await tx.delete(botBroadcastDrafts).where(eq(botBroadcastDrafts.adminTelegramId,adminId));return null;}
    const rows=await tx.execute(sql`INSERT INTO bot_deliveries (key, telegram_id, kind, broadcast_id)
      SELECT 'broadcast:' || ${broadcast.id}::text || ':' || telegram_id, telegram_id, 'broadcast', ${broadcast.id}::uuid
      FROM bot_chats WHERE ads_enabled = true AND blocked = false ON CONFLICT (key) DO NOTHING`);
    await tx.delete(botBroadcastDrafts).where(eq(botBroadcastDrafts.adminTelegramId,adminId));
    return {id:broadcast.id,queued:rows.rowCount??rows.rows.length};
  });
}
export async function latestBroadcastStatus(adminId:string) {
  const [last]=await db.select().from(botBroadcasts).where(eq(botBroadcasts.adminTelegramId,adminId)).orderBy(desc(botBroadcasts.createdAt)).limit(1);
  if(!last)return null;
  const counts=await db.select({status:botDeliveries.status,count:sql<number>`count(*)::int`}).from(botDeliveries).where(eq(botDeliveries.broadcastId,last.id)).groupBy(botDeliveries.status);
  return Object.fromEntries(counts.map(x=>[x.status,x.count]));
}
export async function hasNewerSpin(telegramId:string,spinId:string) {
  const {rouletteSpins,users}=await import("@/db/schema");
  const [latest]=await db.select({id:rouletteSpins.id}).from(rouletteSpins).innerJoin(users,eq(users.id,rouletteSpins.userId)).where(and(eq(users.telegramId,telegramId))).orderBy(desc(rouletteSpins.createdAt)).limit(1);
  return !latest || latest.id!==spinId;
}
