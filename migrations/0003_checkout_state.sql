ALTER TABLE "carts" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "carts" ADD COLUMN "constraints" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "confirmations" ADD COLUMN "revoked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "confirmations" ADD COLUMN "consumed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "confirmations" ADD COLUMN "challenge" uuid;--> statement-breakpoint
ALTER TABLE "order_items" ADD COLUMN "name" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "seconds_per_minute" integer DEFAULT 3 NOT NULL;--> statement-breakpoint
CREATE INDEX "confirmations_pending" ON "confirmations" USING btree ("user_id") WHERE "confirmations"."revoked_at" IS NULL AND "confirmations"."consumed_at" IS NULL;--> statement-breakpoint
ALTER TABLE "carts" ADD CONSTRAINT "cart_version_positive" CHECK ("carts"."version" > 0);--> statement-breakpoint
ALTER TABLE "confirmations" ADD CONSTRAINT "confirmation_terminal" CHECK ("confirmations"."revoked_at" IS NULL OR "confirmations"."consumed_at" IS NULL);--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "simulation_speed" CHECK ("orders"."seconds_per_minute" BETWEEN 1 AND 60);