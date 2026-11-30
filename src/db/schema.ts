import { sql } from "drizzle-orm";
import {
  AnyPgColumn,
  bigint,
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
export const balanceTxTypeEnum = pgEnum("nightlink_balance_tx_type", [
  "topup",
  "purchase",
  "refund",
  "promo",
  "referral_commission",
  "referral_bonus",
]);
export const balanceTxStatusEnum = pgEnum("nightlink_balance_tx_status", [
  "pending",
  "succeeded",
  "failed",
]);

export type NotificationSettings = {
  expiryReminder: boolean;
  expiryDays: number;
  trafficWarning: boolean;
  trafficPercent: number;
  lowBalance: boolean;
  news: boolean;
  promos: boolean;
};

export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  expiryReminder: true,
  expiryDays: 3,
  trafficWarning: true,
  trafficPercent: 80,
  lowBalance: false,
  news: true,
  promos: true,
};

export const users = pgTable(
  "users",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    telegramId: text("telegram_id").unique(),
    demoSessionHash: text("demo_session_hash"),
    displayName: text("display_name").notNull().default("Пользователь NightLink"),
    username: text("username"),
    email: text("email"),
    referralCode: text("referral_code").unique(),
    referredBy: uuid("referred_by").references((): AnyPgColumn => users.id, { onDelete: "set null" }),
    notificationSettings: jsonb("notification_settings")
      .$type<NotificationSettings>()
      .notNull()
      .default(sql`'{"expiryReminder": true, "expiryDays": 3, "trafficWarning": true, "trafficPercent": 80, "lowBalance": false, "news": true, "promos": true}'::jsonb`),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("users_demo_session_hash_uidx")
      .on(table.demoSessionHash)
      .where(sql`${table.demoSessionHash} is not null`),
    index("users_referred_by_idx").on(table.referredBy),
  ],
);

export const plans = pgTable(
  "plans",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    code: text("code").notNull().unique(),
    title: text("title").notNull(),
    durationDays: integer("duration_days").notNull(),
    legacyPriceStars: integer("price_stars"),
    /** Price in kopecks (RUB minor units). */
    priceKopecks: integer("price_kopecks").notNull(),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("plans_duration_positive", sql`${table.durationDays} > 0`),
    check("plans_price_nonnegative", sql`${table.priceKopecks} >= 0`),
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
    legacyPriceStarsSnapshot: integer("price_stars_snapshot"),
    /** Order price snapshot in kopecks (RUB minor units). */
    priceKopecksSnapshot: integer("price_kopecks_snapshot").notNull(),
    requestKey: text("request_key"),
    currency: text("currency").notNull().default("RUB"),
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
    check("orders_price_nonnegative", sql`${table.priceKopecksSnapshot} >= 0`),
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
    legacyAmountStars: integer("amount_stars"),
    /** Paid amount in kopecks (RUB minor units). */
    amountKopecks: integer("amount_kopecks").notNull(),
    currency: text("currency").notNull().default("RUB"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    refundedAt: timestamp("refunded_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("payments_order_uidx").on(table.orderId),
    uniqueIndex("payments_provider_charge_uidx").on(table.providerChargeId),
    check("payments_amount_nonnegative", sql`${table.amountKopecks} >= 0`),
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

/** Ruble account balance in kopecks; one row per user. */
export const balanceAccounts = pgTable("balance_accounts", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: uuid("user_id").notNull().unique().references(() => users.id, { onDelete: "cascade" }),
  amountKopecks: bigint("amount_kopecks", { mode: "number" }).notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Signed ledger: credits are positive, debits are negative. */
export const balanceTransactions = pgTable(
  "balance_transactions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    type: balanceTxTypeEnum("type").notNull(),
    status: balanceTxStatusEnum("status").notNull().default("pending"),
    amountKopecks: bigint("amount_kopecks", { mode: "number" }).notNull(),
    currency: text("currency").notNull().default("RUB"),
    provider: text("provider").notNull(),
    reference: text("reference").notNull().unique(),
    orderId: uuid("order_id").references(() => orders.id, { onDelete: "set null" }),
    description: text("description").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("balance_transactions_user_created_idx").on(table.userId, table.createdAt),
    check("balance_transactions_amount_nonzero", sql`${table.amountKopecks} != 0`),
  ],
);

export const promoCodes = pgTable(
  "promo_codes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    code: text("code").notNull().unique(),
    bonusKopecks: integer("bonus_kopecks").notNull(),
    maxUses: integer("max_uses"),
    usedCount: integer("used_count").notNull().default(0),
    isActive: boolean("is_active").notNull().default(true),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [check("promo_bonus_nonnegative", sql`${table.bonusKopecks} >= 0`)],
);

export const promoRedemptions = pgTable(
  "promo_redemptions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    promoId: uuid("promo_id").notNull().references(() => promoCodes.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    amountKopecks: integer("amount_kopecks").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("promo_redemptions_promo_user_uidx").on(table.promoId, table.userId)],
);

export const referralRewards = pgTable(
  "referral_rewards",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** Who receives the money. */
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    /** The invited user the reward is tied to; commission rows repeat per top-up. */
    referredUserId: uuid("referred_user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    amountKopecks: integer("amount_kopecks").notNull(),
    status: text("status").notNull().default("credited"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("referral_rewards_user_idx").on(table.userId),
    index("referral_rewards_referred_idx").on(table.referredUserId),
    check("referral_rewards_kind_valid", sql`${table.kind} in ('commission', 'referrer_bonus', 'invitee_bonus')`),
    check("referral_rewards_amount_nonnegative", sql`${table.amountKopecks} >= 0`),
  ],
);

/** Deep-link claims from the bot /start refCODE flow before the user registers. */
export const referralClaims = pgTable(
  "referral_claims",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    telegramId: text("telegram_id").notNull().unique(),
    referralCode: text("referral_code").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
);

export const partnerApplications = pgTable(
  "partner_applications",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id").notNull().unique().references(() => users.id, { onDelete: "cascade" }),
    company: text("company"),
    channel: text("channel"),
    site: text("site"),
    description: text("description"),
    expectedReferrals: text("expected_referrals"),
    desiredPercent: text("desired_percent"),
    status: text("status").notNull().default("submitted"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
);

/** Admin-managed upstream credentials are encrypted, never sent to clients. */
export const upstreamSources = pgTable("upstream_sources", {
  id: uuid("id").defaultRandom().primaryKey(),
  label: text("label").notNull(),
  createdBy: uuid("created_by").notNull().references(() => users.id, { onDelete: "restrict" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const upstreamOutbounds = pgTable("upstream_outbounds", {
  id: uuid("id").defaultRandom().primaryKey(),
  sourceId: uuid("source_id").notNull().references(() => upstreamSources.id, { onDelete: "cascade" }),
  encryptedLink: text("encrypted_link").notNull(),
  fingerprint: text("fingerprint").notNull().unique(),
  protocol: text("protocol").notNull(),
  transport: text("transport").notNull(),
  label: text("label").notNull(),
  region: text("region").notNull().default(""),
  status: text("status").notNull().default("unverified"),
  enabled: boolean("enabled").notNull().default(false),
  lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
  lastError: text("last_error"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
