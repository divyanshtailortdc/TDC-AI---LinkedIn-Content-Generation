-- What a blog's public link shows after the body: the FAQ and the References
-- (its sources), each on unless the owner leaves it out. Existing links keep
-- showing both. Additive and idempotent: it can run again without harm.
ALTER TABLE "blogs" ADD COLUMN IF NOT EXISTS "share_faq" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "blogs" ADD COLUMN IF NOT EXISTS "share_sources" boolean DEFAULT true NOT NULL;
