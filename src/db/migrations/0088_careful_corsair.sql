CREATE TABLE "performance_insights" (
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
ALTER TABLE "post_metrics" ADD COLUMN "reach" integer;--> statement-breakpoint
ALTER TABLE "post_metrics" ADD COLUMN "saves" integer;--> statement-breakpoint
ALTER TABLE "post_metrics" ADD COLUMN "reposts" integer;--> statement-breakpoint
ALTER TABLE "post_metrics" ADD COLUMN "views" integer;--> statement-breakpoint
ALTER TABLE "post_metrics" ADD COLUMN "clicks" integer;--> statement-breakpoint
ALTER TABLE "post_metrics" ADD COLUMN "engagement_rate" double precision;--> statement-breakpoint
ALTER TABLE "post_metrics" ADD COLUMN "extra" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "post_metrics" ADD COLUMN "platform_updated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "post_metrics" ADD COLUMN "error" text;--> statement-breakpoint
ALTER TABLE "performance_insights" ADD CONSTRAINT "performance_insights_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "post_metrics_draft_source_uq" ON "post_metrics" USING btree ("draft_id","source") WHERE "post_metrics"."draft_id" is not null;