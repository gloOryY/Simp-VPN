import { eq } from "drizzle-orm";
import { db } from "@/db";
import { auditEvents, upstreamOutbounds } from "@/db/schema";
import { isSameOrigin, requireAdmin } from "@/lib/admin-access";
import { jsonError, noStoreHeaders, readJsonObject } from "@/lib/http";
export const dynamic="force-dynamic";
type Context={params:Promise<{id:string}>};
const validId=(s:string)=>/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
export async function PATCH(request:Request,{params}:Context) {
 const auth=await requireAdmin();if(!auth.user)return auth.response;if(!isSameOrigin(request))return jsonError(403,"origin_forbidden","Недопустимый источник запроса.");
 const {id}=await params;if(!validId(id))return jsonError(404,"not_found","Запись не найдена.");const b=await readJsonObject(request);
 if(typeof b?.enabled!=="boolean")return jsonError(400,"invalid_request","Укажите состояние записи.");
 const enabled=b.enabled;
 try {const updated=await db.transaction(async tx=>{const [row]=await tx.update(upstreamOutbounds).set({enabled}).where(eq(upstreamOutbounds.id,id)).returning({id:upstreamOutbounds.id});if(row)await tx.insert(auditEvents).values({userId:auth.user!.id,actor:"admin",eventType:enabled?"upstream_enabled":"upstream_disabled",reference:id,details:{enabled}});return !!row;});return updated?Response.json({ok:true},{headers:noStoreHeaders()}):jsonError(404,"not_found","Запись не найдена.");} catch{return jsonError(503,"admin_unavailable","Не удалось изменить запись.");}
}
export async function DELETE(request:Request,{params}:Context) {
 const auth=await requireAdmin();if(!auth.user)return auth.response;if(!isSameOrigin(request))return jsonError(403,"origin_forbidden","Недопустимый источник запроса.");const {id}=await params;if(!validId(id))return jsonError(404,"not_found","Запись не найдена.");
 try {const removed=await db.transaction(async tx=>{const [row]=await tx.delete(upstreamOutbounds).where(eq(upstreamOutbounds.id,id)).returning({id:upstreamOutbounds.id});if(row)await tx.insert(auditEvents).values({userId:auth.user!.id,actor:"admin",eventType:"upstream_deleted",reference:id,details:{}});return !!row;});return removed?Response.json({ok:true},{headers:noStoreHeaders()}):jsonError(404,"not_found","Запись не найдена.");}catch{return jsonError(503,"admin_unavailable","Не удалось удалить запись.");}
}
