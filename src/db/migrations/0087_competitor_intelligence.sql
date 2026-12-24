-- Competitor Content Intelligence, the Content Gap Finder and identity-level
-- AI capability switches (src/lib/competitors, src/lib/content-gaps,
-- src/lib/ai-skills). Additive only, and every statement is safe to repeat.
CREATE TABLE IF NOT EXISTS "competitor_insights" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"status" varchar(20) DEFAULT 'idle' NOT NULL,
	"competitors_hash" varchar(64),
	"competitor_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"brief" jsonb,
	"sources" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"coverage" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"counts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"model_used" text,
	"error" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"requested_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"fetched_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "competitor_insights_account_id_unique" UNIQUE("account_id"),
	CONSTRAINT "competitor_insights_status_check" CHECK ("competitor_insights"."status" in ('idle', 'refreshing', 'ready', 'failed'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "competitors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"name" varchar(120) NOT NULL,
	"website_url" text,
	"profiles" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"notes" varchar(500) DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "post_drafts" ADD COLUMN IF NOT EXISTS "gap_analysis" jsonb;--> statement-breakpoint
ALTER TABLE "ideas" ADD COLUMN IF NOT EXISTS "opportunity" jsonb;--> statement-breakpoint
ALTER TABLE "ideas" ADD COLUMN IF NOT EXISTS "gap_analysis" jsonb;--> statement-breakpoint
ALTER TABLE "preferences" ADD COLUMN IF NOT EXISTS "ai_skills" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "competitor_insights" ADD CONSTRAINT "competitor_insights_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
	WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "competitors" ADD CONSTRAINT "competitors_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
	WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "competitors_account_idx" ON "competitors" USING btree ("account_id","created_at");
