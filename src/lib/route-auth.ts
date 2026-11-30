import { jsonError } from "@/lib/http";
import { isDemoAuthEnabled } from "@/lib/demo-auth";
import { getSessionUser } from "@/lib/session";

/**
 * Unified session auth: the same HttpOnly cookie is issued for a verified
 * Telegram Mini App login and for the local demo login.
 */
export async function requireUser() {
  const user = await getSessionUser();
  if (user) return { user, response: null };
  if (!isDemoAuthEnabled()) {
    return {
      user: null,
      response: jsonError(401, "authentication_required", "Откройте приложение через Telegram-бота."),
    };
  }
  return {
    user: null,
    response: jsonError(401, "authentication_required", "Сначала откройте демо-сессию"),
  };
}
