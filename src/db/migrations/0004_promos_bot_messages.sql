CREATE TABLE "bot_broadcast_drafts" (
	"admin_telegram_id" text PRIMARY KEY NOT NULL,
	"source_chat_id" text NOT NULL,
	"source_message_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bot_broadcasts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"admin_telegram_id" text NOT NULL,
	"source_chat_id" text NOT NULL,
	"source_message_id" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bot_chats" (
	"telegram_id" text PRIMARY KEY NOT NULL,
	"ads_enabled" boolean DEFAULT true NOT NULL,
	"reminders_enabled" boolean DEFAULT true NOT NULL,
	"blocked" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bot_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" text NOT NULL,
	"telegram_id" text NOT NULL,
	"kind" text NOT NULL,
	"spin_id" uuid,
	"broadcast_id" uuid,
	"available_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "bot_deliveries_key_unique" UNIQUE("key"),
	CONSTRAINT "bot_delivery_kind_valid" CHECK (("bot_deliveries"."kind" = 'roulette' and "bot_deliveries"."spin_id" is not null and "bot_deliveries"."broadcast_id" is null) or ("bot_deliveries"."kind" = 'broadcast' and "bot_deliveries"."spin_id" is null and "bot_deliveries"."broadcast_id" is not null)),
	CONSTRAINT "bot_delivery_status_valid" CHECK ("bot_deliveries"."status" in ('pending','sending','sent','failed','skipped'))
);
--> statement-breakpoint
CREATE TABLE "discount_promo_codes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"percent" integer NOT NULL,
	"max_uses" integer NOT NULL,
	"used_count" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "discount_promo_codes_code_unique" UNIQUE("code"),
	CONSTRAINT "discount_promo_limits" CHECK ("discount_promo_codes"."percent" between 1 and 99 and "discount_promo_codes"."max_uses" > 0 and "discount_promo_codes"."used_count" between 0 and "discount_promo_codes"."max_uses")
);
--> statement-breakpoint
CREATE TABLE "discount_promo_redemptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"promo_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "bot_deliveries" ADD CONSTRAINT "bot_deliveries_spin_id_roulette_spins_id_fk" FOREIGN KEY ("spin_id") REFERENCES "public"."roulette_spins"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_deliveries" ADD CONSTRAINT "bot_deliveries_broadcast_id_bot_broadcasts_id_fk" FOREIGN KEY ("broadcast_id") REFERENCES "public"."bot_broadcasts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discount_promo_codes" ADD CONSTRAINT "discount_promo_codes_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discount_promo_redemptions" ADD CONSTRAINT "discount_promo_redemptions_promo_id_discount_promo_codes_id_fk" FOREIGN KEY ("promo_id") REFERENCES "public"."discount_promo_codes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discount_promo_redemptions" ADD CONSTRAINT "discount_promo_redemptions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "bot_broadcast_source_uidx" ON "bot_broadcasts" USING btree ("source_chat_id","source_message_id");--> statement-breakpoint
CREATE INDEX "bot_deliveries_due_idx" ON "bot_deliveries" USING btree ("status","available_at");--> statement-breakpoint
CREATE UNIQUE INDEX "discount_promo_user_uidx" ON "discount_promo_redemptions" USING btree ("promo_id","user_id");--> statement-breakpoint
CREATE INDEX "discount_promo_user_idx" ON "discount_promo_redemptions" USING btree ("user_id");