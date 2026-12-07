-- Knowledge sources and website crawling (docs/KNOWLEDGE_BASE_RAG.md §4).
--
-- knowledge_sources: where knowledge comes from (a website, a page, pasted
-- text, a newsletter archive). knowledge_crawls: one refresh of a source.
-- knowledge_documents becomes a page or a pasted text, and for crawled pages
-- a queue item too. document_chunks gain heading paths, chunk hashes (a
-- re-index reuses the vector), and nullable embeddings (a chunk without one
-- is found by keyword until the knowledge pass embeds it).
--
-- Every existing document gets a source of its own, whose id is the
-- document's: a saved URL becomes a page source refreshed only by hand
-- (refreshDays 0), as before; pasted text a text source; a newsletter
-- document a newsletter source. A second document saved from the same
-- address becomes a text source, so each page source owns one document.
--
-- The HNSW index goes: knowledge searches are scoped to one identity and
-- exact (§7), so the index cost memory and writes for nothing.
--
-- Idempotent: it can run again without harm.

CREATE TABLE IF NOT EXISTS "knowledge_sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"kind" varchar(20) NOT NULL,
	"url" text,
	"host" text,
	"label" text NOT NULL,
	"is_own" boolean DEFAULT false NOT NULL,
	"settings" jsonb NOT NULL,
	"status" varchar(20) DEFAULT 'active' NOT NULL,
	"next_refresh_at" timestamp with time zone,
	"locked_at" timestamp with time zone,
	"last_refresh_at" timestamp with time zone,
	"last_success_at" timestamp with time zone,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"crawl_state" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"page_count" integer DEFAULT 0 NOT NULL,
	"chunk_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "knowledge_sources_kind_check" CHECK ("knowledge_sources"."kind" in ('website', 'page', 'text', 'file', 'newsletter')),
	CONSTRAINT "knowledge_sources_status_check" CHECK ("knowledge_sources"."status" in ('active', 'paused', 'error'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "knowledge_crawls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"trigger" varchar(20) NOT NULL,
	"requested_by" uuid,
	"status" varchar(20) NOT NULL,
	"stats" jsonb NOT NULL,
	"cost_usd" numeric(14, 8) DEFAULT '0' NOT NULL,
	"error" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "knowledge_crawls_trigger_check" CHECK ("knowledge_crawls"."trigger" in ('initial', 'schedule', 'manual', 'agent')),
	CONSTRAINT "knowledge_crawls_status_check" CHECK ("knowledge_crawls"."status" in ('fetching', 'done', 'failed', 'cancelled'))
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "knowledge_sources" ADD CONSTRAINT "knowledge_sources_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "knowledge_crawls" ADD CONSTRAINT "knowledge_crawls_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "knowledge_crawls" ADD CONSTRAINT "knowledge_crawls_source_id_knowledge_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."knowledge_sources"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "knowledge_crawls" ADD CONSTRAINT "knowledge_crawls_requested_by_auth_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."auth_users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "knowledge_sources_account_idx" ON "knowledge_sources" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "knowledge_sources_due_idx" ON "knowledge_sources" USING btree ("status","next_refresh_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "knowledge_sources_account_url_uq" ON "knowledge_sources" USING btree ("account_id","kind","url") WHERE url is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "knowledge_crawls_source_idx" ON "knowledge_crawls" USING btree ("source_id","started_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "knowledge_crawls_open_idx" ON "knowledge_crawls" USING btree ("source_id") WHERE status = 'fetching';--> statement-breakpoint

-- Documents: pages and queue items.
ALTER TABLE "knowledge_documents" ADD COLUMN IF NOT EXISTS "source_id" uuid;--> statement-breakpoint
ALTER TABLE "knowledge_documents" ADD COLUMN IF NOT EXISTS "canonical_url" text;--> statement-breakpoint
ALTER TABLE "knowledge_documents" ADD COLUMN IF NOT EXISTS "status" varchar(20) DEFAULT 'active' NOT NULL;--> statement-breakpoint
ALTER TABLE "knowledge_documents" ADD COLUMN IF NOT EXISTS "page_type" varchar(20);--> statement-breakpoint
ALTER TABLE "knowledge_documents" ADD COLUMN IF NOT EXISTS "language" varchar(12);--> statement-breakpoint
ALTER TABLE "knowledge_documents" ADD COLUMN IF NOT EXISTS "structured" jsonb;--> statement-breakpoint
ALTER TABLE "knowledge_documents" ADD COLUMN IF NOT EXISTS "modified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "knowledge_documents" ADD COLUMN IF NOT EXISTS "etag" text;--> statement-breakpoint
ALTER TABLE "knowledge_documents" ADD COLUMN IF NOT EXISTS "last_modified" text;--> statement-breakpoint
ALTER TABLE "knowledge_documents" ADD COLUMN IF NOT EXISTS "sitemap_lastmod" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "knowledge_documents" ADD COLUMN IF NOT EXISTS "fetched_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "knowledge_documents" ADD COLUMN IF NOT EXISTS "changed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "knowledge_documents" ADD COLUMN IF NOT EXISTS "last_seen_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "knowledge_documents" ADD COLUMN IF NOT EXISTS "gone_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "knowledge_documents" ADD COLUMN IF NOT EXISTS "redirected_to" text;--> statement-breakpoint
ALTER TABLE "knowledge_documents" ADD COLUMN IF NOT EXISTS "priority" smallint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "knowledge_documents" ADD COLUMN IF NOT EXISTS "depth" smallint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "knowledge_documents" ADD COLUMN IF NOT EXISTS "unchanged_streak" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "knowledge_documents" ADD COLUMN IF NOT EXISTS "refresh_due_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "knowledge_documents" ADD COLUMN IF NOT EXISTS "attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "knowledge_documents" ADD COLUMN IF NOT EXISTS "locked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "knowledge_documents" ADD COLUMN IF NOT EXISTS "last_error" text;--> statement-breakpoint
ALTER TABLE "knowledge_documents" DROP CONSTRAINT IF EXISTS "knowledge_documents_status_check";--> statement-breakpoint
ALTER TABLE "knowledge_documents" ADD CONSTRAINT "knowledge_documents_status_check" CHECK ("knowledge_documents"."status" in ('pending', 'active', 'failed', 'gone', 'excluded'));--> statement-breakpoint

-- Backfill: one source per existing document, with the document's id.
INSERT INTO "knowledge_sources" ("id", "account_id", "kind", "url", "host", "label", "settings", "page_count", "last_refresh_at", "last_success_at", "created_at", "updated_at")
SELECT
	d."id",
	d."account_id",
	d."kind",
	CASE WHEN d."kind" = 'page' THEN d."source_url" END,
	CASE WHEN d."kind" = 'page' THEN regexp_replace(lower(substring(d."source_url" from '^[A-Za-z][A-Za-z0-9+.-]*://([^/:?#]+)')), '^www\.', '') END,
	left(d."title", 300),
	jsonb_build_object(
		'maxPages', 1,
		'includePaths', '[]'::jsonb,
		'excludePaths', '[]'::jsonb,
		'refreshDays', 0,
		'blogPostsKept', 30
	),
	1,
	d."created_at",
	d."created_at",
	d."created_at",
	d."updated_at"
FROM (
	SELECT
		k.*,
		CASE
			WHEN k."source_type" = 'newsletter' THEN 'newsletter'
			WHEN k."source_type" = 'url'
				AND k."source_url" ~* '^https?://'
				AND row_number() OVER (PARTITION BY k."account_id", k."source_url" ORDER BY k."created_at", k."id") = 1
				THEN 'page'
			ELSE 'text'
		END AS "kind"
	FROM "knowledge_documents" k
	WHERE k."source_id" IS NULL
) d
ON CONFLICT DO NOTHING;--> statement-breakpoint
UPDATE "knowledge_documents" k
SET
	"source_id" = s."id",
	"canonical_url" = CASE WHEN s."kind" = 'page' THEN k."source_url" END,
	"fetched_at" = CASE WHEN s."kind" = 'page' THEN k."created_at" END,
	"changed_at" = k."updated_at",
	"status" = 'active'
FROM "knowledge_sources" s
WHERE k."source_id" IS NULL AND s."id" = k."id";--> statement-breakpoint
ALTER TABLE "knowledge_documents" ALTER COLUMN "source_id" SET NOT NULL;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "knowledge_documents" ADD CONSTRAINT "knowledge_documents_source_id_knowledge_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."knowledge_sources"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "knowledge_documents_source_idx" ON "knowledge_documents" USING btree ("source_id","status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "knowledge_documents_due_idx" ON "knowledge_documents" USING btree ("refresh_due_at") WHERE status in ('pending', 'active', 'failed');--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "knowledge_documents_source_url_uq" ON "knowledge_documents" USING btree ("source_id","canonical_url") WHERE canonical_url is not null;--> statement-breakpoint

-- Chunks: structure, hashes, nullable embeddings, headings weighted in
-- keyword search.
ALTER TABLE "document_chunks" ADD COLUMN IF NOT EXISTS "source_id" uuid;--> statement-breakpoint
ALTER TABLE "document_chunks" ADD COLUMN IF NOT EXISTS "page_type" varchar(20);--> statement-breakpoint
ALTER TABLE "document_chunks" ADD COLUMN IF NOT EXISTS "kind" varchar(12) DEFAULT 'section' NOT NULL;--> statement-breakpoint
ALTER TABLE "document_chunks" ADD COLUMN IF NOT EXISTS "heading_path" text;--> statement-breakpoint
ALTER TABLE "document_chunks" ADD COLUMN IF NOT EXISTS "content_hash" varchar(64);--> statement-breakpoint
ALTER TABLE "document_chunks" ADD COLUMN IF NOT EXISTS "token_count" integer;--> statement-breakpoint
ALTER TABLE "document_chunks" ADD COLUMN IF NOT EXISTS "doc_date" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "document_chunks" ALTER COLUMN "embedding" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "document_chunks" ALTER COLUMN "embedding_model" DROP NOT NULL;--> statement-breakpoint
UPDATE "document_chunks" c
SET "source_id" = d."source_id"
FROM "knowledge_documents" d
WHERE c."source_id" IS NULL AND d."id" = c."document_id";--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM information_schema.columns
		WHERE table_schema = 'public' AND table_name = 'document_chunks'
			AND column_name = 'search_vector' AND generation_expression LIKE '%heading_path%'
	) THEN
		ALTER TABLE "document_chunks" DROP COLUMN IF EXISTS "search_vector";
		ALTER TABLE "document_chunks" ADD COLUMN "search_vector" "tsvector" GENERATED ALWAYS AS (setweight(to_tsvector('simple', coalesce(heading_path, '')), 'A') || setweight(to_tsvector('simple', coalesce(content, '')), 'B')) STORED;
	END IF;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "document_chunks_search_idx" ON "document_chunks" USING gin ("search_vector");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "document_chunks_account_doc_idx" ON "document_chunks" USING btree ("account_id","document_id");--> statement-breakpoint
DROP INDEX IF EXISTS "document_chunks_embedding_idx";--> statement-breakpoint

-- Spend on keeping the knowledge base up to date has a source of its own.
ALTER TABLE "ai_usage" DROP CONSTRAINT IF EXISTS "ai_usage_source_check";--> statement-breakpoint
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_source_check" CHECK ("ai_usage"."source" in ('runs', 'posts', 'blogs', 'newsletters', 'inbox', 'identity', 'help', 'knowledge', 'agent', 'unscoped'));
