CREATE TABLE "learning_signals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"kind" varchar(20) NOT NULL,
	"surface" varchar(10) NOT NULL,
	"platform" varchar(30),
	"subject_id" uuid,
	"dedupe_key" text NOT NULL,
	"before" text,
	"after" text,
	"note" text,
	"features" jsonb,
	"occurred_at" timestamp with time zone NOT NULL,
	"distilled_at" timestamp with time zone,
	"outcome" varchar(12),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "learning_signals_kind_check" CHECK ("learning_signals"."kind" in ('post_edit', 'post_instruction', 'post_approved', 'post_rejected', 'idea_approved', 'idea_rejected', 'blog_edit', 'blog_instruction')),
	CONSTRAINT "learning_signals_surface_check" CHECK ("learning_signals"."surface" in ('ideas', 'posts', 'blogs')),
	CONSTRAINT "learning_signals_outcome_check" CHECK ("learning_signals"."outcome" is null or "learning_signals"."outcome" in ('preference', 'one_off', 'unclear', 'trivial', 'counted'))
);
--> statement-breakpoint
CREATE TABLE "writing_preferences" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"key" text,
	"category" varchar(12) NOT NULL,
	"rule" text NOT NULL,
	"origin" varchar(10) NOT NULL,
	"status" varchar(10) NOT NULL,
	"surfaces" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"platforms" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"evidence" jsonb DEFAULT '{"signals":[],"subjects":[],"examples":[]}'::jsonb NOT NULL,
	"support" integer DEFAULT 0 NOT NULL,
	"contradictions" integer DEFAULT 0 NOT NULL,
	"from_words" boolean DEFAULT false NOT NULL,
	"user_edited" boolean DEFAULT false NOT NULL,
	"last_evidence_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "writing_preferences_category_check" CHECK ("writing_preferences"."category" in ('hook', 'tone', 'wording', 'structure', 'length', 'formatting', 'cta', 'content')),
	CONSTRAINT "writing_preferences_origin_check" CHECK ("writing_preferences"."origin" in ('learned', 'pattern', 'user')),
	CONSTRAINT "writing_preferences_status_check" CHECK ("writing_preferences"."status" in ('active', 'candidate', 'off', 'retired'))
);
--> statement-breakpoint
CREATE TABLE "writing_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"reset_at" timestamp with time zone,
	"harvested_at" timestamp with time zone,
	"distilled_at" timestamp with time zone,
	"version" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "writing_profiles_account_id_unique" UNIQUE("account_id")
);
--> statement-breakpoint
ALTER TABLE "post_drafts" ADD COLUMN "guidance" jsonb;--> statement-breakpoint
ALTER TABLE "learning_signals" ADD CONSTRAINT "learning_signals_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "writing_preferences" ADD CONSTRAINT "writing_preferences_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "writing_profiles" ADD CONSTRAINT "writing_profiles_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "learning_signals_account_key_uq" ON "learning_signals" USING btree ("account_id","dedupe_key");--> statement-breakpoint
CREATE INDEX "learning_signals_account_pending_idx" ON "learning_signals" USING btree ("account_id","distilled_at");--> statement-breakpoint
CREATE INDEX "learning_signals_account_occurred_idx" ON "learning_signals" USING btree ("account_id","occurred_at");--> statement-breakpoint
CREATE INDEX "writing_preferences_account_idx" ON "writing_preferences" USING btree ("account_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "writing_preferences_account_key_uq" ON "writing_preferences" USING btree ("account_id","key") WHERE "writing_preferences"."key" is not null;