import { jsonError } from "@/lib/http";
import { requireUser } from "@/lib/route-auth";

import { isAdminTelegramId } from "@/lib/admin-identity";

export async function requireAdmin() {
  const auth = await requireUser();
  if (!auth.user) return auth;
  if (!isAdminTelegramId(auth.user.telegramId)) return {user:null, response:jsonError(403,"admin_required","Доступ запрещён.")};
  return auth;
}

/** Admin mutations require a same-origin browser request to avoid cross-site writes. */
export function isSameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    const received = new URL(origin);
    const host = request.headers.get("host");
    const protocol = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() || new URL(request.url).protocol.replace(":", "");
    return Boolean(host && received.host === host && received.protocol === `${protocol}:`);
  } catch { return false; }
}
