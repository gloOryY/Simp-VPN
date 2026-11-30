export type GatewayHealth = {
  ingress: { state: "unconfigured"; note: string };
  upstream: { state: "unconfigured"; note: string };
};

/** Explicit local-only opt-in. No real gateway adapter is configured yet. */
export function isDemoGatewayEnabled(): boolean {
  return process.env.NODE_ENV !== "production" && process.env.GATEWAY_ADAPTER === "demo";
}
function requireDemoGateway() {
  if (!isDemoGatewayEnabled()) throw new Error("gateway_adapter_unconfigured");
}

export type DemoClient = { clientId: string };

/**
 * Increment-1 adapter: deterministic and idempotent, with no network calls.
 * It deliberately creates no working VPN credential or upstream route.
 */
export const demoGateway = {
  async ensureClient(userId: string): Promise<DemoClient> {
    requireDemoGateway();
    // A short delay makes the demo progress state observable; no traffic is sent.
    await new Promise((resolve) => setTimeout(resolve, 650));
    return { clientId: `demo-client-${userId}` };
  },

  async revokeClient(_clientId: string): Promise<void> {
    requireDemoGateway();
    // Simulated gateway state only; this sends no traffic and closes no connections.
    await new Promise((resolve) => setTimeout(resolve, 180));
  },

  async getHealth(): Promise<GatewayHealth> {
    return {
      ingress: { state: "unconfigured", note: isDemoGatewayEnabled() ? "Демо-адаптер: ingress не проверяется" : "Шлюз не настроен" },
      upstream: { state: "unconfigured", note: "Разрешённый upstream не настроен" },
    };
  },
};
