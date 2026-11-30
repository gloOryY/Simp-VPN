import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import {
  getSessionRaw,
  hashSessionToken,
  setSessionRaw,
} from "@/lib/session";

if (process.env.NODE_ENV === "production" && process.env.DEMO_AUTH_ENABLED === "true") {
  throw new Error("DEMO_AUTH_ENABLED cannot be enabled in production");
}

export function isDemoAuthEnabled(): boolean {
  if (process.env.NODE_ENV === "production") return false;
  return process.env.DEMO_AUTH_ENABLED !== "false";
}

/** Local-only demo session. Disabled in production; Telegram initData auth is the production path. */
export async function createOrResumeDemoSession() {
  if (!isDemoAuthEnabled()) return null;

  const existingRaw = await getSessionRaw();
  if (existingRaw) {
    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.demoSessionHash, hashSessionToken(existingRaw)))
      .limit(1);
    if (user) {
      await db.update(users).set({ lastSeenAt: new Date() }).where(eq(users.id, user.id));
      await setSessionRaw(existingRaw);
      return user;
    }
  }

  const raw = randomBytes(32).toString("base64url");
  const [user] = await db
    .insert(users)
    .values({ demoSessionHash: hashSessionToken(raw), displayName: "Демо-пользователь" })
    .returning();
  await setSessionRaw(raw);
  return user;
}
