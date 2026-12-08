-- Postiz as a second publishing provider beside Buffer (docs/POSTIZ.md).
-- Additive only: every existing connection and publication becomes Buffer's
-- through the column defaults, and no user has a publishing_settings row, which
-- means Buffer. Nothing is deleted or rewritten. Idempotent.
CREATE TABLE IF NOT EXISTS "publishing_settings" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"active_provider" varchar(20) DEFAULT 'buffer' NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"switched_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "publishing_settings_active_provider_check" CHECK ("publishing_settings"."active_provider" in ('buffer', 'postiz'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "postiz_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"postiz_org_id" text,
	"api_key" text,
	"status" varchar(20) DEFAULT 'connected' NOT NULL,
	"last_error" text,
	"connected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_synced_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "postiz_connections_user_unique" UNIQUE("user_id"),
	CONSTRAINT "postiz_connections_status_check" CHECK ("postiz_connections"."status" in ('connected', 'expired', 'disconnected'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "postiz_channels" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"connection_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"integration_id" text NOT NULL,
	"identifier" varchar(40) NOT NULL,
	"name" text NOT NULL,
	"avatar_url" text,
	"profile" text,
	"disabled" boolean DEFAULT false NOT NULL,
	"removed_at" timestamp with time zone,
	"last_synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "postiz_channels_connection_integration_unique" UNIQUE("connection_id","integration_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "postiz_channel_exclusions" (
	"account_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"integration_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "postiz_channel_exclusions_pk" PRIMARY KEY("account_id","integration_id")
);
--> statement-breakpoint
ALTER TABLE "linkedin_connections" ADD COLUMN IF NOT EXISTS "publishing_provider" varchar(20) DEFAULT 'buffer' NOT NULL;--> statement-breakpoint
ALTER TABLE "linkedin_connections" ADD COLUMN IF NOT EXISTS "postiz_connection_id" uuid;--> statement-breakpoint
ALTER TABLE "linkedin_publications" ADD COLUMN IF NOT EXISTS "publishing_provider" varchar(20) DEFAULT 'buffer' NOT NULL;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "publishing_settings" ADD CONSTRAINT "publishing_settings_user_id_auth_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."auth_users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "postiz_connections" ADD CONSTRAINT "postiz_connections_user_id_auth_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."auth_users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "postiz_channels" ADD CONSTRAINT "postiz_channels_connection_id_postiz_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."postiz_connections"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "postiz_channels" ADD CONSTRAINT "postiz_channels_user_id_auth_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."auth_users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "postiz_channel_exclusions" ADD CONSTRAINT "postiz_channel_exclusions_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "postiz_channel_exclusions" ADD CONSTRAINT "postiz_channel_exclusions_user_id_auth_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."auth_users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "linkedin_connections" ADD CONSTRAINT "linkedin_connections_postiz_connection_fk" FOREIGN KEY ("postiz_connection_id") REFERENCES "public"."postiz_connections"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "linkedin_connections" ADD CONSTRAINT "linkedin_connections_publishing_provider_check" CHECK ("linkedin_connections"."publishing_provider" in ('buffer', 'postiz'));
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "linkedin_publications" ADD CONSTRAINT "linkedin_publications_publishing_provider_check" CHECK ("linkedin_publications"."publishing_provider" in ('buffer', 'postiz'));
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
-- One connection per identity, network and provider. Every existing row is
-- Buffer's, so the old one-per-identity-and-network rows satisfy the new key;
-- it is added before the old one is dropped, so the table is never unguarded.
DO $$ BEGIN
	ALTER TABLE "linkedin_connections" ADD CONSTRAINT "linkedin_connections_account_platform_provider_unique" UNIQUE("account_id","platform","publishing_provider");
EXCEPTION WHEN duplicate_object OR duplicate_table THEN null;
END $$;--> statement-breakpoint
ALTER TABLE "linkedin_connections" DROP CONSTRAINT IF EXISTS "linkedin_connections_account_platform_unique";--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "postiz_channels_user_idx" ON "postiz_channels" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "postiz_channel_exclusions_user_idx" ON "postiz_channel_exclusions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "linkedin_connections_postiz_connection_idx" ON "linkedin_connections" USING btree ("postiz_connection_id") WHERE "linkedin_connections"."postiz_connection_id" is not null;
