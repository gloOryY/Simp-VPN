import { db } from "@/db";
import { partnerApplications } from "@/db/schema";
import { requireUser } from "@/lib/route-auth";
import { jsonError, noStoreHeaders, readJsonObject } from "@/lib/http";
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
 const auth = await requireUser(); if (!auth.user) return auth.response;
 const b = await readJsonObject(request); if (!b || typeof b.description !== "string" || b.description.trim().length < 10 || b.description.length > 2000) return jsonError(400,"invalid_application","Расскажите о себе и способах привлечения (от 10 до 2000 символов).");
 const fields = ["company","channel","site","expectedReferrals","desiredPercent"] as const;
 if (fields.some(k => b[k] !== undefined && (typeof b[k] !== "string" || (b[k] as string).length > 300))) return jsonError(400,"invalid_application","Проверьте поля заявки.");
 const [row] = await db.insert(partnerApplications).values({userId:auth.user.id,description:b.description.trim(),company:b.company as string | undefined,channel:b.channel as string | undefined,site:b.site as string | undefined,expectedReferrals:b.expectedReferrals as string | undefined,desiredPercent:b.desiredPercent as string | undefined}).onConflictDoNothing().returning();
 if (!row) return jsonError(409,"already_submitted","Заявка уже отправлена.");
 return Response.json({status:row.status},{status:201,headers:noStoreHeaders()});
}
