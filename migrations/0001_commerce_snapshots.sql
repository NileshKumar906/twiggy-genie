-- Statements reordered by hand: drop the dependent key first, add the referenced key first.
CREATE TYPE "public"."order_status" AS ENUM('placed', 'preparing', 'out_for_delivery', 'delivered', 'cancelled');--> statement-breakpoint
ALTER TABLE "orders" DROP CONSTRAINT "orders_user_id_confirmation_id_confirmations_user_id_id_fk";--> statement-breakpoint
ALTER TABLE "confirmations" DROP CONSTRAINT "confirmations_user_id_id_unique";--> statement-breakpoint
ALTER TABLE "carts" ADD COLUMN "restaurant_id" text;--> statement-breakpoint
ALTER TABLE "confirmations" ADD COLUMN "snapshot" jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "confirmations" ADD COLUMN "total" integer NOT NULL;--> statement-breakpoint
ALTER TABLE "confirmations" ADD COLUMN "reconfirmed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "cart_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "status" "order_status" DEFAULT 'placed' NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "destination" jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "eta_minutes" integer NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "cancelled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "carts" ADD CONSTRAINT "carts_restaurant_id_restaurants_id_fk" FOREIGN KEY ("restaurant_id") REFERENCES "public"."restaurants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "confirmations" ADD CONSTRAINT "confirmations_user_id_cart_id_id_unique" UNIQUE("user_id","cart_id","id");--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_confirmation_fk" FOREIGN KEY ("user_id","cart_id","confirmation_id") REFERENCES "public"."confirmations"("user_id","cart_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_cart_id_unique" UNIQUE("cart_id");--> statement-breakpoint
ALTER TABLE "confirmations" ADD CONSTRAINT "confirmation_total" CHECK ("confirmations"."total" > 0);--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "order_eta" CHECK ("orders"."eta_minutes" > 0);--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "order_cancelled" CHECK (("orders"."status" = 'cancelled') = ("orders"."cancelled_at" IS NOT NULL));
