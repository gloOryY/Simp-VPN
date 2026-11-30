export async function register() {
  if (process.env.NODE_ENV === "production" && process.env.DEMO_AUTH_ENABLED === "true") {
    throw new Error("DEMO_AUTH_ENABLED cannot be enabled in production");
  }
}
