import { createHash, randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";

const COOKIE_NAME = "nightlink_demo_session";
const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

if (process.env.NODE_ENV === "production" && process.env.DEMO_AUTH_ENABLED === "true") {
  throw new Error("DEMO_AUTH_ENABLED cannot be enabled in production");
}

export function isDemoAuthEnabled(): boolean {
  if (process.env.NODE_ENV === "production") return false;
  return process.env.DEMO_AUTH_ENABLED !== "false";
}

function hashSession(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

export async function getDemoUser() {
  if (!isDemoAuthEnabled()) return null;
  const cookieJar = await cookies();
  const raw = cookieJar.get(COOKIE_NAME)?.value;
  if (!raw || !/^[A-Za-z0-9_-]{40,60}$/.test(raw)) return null;

  const [user] = await db.select().from(users).where(eq(users.demoSessionHash, hashSession(raw))).limit(1);
  return user ?? null;
}

export async function createOrResumeDemoSession() {
  if (!isDemoAuthEnabled()) return null;
  const cookieJar = await cookies();
  const existing = cookieJar.get(COOKIE_NAME)?.value;
  if (existing && /^[A-Za-z0-9_-]{40,60}$/.test(existing)) {
    const [user] = await db.select().from(users).where(eq(users.demoSessionHash, hashSession(existing))).limit(1);
    if (user) {
      await db.update(users).set({ lastSeenAt: new Date() }).where(eq(users.id, user.id));
      cookieJar.set(COOKIE_NAME, existing, {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        path: "/",
        maxAge: SESSION_MAX_AGE_SECONDS,
      });
      return user;
    }
  }

  const raw = randomBytes(32).toString("base64url");
  const [user] = await db
    .insert(users)
    .values({ demoSessionHash: hashSession(raw), displayName: "Демо-пользователь" })
    .returning();

  cookieJar.set(COOKIE_NAME, raw, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_MAX_AGE_SECONDS,
  });

  return user;
}

export async function clearDemoSession() {
  const cookieJar = await cookies();
  cookieJar.delete(COOKIE_NAME);
}
