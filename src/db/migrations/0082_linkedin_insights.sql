-- Dedicated LinkedIn research & content intelligence cache (src/lib/linkedin-insights).
-- Additive and isolated to LinkedIn: one row per identity, keeping research
-- briefs, verified source references, retrieval dates and expiration metadata.
CREATE TABLE IF NOT EXISTS "linkedin_insights" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"status" varchar(20) DEFAULT 'idle' NOT NULL,
	"context_hash" varchar(64),
	"brief" jsonb,
	"sources" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"queries" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"counts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"model_used" text,
	"error" text,
	"started_at" timestamp with time zone,
	"fetched_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "linkedin_insights_account_id_unique" UNIQUE("account_id"),
	CONSTRAINT "linkedin_insights_status_check" CHECK ("linkedin_insights"."status" in ('idle', 'refreshing', 'ready', 'failed'))
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "linkedin_insights" ADD CONSTRAINT "linkedin_insights_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
	WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "linkedin_insights_status_expires_idx" ON "linkedin_insights" USING btree ("status","expires_at");
