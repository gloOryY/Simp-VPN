import { eq } from "drizzle-orm";
import { db } from "@/db";
import { auditEvents, providerSubscriptions } from "@/db/schema";
import { isSameOrigin, requireAdmin } from "@/lib/admin-access";
import { jsonError, noStoreHeaders } from "@/lib/http";
import { refreshProvider } from "@/lib/provider-store";
export const dynamic="force-dynamic";
type Context={params:Promise<{id:string}>};
const valid=(s:string)=>/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
export async function POST(req:Request,{params}:Context) {
 const auth=await requireAdmin();if(!auth.user)return auth.response;if(!isSameOrigin(req))return jsonError(403,"origin_forbidden","Недопустимый источник запроса.");
 const {id}=await params;if(!valid(id))return jsonError(404,"not_found","Источник не найден.");
 try {const ok=await refreshProvider(id,auth.user.id);return ok?Response.json({ok:true},{headers:noStoreHeaders()}):jsonError(409,"unavailable","Источник не найден или уже обновляется.");}catch{return jsonError(503,"unavailable","Не удалось обновить источник.");}
}
export async function DELETE(req:Request,{params}:Context) {
 const auth=await requireAdmin();if(!auth.user)return auth.response;if(!isSameOrigin(req))return jsonError(403,"origin_forbidden","Недопустимый источник запроса.");
 const {id}=await params;if(!valid(id))return jsonError(404,"not_found","Источник не найден.");
 try {const removed=await db.transaction(async tx=>{const [row]=await tx.delete(providerSubscriptions).where(eq(providerSubscriptions.id,id)).returning({id:providerSubscriptions.id});if(row)await tx.insert(auditEvents).values({userId:auth.user!.id,actor:"admin",eventType:"provider_deleted",reference:id,details:{}});return !!row;});return removed?Response.json({ok:true},{headers:noStoreHeaders()}):jsonError(404,"not_found","Источник не найден.");}catch{return jsonError(503,"unavailable","Не удалось удалить источник.");}
}
