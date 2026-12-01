CREATE TABLE "roulette_spins" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"value" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"discount_expires_at" timestamp with time zone,
	CONSTRAINT "roulette_prize_valid" CHECK (("roulette_spins"."kind" = 'empty' and "roulette_spins"."value" = 0) or ("roulette_spins"."kind" = 'discount' and "roulette_spins"."value" in (1,3,5,10,15,20)) or ("roulette_spins"."kind" = 'cash' and "roulette_spins"."value" in (1,2,3,4,5,10,15,20,50,100)))
);
--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "discount_percent" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "discount_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "roulette_spins" ADD CONSTRAINT "roulette_spins_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "roulette_spins_user_time_idx" ON "roulette_spins" USING btree ("user_id","created_at");