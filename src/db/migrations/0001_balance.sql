CREATE TYPE "public"."nightlink_balance_tx_status" AS ENUM('pending', 'succeeded', 'failed');
--> statement-breakpoint
CREATE TYPE "public"."nightlink_balance_tx_type" AS ENUM('topup', 'purchase', 'refund', 'promo', 'referral_commission', 'referral_bonus');
--> statement-breakpoint
CREATE TABLE "balance_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"amount_kopecks" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "balance_accounts_user_id_unique" UNIQUE("user_id")
);
--> statement-breakpoint
CREATE TABLE "balance_transactions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"type" "nightlink_balance_tx_type" NOT NULL,
	"status" "nightlink_balance_tx_status" DEFAULT 'pending' NOT NULL,
	"amount_kopecks" bigint NOT NULL,
	"currency" text DEFAULT 'RUB' NOT NULL,
	"provider" text NOT NULL,
	"reference" text NOT NULL,
	"order_id" uuid,
	"description" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "balance_transactions_reference_unique" UNIQUE("reference"),
	CONSTRAINT "balance_transactions_amount_nonzero" CHECK ("balance_transactions"."amount_kopecks" != 0)
);
--> statement-breakpoint
CREATE TABLE "partner_applications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"company" text,
	"channel" text,
	"site" text,
	"description" text,
	"expected_referrals" text,
	"desired_percent" text,
	"status" text DEFAULT 'submitted' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "partner_applications_user_id_unique" UNIQUE("user_id")
);
--> statement-breakpoint
CREATE TABLE "promo_codes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"bonus_kopecks" integer NOT NULL,
	"max_uses" integer,
	"used_count" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "promo_codes_code_unique" UNIQUE("code"),
	CONSTRAINT "promo_bonus_nonnegative" CHECK ("promo_codes"."bonus_kopecks" >= 0)
);
--> statement-breakpoint
CREATE TABLE "promo_redemptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"promo_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"amount_kopecks" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "referral_claims" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"telegram_id" text NOT NULL,
	"referral_code" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "referral_claims_telegram_id_unique" UNIQUE("telegram_id")
);
--> statement-breakpoint
CREATE TABLE "referral_rewards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"referred_user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"amount_kopecks" integer NOT NULL,
	"status" text DEFAULT 'credited' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "referral_rewards_kind_valid" CHECK ("referral_rewards"."kind" in ('commission', 'referrer_bonus', 'invitee_bonus')),
	CONSTRAINT "referral_rewards_amount_nonnegative" CHECK ("referral_rewards"."amount_kopecks" >= 0)
);
--> statement-breakpoint
ALTER TABLE "balance_accounts" ADD CONSTRAINT "balance_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "balance_transactions" ADD CONSTRAINT "balance_transactions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "balance_transactions" ADD CONSTRAINT "balance_transactions_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "partner_applications" ADD CONSTRAINT "partner_applications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "promo_redemptions" ADD CONSTRAINT "promo_redemptions_promo_id_promo_codes_id_fk" FOREIGN KEY ("promo_id") REFERENCES "public"."promo_codes"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "promo_redemptions" ADD CONSTRAINT "promo_redemptions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "referral_rewards" ADD CONSTRAINT "referral_rewards_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "referral_rewards" ADD CONSTRAINT "referral_rewards_referred_user_id_users_id_fk" FOREIGN KEY ("referred_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "balance_transactions_user_created_idx" ON "balance_transactions" USING btree ("user_id","created_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "promo_redemptions_promo_user_uidx" ON "promo_redemptions" USING btree ("promo_id","user_id");
--> statement-breakpoint
CREATE INDEX "referral_rewards_user_idx" ON "referral_rewards" USING btree ("user_id");
--> statement-breakpoint
CREATE INDEX "referral_rewards_referred_idx" ON "referral_rewards" USING btree ("referred_user_id");
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "username" text, ADD COLUMN "email" text, ADD COLUMN "referral_code" text UNIQUE, ADD COLUMN "referred_by" uuid REFERENCES "users"("id") ON DELETE SET NULL, ADD COLUMN "notification_settings" jsonb NOT NULL DEFAULT '{"expiryReminder":true,"expiryDays":3,"trafficWarning":true,"trafficPercent":80,"lowBalance":false,"news":true,"promos":true}'::jsonb;
--> statement-breakpoint
CREATE INDEX "users_referred_by_idx" ON "users" ("referred_by");
--> statement-breakpoint
ALTER TABLE "plans" ALTER COLUMN "price_stars" DROP NOT NULL, ADD COLUMN "price_kopecks" integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE "plans" DROP CONSTRAINT "plans_price_nonnegative", ADD CONSTRAINT "plans_price_nonnegative" CHECK (price_kopecks >= 0);
--> statement-breakpoint
UPDATE "plans" SET "price_kopecks" = CASE "code" WHEN '30-days' THEN 29900 WHEN '60-days' THEN 49900 WHEN '90-days' THEN 69900 ELSE 0 END, "is_active" = CASE WHEN "code" IN ('30-days','60-days','90-days') THEN "is_active" ELSE false END;
--> statement-breakpoint
ALTER TABLE "plans" ALTER COLUMN "price_kopecks" DROP DEFAULT;
--> statement-breakpoint
ALTER TABLE "orders" ALTER COLUMN "price_stars_snapshot" DROP NOT NULL, ADD COLUMN "price_kopecks_snapshot" integer NOT NULL DEFAULT 0, ALTER COLUMN "currency" SET DEFAULT 'RUB';
--> statement-breakpoint
ALTER TABLE "orders" DROP CONSTRAINT "orders_price_nonnegative", ADD CONSTRAINT "orders_price_nonnegative" CHECK (price_kopecks_snapshot >= 0);
--> statement-breakpoint
ALTER TABLE "orders" ALTER COLUMN "price_kopecks_snapshot" DROP DEFAULT;
--> statement-breakpoint
ALTER TABLE "payments" ALTER COLUMN "amount_stars" DROP NOT NULL, ADD COLUMN "amount_kopecks" integer NOT NULL DEFAULT 0, ALTER COLUMN "currency" SET DEFAULT 'RUB';
--> statement-breakpoint
ALTER TABLE "payments" DROP CONSTRAINT "payments_amount_nonnegative", ADD CONSTRAINT "payments_amount_nonnegative" CHECK (amount_kopecks >= 0);
--> statement-breakpoint
ALTER TABLE "payments" ALTER COLUMN "amount_kopecks" DROP DEFAULT;
