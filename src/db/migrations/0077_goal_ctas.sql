ALTER TABLE "goals" ADD COLUMN "ctas" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
-- A goal's one call to action becomes the first of its list. The old columns
-- stay, for code from before this migration; the app no longer reads them.
UPDATE "goals"
SET "ctas" = jsonb_build_array(jsonb_build_object(
  'action', coalesce(btrim("desired_action"), ''),
  'url', nullif(btrim(coalesce("target_url", '')), '')
))
WHERE coalesce(btrim("desired_action"), '') <> ''
   OR coalesce(btrim("target_url"), '') <> '';
