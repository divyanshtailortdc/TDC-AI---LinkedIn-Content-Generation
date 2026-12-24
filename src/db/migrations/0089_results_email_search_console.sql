-- The weekly results email (email_preferences) and Google Search Console for
-- blogs (search_console_connections, blog_search_results). Safe to repeat.
CREATE TABLE IF NOT EXISTS "blog_search_results" (
	"blog_id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"site_url" text NOT NULL,
	"page_url" text NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	"clicks" integer DEFAULT 0 NOT NULL,
	"impressions" integer DEFAULT 0 NOT NULL,
	"ctr" double precision,
	"position" double precision,
	"week_clicks" integer DEFAULT 0 NOT NULL,
	"week_impressions" integer DEFAULT 0 NOT NULL,
	"queries" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"fetched_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "email_preferences" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"weekly_results" boolean DEFAULT true NOT NULL,
	"weekly_results_checked_at" timestamp with time zone,
	"weekly_results_sent_at" timestamp with time zone,
	"unsubscribe_token" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "email_preferences_unsubscribe_token_unique" UNIQUE("unsubscribe_token")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "search_console_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"connected_by" uuid,
	"google_email" text,
	"refresh_token" text NOT NULL,
	"sites" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"site_url" text,
	"status" varchar(20) DEFAULT 'connected' NOT NULL,
	"last_error" text,
	"last_synced_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "search_console_connections_account_id_unique" UNIQUE("account_id"),
	CONSTRAINT "search_console_connections_status_check" CHECK ("search_console_connections"."status" in ('connected', 'expired'))
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "blog_search_results" ADD CONSTRAINT "blog_search_results_blog_id_blogs_id_fk" FOREIGN KEY ("blog_id") REFERENCES "public"."blogs"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "blog_search_results" ADD CONSTRAINT "blog_search_results_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "email_preferences" ADD CONSTRAINT "email_preferences_user_id_auth_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."auth_users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "search_console_connections" ADD CONSTRAINT "search_console_connections_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "search_console_connections" ADD CONSTRAINT "search_console_connections_connected_by_auth_users_id_fk" FOREIGN KEY ("connected_by") REFERENCES "public"."auth_users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "blog_search_results_account_idx" ON "blog_search_results" USING btree ("account_id");