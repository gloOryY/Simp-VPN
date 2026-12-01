import { createHash, randomBytes } from "node:crypto";
import { cookies, headers } from "next/headers";
import { sessionCookiePolicy } from "@/lib/session-cookie-policy";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";

export const SESSION_COOKIE = "nightlink_session";
export const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

export function hashSessionToken(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

function isValidRaw(raw: string | undefined): raw is string {
  return Boolean(raw && /^[A-Za-z0-9_-]{40,60}$/.test(raw));
}

/** Raw session token from the cookie, if present and well-formed. */
export async function getSessionRaw(): Promise<string | null> {
  const cookieJar = await cookies();
  const policy = sessionCookiePolicy((await headers()).get("host"), process.env.NODE_ENV);
  const raw = cookieJar.get(policy.name)?.value;
  return isValidRaw(raw) ? raw : null;
}

/** Write (or refresh) the HttpOnly session cookie for a known raw token. */
export async function setSessionRaw(raw: string) {
  const cookieJar = await cookies();
  const policy = sessionCookiePolicy((await headers()).get("host"), process.env.NODE_ENV);
  cookieJar.set(policy.name, raw, {
    httpOnly: true,
    sameSite: policy.sameSite,
    secure: policy.secure,
    partitioned: policy.partitioned,
    path: "/",
    maxAge: SESSION_MAX_AGE_SECONDS,
  });
}

/** Resolve the current session user from the HttpOnly session cookie (Telegram or demo). */
export async function getSessionUser() {
  const raw = await getSessionRaw();
  if (!raw) return null;
  const [user] = await db
    .select()
    .from(users)
    .where(eq(users.demoSessionHash, hashSessionToken(raw)))
    .limit(1);
  return user ?? null;
}

/** Issue a fresh session cookie bound to the given user row. */
export async function issueSessionForUser(user: typeof users.$inferSelect) {
  const raw = randomBytes(32).toString("base64url");
  await db
    .update(users)
    .set({ demoSessionHash: hashSessionToken(raw), lastSeenAt: new Date() })
    .where(eq(users.id, user.id));
  await setSessionRaw(raw);
  const [updated] = await db.select().from(users).where(eq(users.id, user.id)).limit(1);
  return updated ?? user;
}
