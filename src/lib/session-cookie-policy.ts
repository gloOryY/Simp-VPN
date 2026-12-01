/** Preview runs in a cross-site iframe and needs a partitioned cookie. Keep
 * production and ordinary local/Telegram cookies on the existing Lax policy. */
export function sessionCookiePolicy(host: string | null, nodeEnv: string | undefined) {
  const preview = nodeEnv !== "production" && /^\d+-[a-z0-9]+\.e2b\.app(?::\d+)?$/i.test(host ?? "");
  return preview
    ? { name: "nightlink_preview_session", sameSite: "none" as const, secure: true, partitioned: true }
    : { name: "nightlink_session", sameSite: "lax" as const, secure: nodeEnv === "production", partitioned: false };
}
