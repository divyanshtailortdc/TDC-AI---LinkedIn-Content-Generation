CREATE TABLE "skills" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"name" varchar(80) NOT NULL,
	"description" varchar(200) DEFAULT '' NOT NULL,
	"instructions" text NOT NULL,
	"content_types" jsonb DEFAULT '["ideas","post","carousel","video","blog"]'::jsonb NOT NULL,
	"platforms" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"mode" varchar(20) DEFAULT 'always' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"source" varchar(20) DEFAULT 'manual' NOT NULL,
	"template_slug" varchar(60),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "blogs" ADD COLUMN "skill_ids" jsonb;--> statement-breakpoint
ALTER TABLE "blogs" ADD COLUMN "skills_used" jsonb;--> statement-breakpoint
ALTER TABLE "post_drafts" ADD COLUMN "skills_used" jsonb;--> statement-breakpoint
ALTER TABLE "goals" ADD COLUMN "skill_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "ideas" ADD COLUMN "skill_ids" jsonb;--> statement-breakpoint
ALTER TABLE "post_revisions" ADD COLUMN "skills_used" jsonb;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "skill_ids" jsonb;--> statement-breakpoint
ALTER TABLE "skills" ADD CONSTRAINT "skills_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "skills_account_position_idx" ON "skills" USING btree ("account_id","position");--> statement-breakpoint
-- Identity skills saved between 2026-12-01 and 2026-12-04 lived in
-- preferences.identity_skills; copy them over so none is lost.
INSERT INTO "skills" ("account_id", "name", "instructions", "content_types", "platforms", "active", "position", "source")
SELECT
	p."account_id",
	left(s.value->>'name', 80),
	s.value->>'instructions',
	CASE WHEN jsonb_typeof(s.value->'contentTypes') = 'array' AND jsonb_array_length(s.value->'contentTypes') > 0
		THEN s.value->'contentTypes' ELSE '["ideas","post","carousel","video","blog"]'::jsonb END,
	CASE WHEN jsonb_typeof(s.value->'platforms') = 'array' THEN s.value->'platforms' ELSE '[]'::jsonb END,
	coalesce((s.value->>'active')::boolean, true),
	(s.ordinality - 1)::integer,
	'manual'
FROM "preferences" p
CROSS JOIN LATERAL jsonb_array_elements(
	CASE WHEN jsonb_typeof(p."identity_skills") = 'array' THEN p."identity_skills" ELSE '[]'::jsonb END
) WITH ORDINALITY AS s(value, ordinality)
WHERE coalesce(trim(s.value->>'name'), '') <> ''
	AND coalesce(trim(s.value->>'instructions'), '') <> '';
