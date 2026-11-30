import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { auditEvents, upstreamOutbounds, upstreamSources } from "@/db/schema";
import { isSameOrigin, requireAdmin } from "@/lib/admin-access";
import { jsonError, noStoreHeaders } from "@/lib/http";
import { encryptUpstream, parseUpstream, upstreamFingerprint } from "@/lib/upstream";
export const dynamic = "force-dynamic";
const safeFields = {id:upstreamOutbounds.id,label:upstreamOutbounds.label,region:upstreamOutbounds.region,protocol:upstreamOutbounds.protocol,transport:upstreamOutbounds.transport,status:upstreamOutbounds.status,enabled:upstreamOutbounds.enabled,lastCheckedAt:upstreamOutbounds.lastCheckedAt,createdAt:upstreamOutbounds.createdAt};
const safeLabel = (s:unknown) => typeof s === "string" && /^[\p{L}\p{N} _-]{1,40}$/u.test(s);
export async function GET() {
  const auth=await requireAdmin();if(!auth.user)return auth.response;
  try { const outbounds=await db.select(safeFields).from(upstreamOutbounds).orderBy(desc(upstreamOutbounds.createdAt)).limit(500); return Response.json({outbounds},{headers:noStoreHeaders()}); }
  catch { return jsonError(503,"admin_unavailable","Не удалось загрузить список."); }
}
export async function POST(request:Request) {
  const auth=await requireAdmin();if(!auth.user)return auth.response;
  if(!isSameOrigin(request))return jsonError(403,"origin_forbidden","Недопустимый источник запроса.");
  if(Number(request.headers.get("content-length") ?? 0)> 600000)return jsonError(413,"too_large","Слишком большой запрос.");
  let b:unknown;try {const text=await request.text();if(text.length>600000)return jsonError(413,"too_large","Слишком большой запрос.");b=JSON.parse(text);}catch{return jsonError(400,"invalid_request","Некорректный запрос.");}
  if(!b || typeof b!=="object" || Array.isArray(b))return jsonError(400,"invalid_request","Некорректный запрос.");
  const {links,label,region}=b as Record<string,unknown>;
  if(typeof links!=="string" || !safeLabel(label) || (region!==undefined && region!=="" && !safeLabel(region)))return jsonError(400,"invalid_request","Укажите название и список ссылок. Название и регион: буквы, цифры, пробел, дефис или подчёркивание.");
  const lines=links.split(/\r?\n/).map((x,i)=>({raw:x.trim(),line:i+1})).filter(x=>x.raw);if(!lines.length || lines.length>100)return jsonError(400,"invalid_request","Укажите от 1 до 100 ссылок.");
  try {
    const result=await db.transaction(async tx=>{
      const [source]=await tx.insert(upstreamSources).values({label:label as string,createdBy:auth.user!.id}).returning({id:upstreamSources.id});
      const results: {line:number;result:"added"|"duplicate"|"invalid";protocol?:string;transport?:string}[]=[];
      for(const {line,raw} of lines) {
        const parsed=parseUpstream(raw);if(!parsed.ok){results.push({line,result:"invalid"});continue;}
        const fingerprint=upstreamFingerprint(parsed.canonical);const encryptedLink=encryptUpstream(raw);
        const [row]=await tx.insert(upstreamOutbounds).values({sourceId:source.id,label:label as string,region:(region as string) ?? "",encryptedLink,fingerprint,...parsed.metadata}).onConflictDoNothing({target:upstreamOutbounds.fingerprint}).returning({id:upstreamOutbounds.id});
        if(!row){results.push({line,result:"duplicate"});continue;}
        await tx.insert(auditEvents).values({userId:auth.user!.id,actor:"admin",eventType:"upstream_created",reference:row.id,details:{protocol:parsed.metadata.protocol,transport:parsed.metadata.transport}});
        results.push({line,result:"added",...parsed.metadata});
      }
      if (!results.some(x=>x.result === "added")) await tx.delete(upstreamSources).where(eq(upstreamSources.id,source.id));
      return results;
    });
    return Response.json({results:result},{headers:noStoreHeaders()});
  }catch{return jsonError(503,"admin_unavailable","Не удалось сохранить данные. Проверьте настройки шифрования.");}
}
