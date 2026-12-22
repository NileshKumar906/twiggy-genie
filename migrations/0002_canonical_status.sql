-- Rename labels in place: existing rows, default and cancellation check keep their enum OIDs.
ALTER TYPE "public"."order_status" RENAME VALUE 'placed' TO 'PLACED';--> statement-breakpoint
ALTER TYPE "public"."order_status" RENAME VALUE 'preparing' TO 'PREPARING';--> statement-breakpoint
ALTER TYPE "public"."order_status" RENAME VALUE 'out_for_delivery' TO 'OUT_FOR_DELIVERY';--> statement-breakpoint
ALTER TYPE "public"."order_status" RENAME VALUE 'delivered' TO 'DELIVERED';--> statement-breakpoint
ALTER TYPE "public"."order_status" RENAME VALUE 'cancelled' TO 'CANCELLED';--> statement-breakpoint
ALTER TYPE "public"."order_status" ADD VALUE 'ACCEPTED' AFTER 'PLACED';
