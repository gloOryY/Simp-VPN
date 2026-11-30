const errorResponse = {
  description: "Consistent application error",
  content: {
    "application/json": {
      schema: { $ref: "#/components/schemas/ErrorResponse" },
    },
  },
};

const apiDocument = {
  openapi: "3.1.0",
  info: {
    title: "Simpsons VPN demo API",
    version: "0.1.0",
    description: "Contract with Telegram Mini App initData login and demo balance payment simulation; no live VPN or payment gateway.",
  },
  servers: [{ url: "/", description: "Current Simpsons VPN origin" }],
  paths: {
    "/api/config": {
      get: {
        summary: "Read demo flags and separate health states",
        responses: {
          "200": { description: "Runtime capabilities", content: { "application/json": { schema: { $ref: "#/components/schemas/AppConfig" } } } },
        },
      },
    },
    "/api/plans": {
      get: {
        summary: "List server-priced plans",
        responses: {
          "200": { description: "Active catalog", content: { "application/json": { schema: { $ref: "#/components/schemas/PlanCatalog" } } } },
          "429": errorResponse,
          "503": errorResponse,
        },
      },
    },
    "/api/auth/telegram": {
      post: {
        summary: "Exchange verified Telegram Mini App initData for the session cookie",
        description:
          "Server verifies the initData HMAC with TELEGRAM_BOT_TOKEN, checks auth_date freshness, then issues the shared HttpOnly session cookie.",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { type: "object", required: ["initData"], properties: { initData: { type: "string", maxLength: 8192 } } },
            },
          },
        },
        responses: {
          "200": { description: "Session created; HttpOnly cookie is set" },
          "400": errorResponse,
          "401": errorResponse,
          "404": errorResponse,
          "429": errorResponse,
        },
      },
    },
    "/api/demo/session": {
      post: {
        summary: "Create or resume a local-only demo session",
        responses: {
          "200": { description: "Demo session created; HttpOnly cookie is set" },
          "404": errorResponse,
          "429": errorResponse,
        },
      },
    },
    "/api/me": {
      get: {
        summary: "Read the current owner's profile and subscription",
        security: [{ SessionCookie: [] }],
        responses: {
          "200": { description: "Own account summary", content: { "application/json": { schema: { $ref: "#/components/schemas/MeResponse" } } } },
          "401": errorResponse,
          "404": errorResponse,
        },
      },
    },
    "/api/balance": { get: { summary: "Read RUB balance and ledger", security: [{ SessionCookie: [] }], responses: { "200": { description: "Balance in kopecks and recent transactions" }, "401": errorResponse } } },
    "/api/balance/topup": { post: { summary: "Simulate Platega or Rolly Pay top-up (development only)", security: [{ SessionCookie: [] }], parameters: [{ in: "header", name: "Idempotency-Key", required: true, schema: { type: "string", minLength: 16, maxLength: 80 } }], requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["amountKopecks", "provider"], properties: { amountKopecks: { type: "integer", minimum: 10000, maximum: 10000000 }, provider: { enum: ["platega", "rolly"] } } } } } }, responses: { "200": { description: "Simulated credit" }, "400": errorResponse, "403": errorResponse, "409": errorResponse } } },
    "/api/balance/promo": { post: { summary: "Redeem a demo promo code (development only)", security: [{ SessionCookie: [] }], requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["code"], properties: { code: { type: "string" } } } } } }, responses: { "200": { description: "Demo credit" }, "403": errorResponse, "409": errorResponse } } },
    "/api/referrals": { get: { summary: "Referral link, invitees and demo earnings", security: [{ SessionCookie: [] }], responses: { "200": { description: "Referral data" }, "401": errorResponse } } },
    "/api/referrals/partner": { post: { summary: "Submit partner application", security: [{ SessionCookie: [] }], requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["description"], properties: { description: { type: "string", minLength: 10, maxLength: 2000 }, channel: { type: "string" }, company: { type: "string" }, site: { type: "string" }, expectedReferrals: { type: "string" }, desiredPercent: { type: "string" } } } } } }, responses: { "201": { description: "Application saved" }, "409": errorResponse } } },
    "/api/profile": { get: { summary: "Read account and notification settings", security: [{ SessionCookie: [] }], responses: { "200": { description: "Profile" }, "401": errorResponse } }, put: { summary: "Save unverified email or notification preferences", security: [{ SessionCookie: [] }], requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { email: { type: ["string", "null"] }, notificationSettings: { type: "object", description: "All notification settings; delivery is not implemented" } } } } } }, responses: { "200": { description: "Saved" }, "400": errorResponse } } },
    "/api/orders": {
      post: {
        summary: "Create an owned order from a server catalog plan",
        security: [{ SessionCookie: [] }],
        parameters: [{ in: "header", name: "Idempotency-Key", required: false, schema: { type: "string", minLength: 16, maxLength: 80 } }],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/OrderCreateRequest" } } },
        },
        responses: {
          "201": { description: "Order created", content: { "application/json": { schema: { $ref: "#/components/schemas/OrderEnvelope" } } } },
          "200": { description: "Idempotent retry returned existing order" },
          "400": errorResponse,
          "401": errorResponse,
          "404": errorResponse,
        },
      },
    },
    "/api/orders/{id}": {
      parameters: [{ in: "path", name: "id", required: true, schema: { type: "string", format: "uuid" } }],
      get: {
        summary: "Read an order owned by the current session",
        security: [{ SessionCookie: [] }],
        responses: {
          "200": { description: "Owned order", content: { "application/json": { schema: { $ref: "#/components/schemas/OrderEnvelope" } } } },
          "401": errorResponse,
          "404": errorResponse,
        },
      },
    },
    "/api/orders/{id}/demo-pay": {
      parameters: [{ in: "path", name: "id", required: true, schema: { type: "string", format: "uuid" } }],
      post: {
        summary: "Run one explicitly labeled payment/provisioning scenario",
        security: [{ SessionCookie: [] }],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/DemoPaymentRequest" } } },
        },
        responses: {
          "200": { description: "Scenario result", content: { "application/json": { schema: { $ref: "#/components/schemas/DemoPaymentResponse" } } } },
          "400": errorResponse,
          "401": errorResponse,
          "404": errorResponse,
          "409": errorResponse,
        },
      },
    },
    "/api/orders/{id}/retry": {
      parameters: [{ in: "path", name: "id", required: true, schema: { type: "string", format: "uuid" } }],
      post: {
        summary: "Retry the owner's failed provisioning job without a second grant",
        security: [{ SessionCookie: [] }],
        responses: { "200": { description: "Retry state" }, "401": errorResponse, "404": errorResponse, "409": errorResponse },
      },
    },
    "/api/me/subscription": {
      get: {
        summary: "Read the owner's subscription and stable URL",
        security: [{ SessionCookie: [] }],
        responses: {
          "200": { description: "Subscription state", content: { "application/json": { schema: { $ref: "#/components/schemas/Subscription" } } } },
          "401": errorResponse,
        },
      },
    },
    "/api/me/subscription/rotate-url": {
      post: {
        summary: "Explicitly rotate the owner's personal URL",
        security: [{ SessionCookie: [] }],
        responses: { "200": { description: "New URL" }, "401": errorResponse, "409": errorResponse, "429": errorResponse },
      },
    },
    "/api/demo/expire": {
      post: {
        summary: "Local-only expiry and revocation simulator",
        security: [{ SessionCookie: [] }],
        responses: { "200": { description: "Expired demo subscription" }, "401": errorResponse, "429": errorResponse },
      },
    },
    "/sub/{token}": {
      parameters: [{ in: "path", name: "token", required: true, schema: { type: "string", minLength: 43, maxLength: 43 } }],
      get: {
        summary: "Fetch a personal, no-store demo subscription response",
        responses: {
          "200": { description: "Comment-only demo response; not an importable VPN profile", content: { "text/plain": { schema: { type: "string" } } } },
          "404": { description: "Unknown token", content: { "text/plain": { schema: { type: "string" } } } },
          "410": { description: "Inactive subscription", content: { "text/plain": { schema: { type: "string" } } } },
          "429": { description: "Rate limited", content: { "text/plain": { schema: { type: "string" } } } },
        },
      },
    },
    "/api/health": {
      get: { summary: "Check PostgreSQL liveness", responses: { "200": { description: "Database responds" }, "500": { description: "Database unavailable" } } },
    },
  },
  components: {
    securitySchemes: {
      SessionCookie: {
        type: "apiKey",
        in: "cookie",
        name: "nightlink_session",
        description: "Server-issued HttpOnly cookie for a verified Telegram initData login or the local demo login.",
      },
    },
    schemas: {
      ErrorResponse: {
        type: "object",
        required: ["error"],
        properties: {
          error: {
            type: "object",
            required: ["code", "message"],
            properties: { code: { type: "string" }, message: { type: "string" } },
          },
        },
      },
      Plan: {
        type: "object",
        required: ["id", "code", "title", "durationDays", "priceKopecks"],
        properties: {
          id: { type: "string", format: "uuid" },
          code: { type: "string" },
          title: { type: "string" },
          durationDays: { type: "integer", enum: [30, 60, 90] },
          priceKopecks: { type: "integer", minimum: 0 },
        },
      },
      PlanCatalog: {
        type: "object",
        required: ["currency", "plans"],
        properties: { currency: { const: "RUB" }, plans: { type: "array", items: { $ref: "#/components/schemas/Plan" } } },
      },
      OrderCreateRequest: {
        type: "object",
        required: ["planCode"],
        additionalProperties: false,
        properties: { planCode: { type: "string", maxLength: 40, description: "Catalog code only; client price/duration are ignored." } },
      },
      DemoPaymentRequest: {
        type: "object",
        required: ["scenario"],
        additionalProperties: false,
        properties: {
          scenario: { type: "string", enum: ["success", "cancelled", "provisioning_failure", "amount_mismatch"] },
        },
      },
      Order: {
        type: "object",
        required: ["id", "reference", "status", "plan", "priceKopecks", "currency"],
        properties: {
          id: { type: "string", format: "uuid" },
          reference: { type: "string" },
          status: { type: "string", enum: ["pending", "cancelled", "paid", "provisioning", "provisioned", "provisioning_failed", "refunded"] },
          plan: { type: "object", properties: { code: { type: "string" }, title: { type: "string" }, durationDays: { type: "integer" } } },
          priceKopecks: { type: ["integer", "null"], description: "RUB minor units; null for historical XTR orders" },
          legacyPriceStars: { type: ["integer", "null"] },
          currency: { enum: ["RUB", "XTR"] },
          createdAt: { type: "string", format: "date-time" },
          paidAt: { type: ["string", "null"], format: "date-time" },
        },
      },
      OrderEnvelope: { type: "object", properties: { order: { $ref: "#/components/schemas/Order" }, duplicate: { type: "boolean" } } },
      DemoPaymentResponse: {
        type: "object",
        properties: {
          order: { $ref: "#/components/schemas/Order" },
          provisioning: { type: ["object", "null"], properties: { status: { type: "string" }, lastError: { type: ["string", "null"] } } },
          duplicate: { type: "boolean" },
          demo: { const: true },
        },
      },
      HealthCheck: {
        type: "object",
        required: ["state", "note"],
        properties: { state: { type: "string", enum: ["unconfigured", "healthy", "degraded", "unreachable"] }, note: { type: "string" } },
      },
      Subscription: {
        type: "object",
        required: ["status", "plan", "startsAt", "expiresAt", "profileUrl", "credentialState", "health", "demo"],
        properties: {
          status: { type: "string", enum: ["none", "provisioning", "active", "expired", "support_required"] },
          plan: { type: ["object", "null"], properties: { title: { type: "string" }, durationDays: { type: "integer" } } },
          startsAt: { type: ["string", "null"], format: "date-time" },
          expiresAt: { type: ["string", "null"], format: "date-time" },
          profileUrl: { type: ["string", "null"], format: "uri", description: "Bearer URL returned only to its authenticated owner." },
          credentialState: { type: ["string", "null"] },
          health: { type: "object", properties: { ingress: { $ref: "#/components/schemas/HealthCheck" }, upstream: { $ref: "#/components/schemas/HealthCheck" } } },
          demo: { const: true },
        },
      },
      MeResponse: {
        type: "object",
        properties: {
          user: { type: "object", properties: { displayName: { type: "string" } } },
          subscription: { $ref: "#/components/schemas/Subscription" },
          lastOrder: { type: ["object", "null"], properties: { id: { type: "string", format: "uuid" }, reference: { type: "string" }, status: { type: "string" } } },
          retryOrder: { type: ["object", "null"], properties: { id: { type: "string", format: "uuid" }, reference: { type: "string" }, status: { type: "string" } } },
        },
      },
      AppConfig: {
        type: "object",
        properties: {
          product: { const: "Simpsons VPN" },
          environment: { const: "demo" },
          demoAuthEnabled: { type: "boolean" },
          demoPaymentsEnabled: { type: "boolean" },
          telegramAuthEnabled: { type: "boolean" },
          miniAppUrl: { type: ["string", "null"] },
          liveConnectivity: { const: false },
          health: { type: "object", properties: { ingress: { $ref: "#/components/schemas/HealthCheck" }, upstream: { $ref: "#/components/schemas/HealthCheck" } } },
        },
      },
    },
  },
} as const;

export const dynamic = "force-static";

export async function GET() {
  return Response.json(apiDocument, {
    headers: { "Cache-Control": "public, max-age=300, s-maxage=300", "X-Content-Type-Options": "nosniff" },
  });
}
