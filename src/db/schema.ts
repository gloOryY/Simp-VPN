import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const orderStatusEnum = pgEnum("nightlink_order_status", [
  "pending",
  "cancelled",
  "paid",
  "provisioning",
  "provisioned",
  "provisioning_failed",
  "refunded",
]);

export const paymentStatusEnum = pgEnum("nightlink_payment_status", ["succeeded", "refunded"]);
export const entitlementStatusEnum = pgEnum("nightlink_entitlement_status", [
  "provisioning",
  "active",
  "expired",
  "support_required",
  "revoked",
]);
export const outboxStatusEnum = pgEnum("nightlink_outbox_status", [
  "pending",
  "running",
  "retry",
  "succeeded",
  "failed",
]);
export const outboxTypeEnum = pgEnum("nightlink_outbox_type", ["ensure_client", "revoke_client"]);
export const gatewayStateEnum = pgEnum("nightlink_gateway_state", ["unknown", "active", "revoked"]);
export const healthComponentEnum = pgEnum("nightlink_health_component", ["ingress", "upstream"]);
export const healthStateEnum = pgEnum("nightlink_health_state", [
  "unconfigured",
  "healthy",
  "degraded",
  "unreachable",
]);

export const users = pgTable(
  "users",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    telegramId: text("telegram_id").unique(),
    demoSessionHash: text("demo_session_hash"),
    displayName: text("display_name").notNull().default("Пользователь NightLink"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("users_demo_session_hash_uidx")
      .on(table.demoSessionHash)
      .where(sql`${table.demoSessionHash} is not null`),
  ],
);

export const plans = pgTable(
  "plans",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    code: text("code").notNull().unique(),
    title: text("title").notNull(),
    durationDays: integer("duration_days").notNull(),
    priceStars: integer("price_stars").notNull(),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("plans_duration_positive", sql`${table.durationDays} > 0`),
    check("plans_price_nonnegative", sql`${table.priceStars} >= 0`),
  ],
);

export const orders = pgTable(
  "orders",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    reference: text("reference").notNull().unique(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    planId: uuid("plan_id").notNull().references(() => plans.id, { onDelete: "restrict" }),
    planCodeSnapshot: text("plan_code_snapshot").notNull(),
    planTitleSnapshot: text("plan_title_snapshot").notNull(),
    durationDaysSnapshot: integer("duration_days_snapshot").notNull(),
    priceStarsSnapshot: integer("price_stars_snapshot").notNull(),
    requestKey: text("request_key"),
    currency: text("currency").notNull().default("XTR"),
    status: orderStatusEnum("status").notNull().default("pending"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (table) => [
    index("orders_user_created_idx").on(table.userId, table.createdAt),
    uniqueIndex("orders_user_request_key_uidx")
      .on(table.userId, table.requestKey)
      .where(sql`${table.requestKey} is not null`),
    check("orders_duration_positive", sql`${table.durationDaysSnapshot} > 0`),
    check("orders_price_nonnegative", sql`${table.priceStarsSnapshot} >= 0`),
  ],
);

export const payments = pgTable(
  "payments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orderId: uuid("order_id").notNull().references(() => orders.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    providerChargeId: text("provider_charge_id").notNull(),
    status: paymentStatusEnum("status").notNull().default("succeeded"),
    amountStars: integer("amount_stars").notNull(),
    currency: text("currency").notNull().default("XTR"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    refundedAt: timestamp("refunded_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("payments_order_uidx").on(table.orderId),
    uniqueIndex("payments_provider_charge_uidx").on(table.providerChargeId),
    check("payments_amount_nonnegative", sql`${table.amountStars} >= 0`),
  ],
);

export const entitlements = pgTable(
  "entitlements",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }).unique(),
    planId: uuid("plan_id").notNull().references(() => plans.id, { onDelete: "restrict" }),
    status: entitlementStatusEnum("status").notNull().default("provisioning"),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [index("entitlements_expiry_idx").on(table.status, table.expiresAt)],
);

export const entitlementGrants = pgTable(
  "entitlement_grants",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    entitlementId: uuid("entitlement_id").notNull().references(() => entitlements.id, { onDelete: "cascade" }),
    orderId: uuid("order_id").notNull().references(() => orders.id, { onDelete: "restrict" }).unique(),
    planId: uuid("plan_id").notNull().references(() => plans.id, { onDelete: "restrict" }),
    durationDays: integer("duration_days").notNull(),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [check("entitlement_grants_duration_positive", sql`${table.durationDays} > 0`)],
);

export const gatewayCredentials = pgTable(
  "gateway_credentials",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }).unique(),
    gatewayClientId: text("gateway_client_id").notNull().unique(),
    desiredState: gatewayStateEnum("desired_state").notNull().default("unknown"),
    observedState: gatewayStateEnum("observed_state").notNull().default("unknown"),
    lastAppliedAt: timestamp("last_applied_at", { withTimezone: true }),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
);

export const subscriptionUrls = pgTable(
  "subscription_urls",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }).unique(),
    tokenHash: text("token_hash").notNull().unique(),
    encryptedToken: text("encrypted_token").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    rotatedAt: timestamp("rotated_at", { withTimezone: true }).notNull().defaultNow(),
    lastAccessedAt: timestamp("last_accessed_at", { withTimezone: true }),
  },
);

export const outboxJobs = pgTable(
  "outbox_jobs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    type: outboxTypeEnum("type").notNull(),
    status: outboxStatusEnum("status").notNull().default("pending"),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    orderId: uuid("order_id").references(() => orders.id, { onDelete: "cascade" }),
    entitlementId: uuid("entitlement_id").references(() => entitlements.id, { onDelete: "cascade" }),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    attempts: integer("attempts").notNull().default(0),
    availableAt: timestamp("available_at", { withTimezone: true }).notNull().defaultNow(),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (table) => [index("outbox_ready_idx").on(table.status, table.availableAt)],
);

export const auditEvents = pgTable(
  "audit_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    orderId: uuid("order_id").references(() => orders.id, { onDelete: "set null" }),
    actor: text("actor").notNull().default("system"),
    eventType: text("event_type").notNull(),
    reference: text("reference"),
    details: jsonb("details").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("audit_events_user_created_idx").on(table.userId, table.createdAt)],
);

export const gatewayHealth = pgTable(
  "gateway_health",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    component: healthComponentEnum("component").notNull().unique(),
    state: healthStateEnum("state").notNull().default("unconfigured"),
    checkedAt: timestamp("checked_at", { withTimezone: true }).notNull().defaultNow(),
    latencyMs: integer("latency_ms"),
    note: text("note").notNull().default("Не настроено"),
  },
);
