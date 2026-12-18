ALTER TABLE "post_revisions" ALTER COLUMN "replaced_by" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "post_drafts" ADD COLUMN "version_number" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "post_revisions" ADD COLUMN "source" varchar(20);--> statement-breakpoint
ALTER TABLE "post_revisions" ADD COLUMN "based_on" integer;--> statement-breakpoint
ALTER TABLE "post_revisions" ADD COLUMN "media" jsonb;--> statement-breakpoint
-- A post's earlier texts are Versions 1…n, so the text it holds now is n + 1.
UPDATE "post_drafts" AS d
SET "version_number" = r.latest + 1
FROM (
  SELECT "draft_id", max("number") AS latest
  FROM "post_revisions"
  GROUP BY "draft_id"
) AS r
WHERE r."draft_id" = d."id";
