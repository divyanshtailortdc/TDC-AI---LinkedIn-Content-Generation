-- Bundle.social ("Direct connect") as a third publishing provider, and the
-- provider chosen per identity (docs/BUNDLE_SOCIAL.md).
-- Additive only: no existing row is changed or deleted. Existing connections
-- and publications stay Buffer's or Postiz's; no identity has an
-- identity_publishing_settings row, so each keeps following its owner's
-- publishing_settings (Buffer when none), exactly as before. The three
-- provider check constraints are widened to accept 'bundle'. Idempotent.
CREATE TABLE IF NOT EXISTS "bundle_social_teams" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"bundle_team_id" text,
	"last_error" text,
	"last_synced_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bundle_social_teams_account_unique" UNIQUE("account_id"),
	CONSTRAINT "bundle_social_teams_bundle_team_unique" UNIQUE("bundle_team_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "bundle_social_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"team_ref" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"social_account_id" text NOT NULL,
	"type" varchar(30) NOT NULL,
	"username" text,
	"display_name" text,
	"avatar_url" text,
	"external_id" text,
	"channels" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"delete_on" timestamp with time zone,
	"removed_at" timestamp with time zone,
	"last_synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bundle_social_accounts_team_type_unique" UNIQUE("team_ref","type")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "bundle_social_webhook_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_key" text NOT NULL,
	"type" varchar(60) NOT NULL,
	"bundle_team_id" text,
	"resource_id" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	CONSTRAINT "bundle_social_webhook_events_key_unique" UNIQUE("event_key")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "identity_publishing_settings" (
	"account_id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"active_provider" varchar(20) NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"switched_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "identity_publishing_settings_active_provider_check" CHECK ("identity_publishing_settings"."active_provider" in ('buffer', 'postiz', 'bundle'))
);
--> statement-breakpoint
ALTER TABLE "linkedin_connections" ADD COLUMN IF NOT EXISTS "bundle_team_ref" uuid;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "bundle_social_teams" ADD CONSTRAINT "bundle_social_teams_user_id_auth_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."auth_users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "bundle_social_teams" ADD CONSTRAINT "bundle_social_teams_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "bundle_social_accounts" ADD CONSTRAINT "bundle_social_accounts_team_ref_bundle_social_teams_id_fk" FOREIGN KEY ("team_ref") REFERENCES "public"."bundle_social_teams"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "bundle_social_accounts" ADD CONSTRAINT "bundle_social_accounts_user_id_auth_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."auth_users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "bundle_social_accounts" ADD CONSTRAINT "bundle_social_accounts_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "identity_publishing_settings" ADD CONSTRAINT "identity_publishing_settings_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "identity_publishing_settings" ADD CONSTRAINT "identity_publishing_settings_user_id_auth_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."auth_users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "linkedin_connections" ADD CONSTRAINT "linkedin_connections_bundle_team_fk" FOREIGN KEY ("bundle_team_ref") REFERENCES "public"."bundle_social_teams"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
-- Widen the provider checks to accept 'bundle'. Every existing value
-- ('buffer', 'postiz') satisfies the new check, so re-adding cannot fail.
ALTER TABLE "linkedin_connections" DROP CONSTRAINT IF EXISTS "linkedin_connections_publishing_provider_check";--> statement-breakpoint
ALTER TABLE "linkedin_connections" ADD CONSTRAINT "linkedin_connections_publishing_provider_check" CHECK ("linkedin_connections"."publishing_provider" in ('buffer', 'postiz', 'bundle'));--> statement-breakpoint
ALTER TABLE "linkedin_publications" DROP CONSTRAINT IF EXISTS "linkedin_publications_publishing_provider_check";--> statement-breakpoint
ALTER TABLE "linkedin_publications" ADD CONSTRAINT "linkedin_publications_publishing_provider_check" CHECK ("linkedin_publications"."publishing_provider" in ('buffer', 'postiz', 'bundle'));--> statement-breakpoint
ALTER TABLE "publishing_settings" DROP CONSTRAINT IF EXISTS "publishing_settings_active_provider_check";--> statement-breakpoint
ALTER TABLE "publishing_settings" ADD CONSTRAINT "publishing_settings_active_provider_check" CHECK ("publishing_settings"."active_provider" in ('buffer', 'postiz', 'bundle'));--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bundle_social_accounts_user_idx" ON "bundle_social_accounts" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bundle_social_teams_user_idx" ON "bundle_social_teams" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bundle_social_webhook_events_received_idx" ON "bundle_social_webhook_events" USING btree ("received_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "identity_publishing_settings_user_idx" ON "identity_publishing_settings" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "linkedin_connections_bundle_team_idx" ON "linkedin_connections" USING btree ("bundle_team_ref") WHERE "linkedin_connections"."bundle_team_ref" is not null;
