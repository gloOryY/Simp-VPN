import { jsonError } from "@/lib/http";
import { getDemoUser, isDemoAuthEnabled } from "@/lib/demo-auth";

export async function requireDemoUser() {
  if (!isDemoAuthEnabled()) {
    return { user: null, response: jsonError(404, "demo_auth_disabled", "Демо-вход отключён") };
  }
  const user = await getDemoUser();
  if (!user) {
    return { user: null, response: jsonError(401, "authentication_required", "Сначала откройте демо-сессию") };
  }
  return { user, response: null };
}
