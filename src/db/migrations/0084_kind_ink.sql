-- The same tables as 0082_linkedin_insights and 0083_post_metrics, written
-- by drizzle-kit to record its snapshot. Every statement is safe to repeat,
-- so a database that ran 0082 and 0083 runs this without error.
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
CREATE TABLE IF NOT EXISTS "post_metrics" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"draft_id" uuid,
	"publication_id" uuid,
	"platform" varchar(30) DEFAULT 'linkedin' NOT NULL,
	"source" varchar(20) DEFAULT 'manual' NOT NULL,
	"impressions" integer,
	"reactions" integer,
	"comments" integer,
	"shares" integer,
	"notes" text,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "post_metrics_source_check" CHECK ("post_metrics"."source" in ('manual', 'automatic'))
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "linkedin_insights" ADD CONSTRAINT "linkedin_insights_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
	WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "post_metrics" ADD CONSTRAINT "post_metrics_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
	WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "post_metrics" ADD CONSTRAINT "post_metrics_draft_id_post_drafts_id_fk" FOREIGN KEY ("draft_id") REFERENCES "public"."post_drafts"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
	WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "post_metrics" ADD CONSTRAINT "post_metrics_publication_id_linkedin_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."linkedin_publications"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
	WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "linkedin_insights_status_expires_idx" ON "linkedin_insights" USING btree ("status","expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "post_metrics_publication_source_uq" ON "post_metrics" USING btree ("publication_id","source") WHERE "post_metrics"."publication_id" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "post_metrics_account_platform_idx" ON "post_metrics" USING btree ("account_id","platform","recorded_at");