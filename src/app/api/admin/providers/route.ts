import { desc } from "drizzle-orm";
import { db } from "@/db";
import { auditEvents, providerSubscriptions } from "@/db/schema";
import { isSameOrigin, requireAdmin } from "@/lib/admin-access";
import { jsonError, noStoreHeaders } from "@/lib/http";
import { validateProviderUrl } from "@/lib/provider-fetch";
import { providerSafeFields, refreshProvider } from "@/lib/provider-store";
import { encryptUpstream, upstreamFingerprint } from "@/lib/upstream";
export const dynamic="force-dynamic";
export async function GET() {
  const auth=await requireAdmin(); if(!auth.user) return auth.response;
  try {return Response.json({providers:await db.select(providerSafeFields).from(providerSubscriptions).orderBy(desc(providerSubscriptions.createdAt)).limit(500)},{headers:noStoreHeaders()});}
  catch {return jsonError(503,"unavailable","Не удалось загрузить источники.");}
}
export async function POST(request:Request) {
  const auth=await requireAdmin(); if(!auth.user)return auth.response;
  if(!isSameOrigin(request))return jsonError(403,"origin_forbidden","Недопустимый источник запроса.");
  if(Number(request.headers.get("content-length") || 0)>8192)return jsonError(413,"too_large","Слишком большой запрос.");
  let body:unknown;
  try {
    const reader=request.body?.getReader(); if(!reader)return jsonError(400,"invalid_request","Некорректный запрос.");
    const chunks:Uint8Array[]=[];let size=0;
    while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>8192){await reader.cancel();return jsonError(413,"too_large","Слишком большой запрос.");}chunks.push(value);}
    body=JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch{return jsonError(400,"invalid_request","Некорректный запрос.");}
  if(!body || typeof body!=="object" || Array.isArray(body))return jsonError(400,"invalid_request","Некорректный запрос.");
  const {label,url}=body as Record<string,unknown>;
  if(typeof label!=="string" || !/^[\p{L}\p{N} _-]{1,40}$/u.test(label) || typeof url!=="string")return jsonError(400,"invalid_request","Укажите название и HTTPS-ссылку.");
  let normalized:string;try {normalized=validateProviderUrl(url).toString();}catch{return jsonError(400,"invalid_url","Недопустимая HTTPS-ссылка или адрес.");}
  try {
    const id=await db.transaction(async tx=>{
      const [row]=await tx.insert(providerSubscriptions).values({label,encryptedUrl:encryptUpstream(normalized),fingerprint:upstreamFingerprint(normalized),createdBy:auth.user!.id}).onConflictDoNothing().returning({id:providerSubscriptions.id});
      if(row)await tx.insert(auditEvents).values({userId:auth.user!.id,actor:"admin",eventType:"provider_created",reference:row.id,details:{}});
      return row?.id;
    });
    if(!id)return jsonError(409,"duplicate","Этот источник уже добавлен.");
    await refreshProvider(id,auth.user.id);
    return Response.json({id},{status:201,headers:noStoreHeaders()});
  }catch{return jsonError(503,"unavailable","Не удалось сохранить источник. Проверьте настройки шифрования.");}
}
