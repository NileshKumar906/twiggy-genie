CREATE TABLE "genie_approvals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" uuid NOT NULL,
	"proof_id" uuid NOT NULL,
	"first_at" timestamp with time zone,
	"second_id" uuid,
	"second_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "genie_approvals_proof_id_unique" UNIQUE("proof_id"),
	CONSTRAINT "genie_approvals_second_id_unique" UNIQUE("second_id")
);
--> statement-breakpoint
CREATE TABLE "groq_reservations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"model" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"tokens" integer NOT NULL,
	"settled_at" timestamp with time zone,
	"blocked_until" timestamp with time zone,
	"requests_left" integer,
	"requests_reset" timestamp with time zone,
	"tokens_left" integer,
	"tokens_reset" timestamp with time zone,
	CONSTRAINT "reserved_positive" CHECK ("groq_reservations"."tokens" > 0)
);
--> statement-breakpoint
ALTER TABLE "genie_approvals" ADD CONSTRAINT "genie_approvals_session_id_tokens_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."tokens"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "genie_approvals" ADD CONSTRAINT "genie_approvals_proof_id_confirmations_id_fk" FOREIGN KEY ("proof_id") REFERENCES "public"."confirmations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "approval_age" ON "genie_approvals" USING btree ("created_at");