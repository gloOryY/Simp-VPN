import { eq } from "drizzle-orm";
import { db } from "@/db";
import { users, DEFAULT_NOTIFICATION_SETTINGS, type NotificationSettings } from "@/db/schema";
import { jsonError, noStoreHeaders, readJsonObject } from "@/lib/http";
import { requireUser } from "@/lib/route-auth";
export const dynamic = "force-dynamic";
export async function GET() {
  const auth = await requireUser(); if (!auth.user) return auth.response;
  const [u] = await db.select().from(users).where(eq(users.id,auth.user.id));
  if (!u) return jsonError(404,"not_found","Профиль не найден.");
  return Response.json({profile:{telegramId:u.telegramId,username:u.username,displayName:u.displayName,email:u.email,createdAt:u.createdAt,notificationSettings:u.notificationSettings}}, {headers:noStoreHeaders()});
}
export async function PUT(request: Request) {
  const auth = await requireUser(); if (!auth.user) return auth.response;
  const b = await readJsonObject(request); if (!b) return jsonError(400,"invalid_profile","Некорректные данные.");
  const updates: {email?: string | null; notificationSettings?: NotificationSettings} = {};
  if ("email" in b) {
    if (b.email !== null && (typeof b.email !== "string" || b.email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(b.email))) return jsonError(400,"invalid_email","Укажите корректный email.");
    updates.email = b.email as string | null;
  }
  if ("notificationSettings" in b) {
    if (!b.notificationSettings || typeof b.notificationSettings !== "object" || Array.isArray(b.notificationSettings)) return jsonError(400,"invalid_settings","Некорректные настройки.");
    const x = b.notificationSettings as Record<string,unknown>;
    if (Object.keys(DEFAULT_NOTIFICATION_SETTINGS).some(k => !(k in x)) || Object.entries(x).some(([k,v]) => !(k in DEFAULT_NOTIFICATION_SETTINGS) || (k === "expiryDays" ? !Number.isInteger(v) || Number(v)<1 || Number(v)>30 : k === "trafficPercent" ? !Number.isInteger(v) || Number(v)<1 || Number(v)>100 : typeof v !== "boolean"))) return jsonError(400,"invalid_settings","Некорректные настройки.");
    updates.notificationSettings = x as NotificationSettings;
  }
  if (Object.keys(updates).length === 0) return jsonError(400,"invalid_profile","Нет данных для сохранения.");
  await db.update(users).set(updates).where(eq(users.id,auth.user.id));
  return Response.json({ok:true},{headers:noStoreHeaders()});
}
