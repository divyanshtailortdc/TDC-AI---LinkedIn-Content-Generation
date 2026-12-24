-- Post performance (src/lib/performance): more of what Buffer reports on
-- post_metrics, one row per post and source, and what each platform's
-- results taught (performance_insights). Idempotent: some databases had
-- these changes applied by hand (as 0085/0087_post_performance) before this
-- migration was generated.
CREATE TABLE IF NOT EXISTS "performance_insights" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"platform" varchar(30) NOT NULL,
	"status" varchar(20) DEFAULT 'not_enough' NOT NULL,
	"posts_with_results" integer DEFAULT 0 NOT NULL,
	"stats" jsonb,
	"ranking" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"summary" text,
	"lessons" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"dismissed" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"input_hash" varchar(64),
	"model_used" text,
	"error" text,
	"learned_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "performance_insights_account_platform_uq" UNIQUE("account_id","platform"),
	CONSTRAINT "performance_insights_status_check" CHECK ("performance_insights"."status" in ('ready', 'not_enough', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "post_metrics" ADD COLUMN IF NOT EXISTS "reach" integer;--> statement-breakpoint
ALTER TABLE "post_metrics" ADD COLUMN IF NOT EXISTS "saves" integer;--> statement-breakpoint
ALTER TABLE "post_metrics" ADD COLUMN IF NOT EXISTS "reposts" integer;--> statement-breakpoint
ALTER TABLE "post_metrics" ADD COLUMN IF NOT EXISTS "views" integer;--> statement-breakpoint
ALTER TABLE "post_metrics" ADD COLUMN IF NOT EXISTS "clicks" integer;--> statement-breakpoint
ALTER TABLE "post_metrics" ADD COLUMN IF NOT EXISTS "engagement_rate" double precision;--> statement-breakpoint
ALTER TABLE "post_metrics" ADD COLUMN IF NOT EXISTS "extra" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "post_metrics" ADD COLUMN IF NOT EXISTS "platform_updated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "post_metrics" ADD COLUMN IF NOT EXISTS "error" text;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "performance_insights" ADD CONSTRAINT "performance_insights_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
-- Before the index: keep the newest row of a post and source.
DELETE FROM "post_metrics" a
USING "post_metrics" b
WHERE a."draft_id" IS NOT NULL
	AND a."draft_id" = b."draft_id"
	AND a."source" = b."source"
	AND (a."recorded_at", a."id") < (b."recorded_at", b."id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "post_metrics_draft_source_uq" ON "post_metrics" USING btree ("draft_id","source") WHERE "post_metrics"."draft_id" is not null;
