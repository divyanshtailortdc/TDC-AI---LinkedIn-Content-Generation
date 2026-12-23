-- Manual (and future automatic) engagement metrics for published posts.
-- Additive migration for Phase 2 LinkedIn Analytics & Insights.
-- Missing metrics remain NULL; never fabricated.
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
	ALTER TABLE "post_metrics" ADD CONSTRAINT "post_metrics_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
	WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "post_metrics" ADD CONSTRAINT "post_metrics_draft_id_post_drafts_id_fk" FOREIGN KEY ("draft_id") REFERENCES "public"."post_drafts"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
	WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "post_metrics" ADD CONSTRAINT "post_metrics_publication_id_linkedin_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."linkedin_publications"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
	WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "post_metrics_publication_source_uq" ON "post_metrics" USING btree ("publication_id","source") WHERE "post_metrics"."publication_id" is not null;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "post_metrics_account_platform_idx" ON "post_metrics" USING btree ("account_id","platform","recorded_at");
