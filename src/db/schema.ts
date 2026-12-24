import {
  bigint,
  boolean,
  check,
  customType,
  date,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  smallint,
  text,
  type AnyPgColumn,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
  vector
} from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'
import { ACTIVE_RUN_STATUSES } from '../lib/run-status'
import {
  NEWSLETTER_CATEGORIES,
  NEWSLETTER_STATUSES,
  type NewsletterCategory,
  type NewsletterStatus
} from '../lib/newsletters/status'
import {
  ARTICLE_STATUSES,
  DIGEST_KINDS,
  EXTRACTION_STATUSES,
  STORY_USES,
  type ArticleStatus,
  type DigestKind,
  type ExtractionStatus,
  type StoryUse
} from '../lib/intel/status'
import {
  CONNECTION_STATUSES,
  DEFAULT_PUBLISHING_PROVIDER,
  LIVE_PUBLICATION_STATUSES,
  PUBLISHING_PROVIDERS,
  PUBLICATION_STATUSES,
  PUBLICATION_TRIGGERS,
  type ConnectionStatus,
  type PublicationErrorCode,
  type PublicationStatus,
  type PublicationTrigger,
  type PublishingProviderId
} from '../lib/publishing/status'
import { DEFAULT_PLATFORM_ID, type PlatformId } from '../lib/platforms'
import {
  INSIGHT_STATUSES,
  type InsightPost,
  type InsightSources,
  type InsightStatus,
  type ProfileInsights
} from '../lib/profile-insights/types'
import {
  LINKEDIN_INSIGHT_STATUSES,
  type LinkedInInsightStatus,
  type LinkedInResearchBrief,
  type LinkedInResearchCounts,
  type LinkedInResearchSource,
  type PlannedLinkedInQuery
} from '../lib/linkedin-insights/types'
import {
  PERFORMANCE_STATUSES,
  type DismissedLesson,
  type PerformanceLesson,
  type PerformanceStats,
  type PerformanceStatus,
  type RankedPost
} from '../lib/performance/types'
import {
  COMPETITOR_INSIGHT_STATUSES,
  type CompetitorCoverage,
  type CompetitorInsightStatus,
  type CompetitorIntelligenceBrief,
  type CompetitorProfileLink,
  type CompetitorResearchCounts,
  type CompetitorSource
} from '../lib/competitors/types'
import type { AiSkillSettings } from '../lib/ai-skills/registry'
import type {
  IdeaGapAnalysis,
  IdeaOpportunity,
  PostGapAnalysis
} from '../lib/content-gaps/types'
import type { IdeaScorecard } from '../lib/idea-scorecard'
import {
  SEARCH_CONSOLE_STATUSES,
  type SearchConsoleStatus,
  type SearchQueryRow
} from '../lib/search-console/types'
import {
  VISUAL_EXAMPLE_SOURCES,
  type VisualExampleSource
} from '../lib/visual-examples/types'
import type { IdentitySnapshot } from '../lib/identity-change'
import type { ReferencePost } from '../lib/reference-post/types'
import { AI_SPEND_SOURCES, type AiSpendSource } from '../lib/ai/spend-sources'
import {
  BLOG_GENERATION_STATUSES,
  BLOG_KINDS,
  BLOG_STATUSES,
  SEARCH_INTENTS,
  type BlogBrief,
  type BlogImage,
  type BlogGenerationStage,
  type BlogGenerationStatus,
  type BlogKind,
  type BlogPlan,
  type BlogReplacedBy,
  type BlogSnapshot,
  type BlogSource,
  type BlogStatus,
  type BlogVerification,
  type FaqItem,
  type FeaturedImage,
  type InternalLink,
  type SearchIntent,
  type SearchQuestion
} from '../lib/blogs/types'
import type { BlogDoc } from '../lib/blogs/doc'
import {
  BLOG_DESTINATION_IDS,
  type BlogDestinationId
} from '../lib/blogs/destinations'
import type { LintFinding } from '../lib/lint/run-linter'
import type { CallUsage } from '../lib/ai/usage'
import {
  WRITING_CONTENT_TYPES,
  type SkillContentType,
  type SkillMode,
  type SkillSource,
  type SkillUse
} from '../lib/skill-library/types'
import type {
  EvidenceFile,
  SignalKind,
  SourceRating
} from '../lib/research/source-credibility'
import {
  CRAWL_STATUSES,
  CRAWL_TRIGGERS,
  KNOWLEDGE_DOCUMENT_STATUSES,
  KNOWLEDGE_SOURCE_KINDS,
  KNOWLEDGE_SOURCE_STATUSES,
  type ChunkKind,
  type CrawlStatus,
  type CrawlTrigger,
  type KnowledgeCrawlState,
  type KnowledgeCrawlStats,
  type KnowledgeDocumentStatus,
  type KnowledgeSourceKind,
  type KnowledgeSourceSettings,
  type KnowledgeSourceStatus,
  type PageStructuredData,
  type PageType
} from '../lib/knowledge/types'
import {
  LEARNING_SIGNAL_KINDS,
  LEARNING_SURFACES,
  PREFERENCE_CATEGORIES,
  PREFERENCE_ORIGINS,
  PREFERENCE_STATUSES,
  SIGNAL_OUTCOMES,
  type DraftGuidance,
  type EditFeatures,
  type LearningSignalKind,
  type LearningSurface,
  type PreferenceCategory,
  type PreferenceData,
  type PreferenceEvidence,
  type PreferenceOrigin,
  type PreferenceStatus,
  type SignalOutcome
} from '../lib/learning/types'
import type { VersionMedia, VersionSource } from '../lib/post-version-meta'
import { authUsersTable } from './auth-schema'

export * from './auth-schema'

// ---------------------------------------------------------------------------
// Shared field helpers
// ---------------------------------------------------------------------------

export const commonFieldDefs = {
  id: () => uuid('id').defaultRandom().primaryKey(),
  date: (name: string) =>
    timestamp(name, {
      mode: 'date',
      withTimezone: true
    }),
  dates: {
    createdAt: timestamp('created_at', {
      mode: 'date',
      withTimezone: true
    })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', {
      mode: 'date',
      withTimezone: true
    })
      .notNull()
      .defaultNow()
  }
}

const tsvector = customType<{ data: string }>({
  dataType: () => 'tsvector'
})

/** `values` as a SQL list for a check constraint; they are constants, not input. */
const sqlList = (values: readonly string[]) =>
  sql.raw(values.map(v => `'${v}'`).join(', '))

// ---------------------------------------------------------------------------
// 1. Accounts — persona/profile identity
// ---------------------------------------------------------------------------

export const accountsTable = pgTable('accounts', {
  id: commonFieldDefs.id(),
  // The signed-in user who owns this identity. A user can own several and
  // works on one at a time (src/lib/identity.ts). Null only for identities
  // made before sign-in existed: those are hidden from everyone until they
  // are assigned to their owner (docs/AUTHENTICATION.md, "Legacy identities").
  userId: uuid('user_id').references(() => authUsersTable.id, {
    onDelete: 'cascade'
  }),
  name: text('name').notNull(),
  handle: text('handle').notNull(),
  headline: text('headline').notNull(),
  bio: text('bio'),
  avatarUrl: text('avatar_url'),
  accountType: varchar('account_type', { length: 20 })
    .default('personal')
    .notNull(),
  company: text('company'),
  websiteUrl: text('website_url'),
  // The main profile link (src/lib/profile-links.ts, mainProfileLink): the
  // LinkedIn one, else the first platform's. Rewritten from profile_links on
  // every save; read for the handle and the AI setup's research.
  linkedinUrl: text('linkedin_url'),
  // The profile link on each platform, by platform id ({ instagram: url }).
  profileLinks: jsonb('profile_links')
    .$type<Record<string, string>>()
    .default({})
    .notNull(),
  industry: text('industry'),
  // When the identity was last switched to another company (Re-analyze →
  // "Switch identity", src/lib/identity-switch.ts). Prompts read the posts,
  // ideas and rejections made since then only, so the old company's history
  // never steers the new one. Null: everything counts.
  contextSince: commonFieldDefs.date('context_since'),
  // The company the voice, knowledge, goals and ideas were set up for, when
  // the profile has since been changed by hand to another company
  // (src/lib/identity-change.ts). Re-analyze offers to switch them over. Null
  // when they belong to the saved profile.
  contextIdentity: jsonb('context_identity').$type<IdentitySnapshot | null>(),
  // No longer read or written: identities used to be deactivatable. The
  // migration that dropped the feature disabled the schedules of the ones
  // that were off.
  isActive: boolean('is_active').default(true).notNull(),
  ...commonFieldDefs.dates
},
  table => [index('accounts_user_idx').on(table.userId)]
)

// ---------------------------------------------------------------------------
// 2. Voice Configs (1:1 with Account) — tone, style, banned words
// ---------------------------------------------------------------------------

// The voice is now the rubric plus the settings below. These older columns are
// no longer read or written but still exist in the database: warmth, humor,
// energy, story_vs_data, sentence_length, paragraph_style,
// reading_level_target, signature_phrases, opening_styles, closing_styles and
// rules. The migration that drops them must first append
// signature_phrases, opening_styles, closing_styles and rules (the writing
// patterns) to derived_style_rubric, or saved profiles lose that detail.
export const voiceConfigsTable = pgTable('voice_configs', {
  id: commonFieldDefs.id(),
  accountId: uuid('account_id')
    .notNull()
    .unique()
    .references(() => accountsTable.id, { onDelete: 'cascade' }),
  tone: varchar('tone', { length: 50 }).default('candid').notNull(),
  perspective: varchar('perspective', { length: 30 }).default('I').notNull(),
  formality: integer('formality').default(3).notNull(),
  directness: integer('directness').default(4).notNull(),
  // Emoji and hashtags live here, not in preferences; resolvePreferences reads them.
  emojiPolicy: varchar('emoji_policy', { length: 30 })
    .default('none')
    .notNull(),
  hashtagPolicy: varchar('hashtag_policy', { length: 100 })
    .default('0-3, end of post')
    .notNull(),
  bannedWords: jsonb('banned_words').$type<string[]>().default([]),
  derivedStyleRubric: text('derived_style_rubric'),
  rawSamplesText: text('raw_samples_text'),
  ...commonFieldDefs.dates
})

// ---------------------------------------------------------------------------
// 3. Offerings (1:N with Account) — products, services, lead magnets
// ---------------------------------------------------------------------------

export const offeringsTable = pgTable('offerings', {
  id: commonFieldDefs.id(),
  accountId: uuid('account_id')
    .notNull()
    .references(() => accountsTable.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  type: varchar('type', { length: 30 }).default('service').notNull(),
  tagline: text('tagline'),
  description: text('description'),
  whoItIsFor: text('who_it_is_for'),
  problemSolved: text('problem_solved'),
  keyFeatures: jsonb('key_features').$type<string[]>().default([]),
  differentiators: jsonb('differentiators').$type<string[]>().default([]),
  pricingNote: text('pricing_note'),
  // Real metrics, named customers, case studies. Without a stocked list of true,
  // specific numbers the model invents plausible ones.
  proofPoints: jsonb('proof_points')
    .$type<Array<{ label: string; detail?: string; sourceUrl?: string }>>()
    .default([]),
  url: text('url'),
  isActive: boolean('is_active').default(true).notNull(),
  ...commonFieldDefs.dates
},
  table => [
    index('offerings_account_idx').on(table.accountId)
  ]
)

// ---------------------------------------------------------------------------
// 4. Sample Posts (1:N with Account) — few-shot exemplars for the prompt
// ---------------------------------------------------------------------------

export const samplePostsTable = pgTable('sample_posts', {
  id: commonFieldDefs.id(),
  accountId: uuid('account_id')
    .notNull()
    .references(() => accountsTable.id, { onDelete: 'cascade' }),
  content: text('content').notNull(),
  performedWell: boolean('performed_well').default(false).notNull(),
  engagementNote: text('engagement_note'),
  isActive: boolean('is_active').default(true).notNull(),
  // The platform this post was written for (src/lib/formats); a [X] or
  // [Instagram] tag on a pasted sample sets it.
  platform: varchar('platform', { length: 20 }).default('linkedin').notNull(),
  createdAt: timestamp('created_at', { mode: 'date', withTimezone: true })
    .notNull()
    .defaultNow()
},
  table => [
    index('sample_posts_account_idx').on(table.accountId)
  ]
)

// ---------------------------------------------------------------------------
// 4a. AI Writing Example Imports — reviewed examples for writing style only
// ---------------------------------------------------------------------------

/**
 * A snapshot imported from a public AI conversation link. These examples
 * teach writing style and are never part of knowledge retrieval or citations.
 */
export const writingExampleImportsTable = pgTable(
  'writing_example_imports',
  {
    id: commonFieldDefs.id(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accountsTable.id, { onDelete: 'cascade' }),
    sourceUrl: text('source_url'),
    sourceTitle: text('source_title').notNull(),
    sourceProvider: varchar('source_provider', { length: 100 }).notNull(),
    examples: jsonb('examples').$type<string[]>().notNull(),
    isActive: boolean('is_active').default(true).notNull(),
    ...commonFieldDefs.dates
  },
  table => [
    index('writing_example_imports_account_idx').on(
      table.accountId,
      table.createdAt
    ),
    uniqueIndex('writing_example_imports_account_url_uq').on(
      table.accountId,
      table.sourceUrl
    )
  ]
)

// ---------------------------------------------------------------------------
// 5. Audiences (1:N with Account) — target reader profiles
// ---------------------------------------------------------------------------

export const audiencesTable = pgTable('audiences', {
  id: commonFieldDefs.id(),
  accountId: uuid('account_id')
    .notNull()
    .references(() => accountsTable.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  jobTitles: jsonb('job_titles').$type<string[]>().default([]),
  seniority: jsonb('seniority').$type<string[]>().default([]),
  industries: jsonb('industries').$type<string[]>().default([]),
  companySize: text('company_size'),
  geography: text('geography'),
  painPoints: jsonb('pain_points').$type<string[]>().default([]),
  goals: jsonb('goals').$type<string[]>().default([]),
  desires: jsonb('desires').$type<string[]>().default([]),
  objections: jsonb('objections').$type<string[]>().default([]),
  // Controls jargon density: "RAG pipeline" loses novices and insults experts.
  sophisticationLevel: varchar('sophistication_level', { length: 20 })
    .default('practitioner')
    .notNull(),
  // The belief the content has to move. Posts aimed at a belief beat posts aimed at a topic.
  whatTheyDontBelieveYet: text('what_they_dont_believe_yet'),
  ...commonFieldDefs.dates
},
  table => [
    index('audiences_account_idx').on(table.accountId)
  ]
)

// ---------------------------------------------------------------------------
// 6. Knowledge Sources (1:N with Account) — where knowledge comes from
// ---------------------------------------------------------------------------

/**
 * A website, a page, pasted text or a newsletter archive. A website source
 * owns many documents (its pages); every other kind owns one. The knowledge
 * pass (src/lib/knowledge/refresh) discovers and refreshes the crawled kinds.
 * Design: docs/KNOWLEDGE_BASE_RAG.md.
 */
export const knowledgeSourcesTable = pgTable(
  'knowledge_sources',
  {
    id: commonFieldDefs.id(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accountsTable.id, { onDelete: 'cascade' }),
    kind: varchar('kind', { length: 20 }).$type<KnowledgeSourceKind>().notNull(),
    // The site's root or the page's address; null for pasted text.
    url: text('url'),
    // Bare host (no www): politeness per host, the own-site check.
    host: text('host'),
    label: text('label').notNull(),
    // The identity's own site: its pages rate as official sources.
    isOwn: boolean('is_own').default(false).notNull(),
    settings: jsonb('settings').$type<KnowledgeSourceSettings>().notNull(),
    status: varchar('status', { length: 20 })
      .$type<KnowledgeSourceStatus>()
      .default('active')
      .notNull(),
    // Queue fields: due for discovery, and claimed by a pass.
    nextRefreshAt: commonFieldDefs.date('next_refresh_at'),
    lockedAt: commonFieldDefs.date('locked_at'),
    lastRefreshAt: commonFieldDefs.date('last_refresh_at'),
    lastSuccessAt: commonFieldDefs.date('last_success_at'),
    consecutiveFailures: integer('consecutive_failures').default(0).notNull(),
    lastError: text('last_error'),
    crawlState: jsonb('crawl_state')
      .$type<KnowledgeCrawlState>()
      .default({})
      .notNull(),
    pageCount: integer('page_count').default(0).notNull(),
    chunkCount: integer('chunk_count').default(0).notNull(),
    ...commonFieldDefs.dates
  },
  table => [
    index('knowledge_sources_account_idx').on(table.accountId),
    index('knowledge_sources_due_idx').on(table.status, table.nextRefreshAt),
    uniqueIndex('knowledge_sources_account_url_uq')
      .on(table.accountId, table.kind, table.url)
      .where(sql`url is not null`),
    check(
      'knowledge_sources_kind_check',
      sql`${table.kind} in (${sqlList(KNOWLEDGE_SOURCE_KINDS)})`
    ),
    check(
      'knowledge_sources_status_check',
      sql`${table.status} in (${sqlList(KNOWLEDGE_SOURCE_STATUSES)})`
    )
  ]
)

// ---------------------------------------------------------------------------
// 6a. Knowledge Documents (1:N with Knowledge Sources) — grounded fact base
// ---------------------------------------------------------------------------

/**
 * One page or one pasted text, and for crawled pages also a queue item (as
 * an intel_articles row is). Only active documents have chunks.
 */
export const knowledgeDocumentsTable = pgTable('knowledge_documents', {
  id: commonFieldDefs.id(),
  accountId: uuid('account_id')
    .notNull()
    .references(() => accountsTable.id, { onDelete: 'cascade' }),
  sourceId: uuid('source_id')
    .notNull()
    .references(() => knowledgeSourcesTable.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  // url | artifact | newsletter | site (a crawled page). Superseded by the
  // source's kind; kept so older readers keep working.
  sourceType: varchar('source_type', { length: 20 }).notNull(),
  sourceUrl: text('source_url'),
  // The page's key within its source: tracking parameters and fragment
  // removed; rel=canonical folds duplicate addresses into one row.
  canonicalUrl: text('canonical_url'),
  status: varchar('status', { length: 20 })
    .$type<KnowledgeDocumentStatus>()
    .default('active')
    .notNull(),
  pageType: varchar('page_type', { length: 20 }).$type<PageType>(),
  language: varchar('language', { length: 12 }),
  structured: jsonb('structured').$type<PageStructuredData>(),
  // Cleaned main text as markdown; '' for a page not read yet.
  content: text('content').notNull(),
  // sha256 of the cleaned text: the change detector.
  contentHash: varchar('content_hash', { length: 64 }),
  author: text('author'),
  publishedAt: commonFieldDefs.date('published_at'),
  // The page's own dateModified.
  modifiedAt: commonFieldDefs.date('modified_at'),
  wordCount: integer('word_count').default(0).notNull(),
  summary: text('summary'),
  topics: jsonb('topics').$type<string[]>().default([]),
  // The grounding layer: a draft's assertion points at a claim, which points at
  // a verbatim quote, which points at a URL.
  keyClaims: jsonb('key_claims')
    .$type<Array<{ claim: string; quote: string; confidence?: number }>>()
    .default([]),
  // Crawl validators and history.
  etag: text('etag'),
  lastModified: text('last_modified'),
  sitemapLastmod: commonFieldDefs.date('sitemap_lastmod'),
  // Last read that got an answer; last time the text changed; last crawl
  // that found the address in a sitemap or a link.
  fetchedAt: commonFieldDefs.date('fetched_at'),
  changedAt: commonFieldDefs.date('changed_at'),
  lastSeenAt: commonFieldDefs.date('last_seen_at'),
  goneAt: commonFieldDefs.date('gone_at'),
  redirectedTo: text('redirected_to'),
  // Discovery: 100 home, 80 navigation, 60 key pages, 40 posts, 20 the rest.
  priority: smallint('priority').default(0).notNull(),
  // Links followed from the homepage to reach it (sites without a sitemap).
  depth: smallint('depth').default(0).notNull(),
  // Refreshes in a row that found no change: later refreshes come less often.
  unchangedStreak: integer('unchanged_streak').default(0).notNull(),
  // Queue: when the pass next reads the page, and its claim.
  refreshDueAt: commonFieldDefs.date('refresh_due_at'),
  attempts: integer('attempts').default(0).notNull(),
  lockedAt: commonFieldDefs.date('locked_at'),
  lastError: text('last_error'),
  ...commonFieldDefs.dates
},
  table => [
    index('knowledge_documents_account_idx').on(table.accountId),
    index('knowledge_documents_source_idx').on(table.sourceId, table.status),
    index('knowledge_documents_due_idx')
      .on(table.refreshDueAt)
      .where(sql`status in ('pending', 'active', 'failed')`),
    uniqueIndex('knowledge_documents_source_url_uq')
      .on(table.sourceId, table.canonicalUrl)
      .where(sql`canonical_url is not null`),
    check(
      'knowledge_documents_status_check',
      sql`${table.status} in (${sqlList(KNOWLEDGE_DOCUMENT_STATUSES)})`
    )
  ]
)

// ---------------------------------------------------------------------------
// 6b. Document Chunks (1:N with Knowledge Documents) — embeddings for retrieval
// ---------------------------------------------------------------------------

/** Must match the output size of `EMBEDDING_MODEL_ID` in `~/lib/ai`. */
export const EMBEDDING_DIMENSIONS = 1536

/**
 * A searchable piece of an active document. Searches are scoped to one
 * identity and exact (filter first, then distance), so there is no vector
 * index: see docs/KNOWLEDGE_BASE_RAG.md §7. The embedding is null until it
 * is made (no model configured, or the spend limit reached); such a chunk is
 * found by keyword only until the knowledge pass embeds it.
 */
export const documentChunksTable = pgTable(
  'document_chunks',
  {
    id: commonFieldDefs.id(),
    documentId: uuid('document_id')
      .notNull()
      .references(() => knowledgeDocumentsTable.id, { onDelete: 'cascade' }),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accountsTable.id, { onDelete: 'cascade' }),
    // Copied from the document, for filters without a join.
    sourceId: uuid('source_id'),
    pageType: varchar('page_type', { length: 20 }).$type<PageType>(),
    kind: varchar('kind', { length: 12 })
      .$type<ChunkKind>()
      .default('section')
      .notNull(),
    // "Pricing › Enterprise"
    headingPath: text('heading_path'),
    chunkIndex: integer('chunk_index').notNull(),
    content: text('content').notNull(),
    // sha256 of the embedding input: a re-index reuses the vector.
    contentHash: varchar('content_hash', { length: 64 }),
    tokenCount: integer('token_count'),
    // The page's published or modified date, for freshness.
    docDate: commonFieldDefs.date('doc_date'),
    embedding: vector('embedding', {
      dimensions: EMBEDDING_DIMENSIONS
    }),
    embeddingModel: varchar('embedding_model', { length: 100 }),
    // Headings count more than body text in keyword search.
    searchVector: tsvector('search_vector').generatedAlwaysAs(
      sql`setweight(to_tsvector('simple', coalesce(heading_path, '')), 'A') || setweight(to_tsvector('simple', coalesce(content, '')), 'B')`
    ),
    createdAt: commonFieldDefs.dates.createdAt
  },
  table => [
    index('document_chunks_search_idx').using('gin', table.searchVector),
    index('document_chunks_account_idx').on(table.accountId),
    index('document_chunks_account_doc_idx').on(
      table.accountId,
      table.documentId
    ),
    uniqueIndex('document_chunks_document_chunk_uq').on(
      table.documentId,
      table.chunkIndex
    )
  ]
)

// ---------------------------------------------------------------------------
// 6c. Knowledge Crawls (1:N with Knowledge Sources) — one refresh of a source
// ---------------------------------------------------------------------------

/** When a source was last read and what changed; a crawl spans several passes. */
export const knowledgeCrawlsTable = pgTable(
  'knowledge_crawls',
  {
    id: commonFieldDefs.id(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accountsTable.id, { onDelete: 'cascade' }),
    sourceId: uuid('source_id')
      .notNull()
      .references(() => knowledgeSourcesTable.id, { onDelete: 'cascade' }),
    trigger: varchar('trigger', { length: 20 }).$type<CrawlTrigger>().notNull(),
    // The user, for manual and agent refreshes.
    requestedBy: uuid('requested_by').references(() => authUsersTable.id, {
      onDelete: 'set null'
    }),
    status: varchar('status', { length: 20 }).$type<CrawlStatus>().notNull(),
    stats: jsonb('stats').$type<KnowledgeCrawlStats>().notNull(),
    // The identity's knowledge spend while the crawl ran.
    costUsd: numeric('cost_usd', { precision: 14, scale: 8 })
      .default('0')
      .notNull(),
    error: text('error'),
    startedAt: commonFieldDefs
      .date('started_at')
      .defaultNow()
      .notNull(),
    finishedAt: commonFieldDefs.date('finished_at')
  },
  table => [
    index('knowledge_crawls_source_idx').on(table.sourceId, table.startedAt),
    index('knowledge_crawls_open_idx')
      .on(table.sourceId)
      .where(sql`status = 'fetching'`),
    check(
      'knowledge_crawls_trigger_check',
      sql`${table.trigger} in (${sqlList(CRAWL_TRIGGERS)})`
    ),
    check(
      'knowledge_crawls_status_check',
      sql`${table.status} in (${sqlList(CRAWL_STATUSES)})`
    )
  ]
)

// ---------------------------------------------------------------------------
// 7. Goals (1:N with Account) — campaign objectives
// ---------------------------------------------------------------------------

export const goalsTable = pgTable('goals', {
  id: commonFieldDefs.id(),
  accountId: uuid('account_id')
    .notNull()
    .references(() => accountsTable.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  objective: varchar('objective', { length: 30 })
    .default('thought_leadership')
    .notNull(),
  // The single thing every post under this goal has to land.
  keyMessage: text('key_message'),
  // What readers are asked to do, each with its own link if it has one. A
  // post ends on one of them: the one its argument leads to (src/lib/goal-ctas).
  ctas: jsonb('ctas').$type<GoalCta[]>().default([]).notNull(),
  // Legacy: the one call to action goals had before `ctas`. Migration 0077
  // copied them into ctas; nothing reads them, and saving a goal clears them.
  // Kept so code from before ctas still runs against a migrated database.
  desiredAction: text('desired_action'),
  targetUrl: text('target_url'),
  // Where the links of its calls to action (and any other link) go: the
  // first comment protects reach.
  linkStrategy: varchar('link_strategy', { length: 20 })
    .$type<'body' | 'first_comment'>()
    .default('first_comment')
    .notNull(),
  // The platforms this goal's posts go on (src/lib/formats); empty is every
  // platform the identity posts on, now or later. See goalServes.
  platforms: jsonb('platforms').$type<string[]>().default([]).notNull(),
  // Skills (src/lib/skill-library) picked for this goal: every idea, post and
  // blog written for it uses them, on top of the work's own. Empty: none.
  skillIds: jsonb('skill_ids').$type<string[]>().default([]).notNull(),
  isActive: boolean('is_active').default(true).notNull(),
  ...commonFieldDefs.dates
},
  table => [
    index('goals_account_idx').on(table.accountId)
  ]
)

/**
 * One thing a goal asks readers to do: the step in plain words, and the page
 * it leads to, if any. Either may be empty, not both.
 */
export type GoalCta = {
  action: string
  url: string | null
}

/** What an idea keeps of its goal; see ideas.goalSnapshot. */
export type GoalSnapshot = {
  title: string
  objective: string
  keyMessage: string | null
  /** Absent on ideas made before goals had several; see goalCtasOf. */
  ctas?: GoalCta[]
  /** Legacy: the one call to action snapshots kept before `ctas`. */
  desiredAction?: string | null
  targetUrl?: string | null
  linkStrategy: 'body' | 'first_comment'
}

// ---------------------------------------------------------------------------
// 8. Preferences (1:1 with Account) — what to write about and how
// ---------------------------------------------------------------------------

/**
 * Legacy: content pillars, replaced by goals. Nothing reads or writes them
 * any more; the type stays so the rows accounts saved still type-check.
 */
export type ContentPillar = {
  name: string
  weight_pct: number
  example_topics?: string[]
}

/**
 * Only choices that Voice and Goals do not already cover. Emoji, hashtags and
 * banned words come from the voice config, link placement from the goal next
 * to its link; post length, research and image defaults are fixed in
 * `src/lib/ai/context.ts`.
 */
export type PostConstraints = {
  cta_required: boolean
}

export type Guardrails = {
  banned_topics: string[]
  compliance_notes: string
}

export const preferencesTable = pgTable('preferences', {
  id: commonFieldDefs.id(),
  accountId: uuid('account_id')
    .notNull()
    .unique()
    .references(() => accountsTable.id, { onDelete: 'cascade' }),
  // Legacy (see ContentPillar): kept so saved pillars are not lost.
  pillars: jsonb('pillars').$type<ContentPillar[]>().default([]),
  ideasPerRun: integer('ideas_per_run').default(5).notNull(),
  postConstraints: jsonb('post_constraints').$type<PostConstraints | null>(),
  guardrails: jsonb('guardrails').$type<Guardrails | null>(),
  // The formats this identity drafts (src/lib/formats), and per platform who
  // follows it there, how it sounds and its style (professional, casual or
  // fun); see resolveChannels.
  enabledFormats: jsonb('enabled_formats')
    .$type<string[]>()
    .default(['linkedin.post'])
    .notNull(),
  channelSettings: jsonb('channel_settings')
    .$type<Record<string, { audience?: string; tone?: string; style?: string }>>()
    .default({})
    .notNull(),
  // Unused since 2026-12-04: identity skills live in the skills table now
  // (migration 0077 copied what was saved here). They stay so no migration
  // drops data; drop both with a migration once that data can go.
  identitySkills: jsonb('identity_skills').$type<unknown[]>().default([]).notNull(),
  disabledSkills: jsonb('disabled_skills').$type<string[]>().default([]).notNull(),
  // Which built-in AI capabilities are on (src/lib/ai-skills/registry.ts).
  // Empty means every capability's default, which is how identities worked
  // before the switches existed.
  aiSkills: jsonb('ai_skills').$type<AiSkillSettings>().default({}).notNull(),
  ...commonFieldDefs.dates
})

// ---------------------------------------------------------------------------
// 8b. Skills (1:N with Account) — an identity's own rules for the AI
// ---------------------------------------------------------------------------

/**
 * A skill: rules the AI follows when it writes some kinds of content for
 * this identity (src/lib/skill-library). Written on the Skills page,
 * uploaded as a SKILL.md, or added from a template. "Always on" skills are
 * used whenever they fit; the others only when picked for a piece.
 */
export const skillsTable = pgTable(
  'skills',
  {
    id: commonFieldDefs.id(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accountsTable.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 80 }).notNull(),
    // One line for the pickers: what it does.
    description: varchar('description', { length: 200 }).default('').notNull(),
    instructions: text('instructions').notNull(),
    contentTypes: jsonb('content_types')
      .$type<SkillContentType[]>()
      .default(WRITING_CONTENT_TYPES)
      .notNull(),
    // Empty: every platform, and blogs.
    platforms: jsonb('platforms').$type<PlatformId[]>().default([]).notNull(),
    mode: varchar('mode', { length: 20 }).$type<SkillMode>().default('always').notNull(),
    active: boolean('active').default(true).notNull(),
    // Its place in the library: earlier skills win when a piece has room
    // for only some (SKILL_BUDGET).
    position: integer('position').default(0).notNull(),
    source: varchar('source', { length: 20 }).$type<SkillSource>().default('manual').notNull(),
    templateSlug: varchar('template_slug', { length: 60 }),
    ...commonFieldDefs.dates
  },
  table => [index('skills_account_position_idx').on(table.accountId, table.position)]
)

export type Skill = typeof skillsTable.$inferSelect

// ---------------------------------------------------------------------------
// 9. Runs (1:N with Account) — pipeline execution lifecycle
// ---------------------------------------------------------------------------

export const runsTable = pgTable(
  'runs',
  {
    id: commonFieldDefs.id(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accountsTable.id, { onDelete: 'cascade' }),
    // The first of goalIds, for runs read by code that knows one goal.
    goalId: uuid('goal_id').references(() => goalsTable.id, {
      onDelete: 'set null'
    }),
    // The goals picked for this run, in the order they were listed. Ideation
    // sees these and no others.
    goalIds: jsonb('goal_ids').$type<string[]>().default([]),
    preferenceSetId: uuid('preference_set_id').references(
      () => preferencesTable.id,
      {
        onDelete: 'set null'
      }
    ),
    workflow: varchar('workflow', { length: 30 }).default('standard').notNull(),
    trigger: varchar('trigger', { length: 20 }).default('manual').notNull(),
    // The one platform this run's ideas are for (src/lib/formats); null for
    // every platform the identity posts on.
    channel: varchar('channel', { length: 20 }),
    // The platforms ticked for this run in Kavi's chat, one or several: its
    // ideas are for these only, also ones turned off in Preferences. Null
    // for a run started elsewhere, which goes by `channel`. With one ticked,
    // `channel` names it too. Read both with platformsOfRun.
    channels: jsonb('channels').$type<PlatformId[] | null>(),
    // The skills picked for this run (src/lib/skill-library, SkillChoice);
    // null for the identity's "always on" ones. Its ideas keep the choice.
    skillIds: jsonb('skill_ids').$type<string[] | null>(),
    status: varchar('status', { length: 30 }).default('queued').notNull(),
    currentStep: integer('current_step').default(0).notNull(),
    totalSteps: integer('total_steps').default(3).notNull(),
    researchConfig: jsonb('research_config')
      .$type<Record<string, any>>()
      .default({}),
    mediaConfig: jsonb('media_config').$type<Record<string, any>>().default({}),
    timings: jsonb('timings').$type<Record<string, number>>().default({}),
    // Summed from run_steps by refreshRunTotals; see src/lib/ai/usage.ts.
    tokenCounts: jsonb('token_counts')
      .$type<{
        calls?: number
        inputTokens?: number
        noCacheInputTokens?: number
        outputTokens?: number
        reasoningTokens?: number
        totalTokens?: number
        cacheReadTokens?: number
        cacheWriteTokens?: number
        costUsd?: number
        billedCalls?: number
        estimatedCalls?: number
      }>()
      .default({}),
    costUsd: numeric('cost_usd', { precision: 10, scale: 4 }).default('0'),
    model: varchar('model', { length: 100 }).default('claude-opus-5'),
    logs: jsonb('logs')
      .$type<
        Array<{
          step: string
          status: string
          timestamp?: string
          message?: string
        }>
      >()
      .default([]),
    error: text('error'),
    ...commonFieldDefs.dates
  },
  table => [
    index('runs_account_created_idx').on(table.accountId, table.createdAt),
    index('runs_status_created_idx').on(table.status, table.createdAt),
    // One run in progress per identity: two at once research the same ground
    // and come back with near-identical ideas. enqueueRun checks first; this
    // catches anything that slips past it.
    uniqueIndex('runs_one_active_per_account_uq')
      .on(table.accountId)
      .where(
        sql.raw(
          `status in (${ACTIVE_RUN_STATUSES.map(s => `'${s}'`).join(', ')})`
        )
      )
  ]
)

// ---------------------------------------------------------------------------
// 9b. Run Steps (1:N with Run) — per-stage progress and observability
// ---------------------------------------------------------------------------

export const runStepsTable = pgTable('run_steps', {
  id: commonFieldDefs.id(),
  runId: uuid('run_id')
    .notNull()
    .references(() => runsTable.id, { onDelete: 'cascade' }),
  stage: varchar('stage', { length: 50 }).notNull(),
  status: varchar('status', { length: 20 }).default('pending').notNull(),
  startedAt: commonFieldDefs.date('started_at'),
  completedAt: commonFieldDefs.date('completed_at'),
  durationMs: integer('duration_ms'),
  requestSummary: text('request_summary'),
  responseJson: jsonb('response_json').$type<any>(),
  tokens: integer('tokens').default(0),
  costUsd: numeric('cost_usd', { precision: 10, scale: 4 }).default('0'),
  error: text('error'),
  ...commonFieldDefs.dates
},
  table => [
    index('run_steps_run_idx').on(table.runId)
  ]
)

// ---------------------------------------------------------------------------
// 9c. Research Findings (1:N with Run) — grounded research harvested during runs
// ---------------------------------------------------------------------------

export const researchFindingsTable = pgTable('research_findings', {
  id: commonFieldDefs.id(),
  runId: uuid('run_id')
    .notNull()
    .references(() => runsTable.id, { onDelete: 'cascade' }),
  url: text('url').notNull(),
  title: text('title'),
  snippet: text('snippet'),
  publishedAt: text('published_at'),
  provider: varchar('provider', { length: 50 }).default('web_search'),
  retrievedAt: commonFieldDefs.date('retrieved_at').defaultNow(),
  ...commonFieldDefs.dates
},
  table => [
    index('research_findings_run_idx').on(table.runId)
  ]
)

// ---------------------------------------------------------------------------
// 10. Ideas (1:N with Account, Run) — the human approval gate
// ---------------------------------------------------------------------------

export const ideasTable = pgTable('ideas', {
  id: commonFieldDefs.id(),
  accountId: uuid('account_id')
    .notNull()
    .references(() => accountsTable.id, { onDelete: 'cascade' }),
  runId: uuid('run_id').references(() => runsTable.id, {
    onDelete: 'set null'
  }),
  // The main goal this idea serves: it decides the post's call to action
  // and link.
  goalId: uuid('goal_id').references(() => goalsTable.id, {
    onDelete: 'set null'
  }),
  // Every goal picked for its run that the idea serves, the main one first.
  // Ids stay here after a goal is deleted; only the main goal is snapshotted.
  goalIds: jsonb('goal_ids').$type<string[]>().default([]).notNull(),
  // That goal as it was when the idea was made. Drafting uses the live goal,
  // and this only once the goal is deleted, so the post still lands the
  // message its idea was made for.
  goalSnapshot: jsonb('goal_snapshot').$type<GoalSnapshot | null>(),
  offeringId: uuid('offering_id').references(() => offeringsTable.id, {
    onDelete: 'set null'
  }),
  title: text('title').default(''),
  hook: text('hook').notNull(),
  angle: text('angle'),
  // Legacy: the content pillar of ideas made before goals replaced pillars.
  pillar: text('pillar'),
  format: varchar('format', { length: 50 }).default('thought_leadership'),
  thesis: text('thesis'),
  perspectiveAngle: varchar('perspective_angle', { length: 100 }),
  whyNow: text('why_now'),
  hookConcept: text('hook_concept'),
  coreArgument: text('core_argument'),
  audienceTakeaway: text('audience_takeaway'),
  supportingEvidence: jsonb('supporting_evidence')
    .$type<
      Array<{
        claim: string
        factType?: 'verified' | 'sourced' | 'inferred' | 'unsupported'
        sourceId?: string
        sourceUrl?: string
        sourceTitle?: string
        quote?: string
        publishedAt?: string
        confidence?: number
        // How far its source can be trusted, what it was researched for,
        // and the outlet a news search named. Absent on older ideas.
        credibility?: SourceRating
        kind?: SignalKind
        publisher?: string
        // A fact from a file the user attached in Kavi
        // (src/lib/ai/skills/file-ideation): the file's name, the page it
        // is on, whether the document is the author's own (its facts are
        // theirs) and whether its quote was found in the file's text (an
        // image, or a scan, cannot be checked).
        file?: EvidenceFile
      }>
    >()
    .default([]),
  suggestedMedia: jsonb('suggested_media')
    .$type<{
      mode: 'ai_generated' | 'stock' | 'none'
      brief?: string
      // The formats whose posts get an image, as ticked in Create posts.
      // Absent on ideas from before that choice (imageChosenFor).
      imageFormats?: string[]
      // Of those, the ones set to "Carousel" in Create posts; the rest get a
      // single image (mediaChosenFor). Absent on ideas from before that choice.
      carouselFormats?: string[]
      // The video formats asked for in Create posts → Short video
      // (src/lib/video/formats.ts); only these are drafted as videos.
      videoFormats?: string[]
    }>()
    .default({ mode: 'none' }),
  noveltyNote: text('novelty_note'),
  score: integer('score').default(80).notNull(),
  groundingScore: integer('grounding_score').default(80).notNull(),
  originalityScore: integer('originality_score').default(80).notNull(),
  // How well the idea achieves its goal (reader, message, action) and why,
  // from the goal review (src/lib/ai/skills/goal-review). Null for ideas from
  // before it, or when the review could not run.
  goalFitScore: integer('goal_fit_score'),
  goalFitNote: text('goal_fit_note'),
  // Every other score with its reason (src/lib/idea-scorecard): originality,
  // trend relevance, brand fit and engagement potential from the idea review,
  // and source quality over the facts it states. Null for older ideas.
  scorecard: jsonb('scorecard').$type<IdeaScorecard>(),
  unsupportedClaims: jsonb('unsupported_claims').$type<string[]>().default([]),
  sourceIds: jsonb('source_ids').$type<string[]>().default([]),
  risks: jsonb('risks').$type<string[]>().default([]),
  status: varchar('status', { length: 20 }).default('proposed').notNull(),
  // The formats (src/lib/formats) drafting writes this idea up in: chosen in
  // "Create posts", or set by its run. Ideas from before formats draft
  // LinkedIn only.
  targetFormats: jsonb('target_formats')
    .$type<string[]>()
    .default(['linkedin.post'])
    .notNull(),
  // The enabled formats ideation judged this idea suits; empty when the run
  // had only one format to choose from.
  formatFit: jsonb('format_fit').$type<string[]>().default([]).notNull(),
  // The public post this idea was made from ("a post like this one", see
  // src/lib/reference-post): its link and what could be read of it. Drafting
  // writes a post like it. Null for ideas from a run.
  reference: jsonb('reference').$type<ReferencePost>(),
  // The skills its posts are written with (SkillChoice): picked in Create
  // posts, else its run's; null for the identity's "always on" ones.
  skillIds: jsonb('skill_ids').$type<string[] | null>(),
  // The researched content opportunity it acts on, when competitor
  // intelligence was used for its run (src/lib/content-gaps); null otherwise.
  opportunity: jsonb('opportunity').$type<IdeaOpportunity | null>(),
  // The last Content Gap Finder analysis of this idea; null until one runs.
  gapAnalysis: jsonb('gap_analysis').$type<IdeaGapAnalysis | null>(),
  ...commonFieldDefs.dates
},
  table => [
    index('ideas_account_created_idx').on(table.accountId, table.createdAt),
    index('ideas_run_idx').on(table.runId)
  ]
)

// ---------------------------------------------------------------------------
// 11. Post Drafts (1:N with Account) — final copy for review and copy-out
// ---------------------------------------------------------------------------

export const postDraftsTable = pgTable('post_drafts', {
  id: commonFieldDefs.id(),
  accountId: uuid('account_id')
    .notNull()
    .references(() => accountsTable.id, { onDelete: 'cascade' }),
  ideaId: uuid('idea_id').references(() => ideasTable.id, {
    onDelete: 'set null'
  }),
  offeringId: uuid('offering_id').references(() => offeringsTable.id, {
    onDelete: 'set null'
  }),
  // Where the post goes out (src/lib/platforms): its limits, formatting and
  // preview follow from it. Posts written before platforms existed belong to
  // the default platform.
  platform: varchar('platform', { length: 30 })
    .$type<PlatformId>()
    .default(DEFAULT_PLATFORM_ID)
    .notNull(),
  hook: text('hook').notNull(),
  body: text('body').notNull(),
  // The AI's output as generated. `hook` and `body` are edited in place during
  // review; these never change, so a reviewer's final version can be compared
  // against what the model actually wrote.
  originalHook: text('original_hook').notNull(),
  originalBody: text('original_body').notNull(),
  cta: text('cta'),
  firstComment: text('first_comment'),
  hashtags: jsonb('hashtags').$type<string[]>().default([]),
  format: varchar('format', { length: 50 }).default('thought_leadership'),
  charCount: integer('char_count').default(0).notNull(),
  selfScores: jsonb('self_scores')
    .$type<{
      hookStrength?: number
      onBrand?: number
      clarity?: number
      evidenceGrounding?: number
      originality?: number
    }>()
    .default({}),
  selfFlags: jsonb('self_flags').$type<string[]>().default([]),
  lintFindings: jsonb('lint_findings')
    .$type<
      Array<{
        rule: string
        severity: 'error' | 'warning' | 'info'
        message: string
        passed: boolean
      }>
    >()
    .default([]),
  status: varchar('status', { length: 20 }).default('draft').notNull(),
  editedBody: text('edited_body'),
  approvedAt: commonFieldDefs.date('approved_at'),
  // The day the reviewer plans to publish it, set on the Schedule page.
  // The reviewer posts it on its platform and marks it posted, or publishes
  // it through the platform's API (publications; auto-publishing uses this
  // day), either of which sets postedAt.
  plannedFor: date('planned_for', { mode: 'string' }),
  postedAt: commonFieldDefs.date('posted_at'),
  // Set when the reviewer hides it: out of the Posts queue (shown under the
  // Hidden filter) until it is shown again. Nothing else changes.
  hiddenAt: commonFieldDefs.date('hidden_at'),
  // Which platform format this post is (src/lib/formats). Not `format`, which
  // holds the editorial style (thought_leadership). Rows from before formats
  // are LinkedIn posts.
  formatId: varchar('format_id', { length: 40 })
    .default('linkedin.post')
    .notNull(),
  // The registry version of that format's rules the post was written under.
  formatVersion: integer('format_version').default(1).notNull(),
  // Format-specific structure the text columns cannot hold, e.g. an
  // Instagram caption's visual idea.
  payload: jsonb('payload').$type<Record<string, unknown> | null>(),
  // What goes out with the text (src/lib/formats/media.ts): 'text',
  // 'image' or 'carousel' (its slides in post_slides). Null, as on every
  // post from before it, follows the post's media: its image when it has
  // one, else text only. A video script is always a video; 'video' on
  // another format is a post made from an uploaded video (its file in
  // post_videos, provider 'upload').
  mediaFormat: varchar('media_format', { length: 20 }).$type<
    'text' | 'image' | 'carousel' | 'video'
  >(),
  // The post this one was rewritten from, when it was derived from a sibling.
  sourceDraftId: uuid('source_draft_id'),
  // What the text was written with (src/lib/learning/types.ts, DraftGuidance):
  // the opening style asked for and the one written, how many learned
  // preferences the prompt carried. The Learning page compares posts written
  // with them against posts written without. Null for older posts and for
  // posts not written by drafting.
  guidance: jsonb('guidance').$type<DraftGuidance | null>(),
  // The skills its current text was written with ("Written with"); null
  // for text written before skills existed.
  skillsUsed: jsonb('skills_used').$type<SkillUse[] | null>(),
  // Which version of its text (post_revisions.number) the post holds: the
  // one approved, scheduled and published. Not always the newest, once an
  // earlier one is put back in use. Version 1 is saved there the first
  // time the text changes (src/lib/post-revisions.ts).
  versionNumber: integer('version_number').default(1).notNull(),
  // The last Content Gap Finder analysis of this post (src/lib/content-gaps),
  // with the text it was made for; null until one runs.
  gapAnalysis: jsonb('gap_analysis').$type<PostGapAnalysis | null>(),
  ...commonFieldDefs.dates
},
  table => [
    index('post_drafts_account_created_idx').on(table.accountId, table.createdAt),
    index('post_drafts_idea_idx').on(table.ideaId),
    index('post_drafts_account_planned_idx').on(table.accountId, table.plannedFor),
    // One post per idea and format. LinkedIn posts are left out: drafting
    // claims the idea before writing them (drafting-claim.ts), and rows from
    // before that claim existed can hold two LinkedIn posts of one idea.
    uniqueIndex('post_drafts_idea_format_uq')
      .on(table.ideaId, table.formatId)
      .where(
        sql`${table.ideaId} is not null and ${table.formatId} <> 'linkedin.post'`
      )
  ]
)

// ---------------------------------------------------------------------------
// 12. Post Variants (1:N with PostDraft) — alternative hooks and body takes
// ---------------------------------------------------------------------------

export const postVariantsTable = pgTable('post_variants', {
  id: commonFieldDefs.id(),
  draftId: uuid('draft_id')
    .notNull()
    .references(() => postDraftsTable.id, { onDelete: 'cascade' }),
  variantType: varchar('variant_type', { length: 20 }).notNull(), // 'hook' | 'body'
  content: text('content').notNull(),
  ...commonFieldDefs.dates
},
  table => [
    index('post_variants_draft_idx').on(table.draftId)
  ]
)

// ---------------------------------------------------------------------------
// 12b. Post Revisions (1:N with PostDraft) — the versions of a post's text
// ---------------------------------------------------------------------------

/**
 * One version of a post's text (Version 1, 2, 3…), never changed once saved.
 * The post row holds a copy of the one in use (post_drafts.version_number).
 *
 * Rows from before versions could be switched (source null) were saved just
 * before an edit, a regenerate or a restore replaced them: `replaced_by` and
 * `instruction` describe what replaced them, i.e. how the next version was
 * made. Newer rows describe themselves: `source`, `instruction`, `based_on`.
 */
export const postRevisionsTable = pgTable(
  'post_revisions',
  {
    id: commonFieldDefs.id(),
    draftId: uuid('draft_id')
      .notNull()
      .references(() => postDraftsTable.id, { onDelete: 'cascade' }),
    // 1, 2, 3… per post, oldest first.
    number: integer('number').notNull(),
    // Older rows only: what replaced it ('user_edit' | 'regenerate…' |
    // 'restore'). Null on rows saved since versions can be switched.
    replacedBy: varchar('replaced_by', { length: 20 }),
    // How this version was made; null on older rows (see above).
    source: varchar('source', { length: 20 }).$type<VersionSource>(),
    // The version it was made from (an edit of Version 2 is based on 2).
    basedOn: integer('based_on'),
    // The versions picked to write it from, when several were combined
    // (Generate from versions); null otherwise.
    fromVersions: integer('from_versions').array(),
    // What the reviewer asked for when regenerating, if anything: on newer
    // rows the request that wrote this version, on older rows the one that
    // replaced it.
    instruction: text('instruction'),
    hook: text('hook').notNull(),
    body: text('body').notNull(),
    cta: text('cta'),
    firstComment: text('first_comment'),
    hashtags: jsonb('hashtags').$type<string[]>().default([]),
    payload: jsonb('payload').$type<Record<string, unknown> | null>(),
    charCount: integer('char_count').default(0).notNull(),
    // The skills this version was written with, as the post had them.
    skillsUsed: jsonb('skills_used').$type<SkillUse[] | null>(),
    // The image, video or slides the post had when this version was made.
    // Media is shared by all versions; this is a record, not a link.
    media: jsonb('media').$type<VersionMedia | null>(),
    createdAt: commonFieldDefs.dates.createdAt
  },
  table => [
    uniqueIndex('post_revisions_draft_number_uq').on(table.draftId, table.number)
  ]
)

// ---------------------------------------------------------------------------
// 13. Post Citations (1:N with PostDraft) — grounded source links per draft
// ---------------------------------------------------------------------------

export const postCitationsTable = pgTable('post_citations', {
  id: commonFieldDefs.id(),
  draftId: uuid('draft_id')
    .notNull()
    .references(() => postDraftsTable.id, { onDelete: 'cascade' }),
  claim: text('claim').notNull(),
  quote: text('quote'),
  sourceUrl: text('source_url'),
  sourceTitle: text('source_title'),
  ...commonFieldDefs.dates
},
  table => [
    index('post_citations_draft_idx').on(table.draftId)
  ]
)

// ---------------------------------------------------------------------------
// 14. Post Media (1:1 / 1:N with PostDraft) — image briefs, stock candidates & assets
// ---------------------------------------------------------------------------

export const postMediaTable = pgTable('post_media', {
  id: commonFieldDefs.id(),
  draftId: uuid('draft_id')
    .notNull()
    .references(() => postDraftsTable.id, { onDelete: 'cascade' }),
  version: integer('version').default(1).notNull(),
  status: varchar('status', { length: 20 }).default('active').notNull(), // 'active' | 'superseded' | 'rejected'
  previousMediaId: uuid('previous_media_id'),
  regenerationAttempt: integer('regeneration_attempt').default(0).notNull(),
  rejectionReason: text('rejection_reason'),
  mode: varchar('mode', { length: 20 }).notNull(), // 'ai_generated' | 'stock' | 'none'
  imageUrl: text('image_url'),
  // The generated image before the brand logo was laid over it; null when no
  // logo was added. "Use current image" edits this one, so an edit model
  // never redraws (and misdraws) the logo. Never selected for lists.
  baseImageUrl: text('base_image_url'),
  altText: text('alt_text'),
  promptOrQuery: text('prompt_or_query'),
  metadata: jsonb('metadata').$type<Record<string, any>>().default({}),
  ...commonFieldDefs.dates
},
  table => [
    index('post_media_draft_status_idx').on(table.draftId, table.status)
  ]
)

// ---------------------------------------------------------------------------
// 14b. Post Slides (1:N with PostDraft) — a carousel post's slides
// ---------------------------------------------------------------------------

/**
 * One slide of a carousel post (src/lib/carousel), in swipe order. Its text
 * is its own, never the caption's: the caption stays in post_drafts, so the
 * two are edited apart. The drawn slide and the generated picture inside it
 * are kept separately, so editing a slide's words redraws it around the same
 * picture instead of generating a new one.
 */
export const postSlidesTable = pgTable(
  'post_slides',
  {
    id: commonFieldDefs.id(),
    draftId: uuid('draft_id')
      .notNull()
      .references(() => postDraftsTable.id, { onDelete: 'cascade' }),
    // 1, 2, 3… in the order they are swiped; renumbered on delete and move.
    position: integer('position').notNull(),
    // 'cover' | 'content' | 'cta'
    role: varchar('role', { length: 10 }).notNull(),
    headline: text('headline').notNull(),
    body: text('body').default('').notNull(),
    imagePrompt: text('image_prompt').default('').notNull(),
    // SlideDesign: layout, icon, stat, emphasis, picture.
    design: jsonb('design').$type<Record<string, unknown>>().default({}).notNull(),
    altText: text('alt_text'),
    // The drawn slide: storage://… or a data URL (src/lib/media/image-store).
    imageUrl: text('image_url'),
    // The generated picture drawn into it, when it has one.
    pictureUrl: text('picture_url'),
    // 'ready' | 'failed'
    renderStatus: varchar('render_status', { length: 10 }).default('ready').notNull(),
    renderError: text('render_error'),
    // Issues the picture's check found, the prompt it was made from, its cost.
    metadata: jsonb('metadata').$type<Record<string, unknown>>().default({}).notNull(),
    ...commonFieldDefs.dates
  },
  table => [index('post_slides_draft_position_idx').on(table.draftId, table.position)]
)

// ---------------------------------------------------------------------------
// 14c. Post Videos (1:N with PostDraft) — videos recorded from a video script
// ---------------------------------------------------------------------------

/**
 * One video recorded for a Reel or Short (src/lib/video), newest the one
 * shown. Kept out of post_media, whose active row every image path
 * (publishing, thumbnails, image edits) reads as the post's image.
 *
 * 'generating' until it is recorded (a lease on last_checked_at keeps it to
 * one recorder at a time), then 'ready' | 'failed'. A newer ready video marks
 * the older ones 'superseded'.
 */
export const postVideosTable = pgTable(
  'post_videos',
  {
    id: commonFieldDefs.id(),
    draftId: uuid('draft_id')
      .notNull()
      .references(() => postDraftsTable.id, { onDelete: 'cascade' }),
    // 1, 2, 3… per post.
    version: integer('version').notNull(),
    status: varchar('status', { length: 20 })
      .$type<'generating' | 'ready' | 'failed' | 'superseded'>()
      .notNull(),
    // How it was made (src/lib/video/models.ts): 'recorder'; rows from
    // before name the AI model that made them.
    provider: varchar('provider', { length: 40 }).notNull(),
    modelId: varchar('model_id', { length: 120 }).notNull(),
    // What it is made from: the recording's plan, as JSON (render/plan.ts).
    prompt: text('prompt').notNull(),
    aspectRatio: varchar('aspect_ratio', { length: 10 }).notNull(),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    durationSeconds: integer('duration_seconds').notNull(),
    // The clip: storage://… (src/lib/media/image-store), set once ready.
    videoUrl: text('video_url'),
    mediaType: varchar('media_type', { length: 40 }),
    byteSize: integer('byte_size'),
    error: text('error'),
    // The look it was recorded in, warnings, and how it was started.
    metadata: jsonb('metadata').$type<Record<string, unknown>>().default({}).notNull(),
    lastCheckedAt: commonFieldDefs.date('last_checked_at'),
    completedAt: commonFieldDefs.date('completed_at'),
    ...commonFieldDefs.dates
  },
  table => [
    index('post_videos_draft_created_idx').on(table.draftId, table.createdAt),
    // One recording at a time per post: a second request (a double click,
    // two tabs) fails here instead of starting a second one.
    uniqueIndex('post_videos_one_running_uq')
      .on(table.draftId)
      .where(sql`${table.status} = 'generating'`),
    uniqueIndex('post_videos_draft_version_uq').on(table.draftId, table.version)
  ]
)

export type PostVideo = typeof postVideosTable.$inferSelect

/**
 * Create from media's writing, and Short video's planning, run on the
 * server after the request that starts it (src/lib/media-upload/jobs.ts),
 * so it carries on when the user leaves the page; the page follows it and
 * picks it up again on return. Also holds the posts (and a short video's
 * edit) as the user changes them, until they are saved (closed_at).
 * Nothing here is a post yet.
 */
export const mediaPostJobsTable = pgTable(
  'media_post_jobs',
  {
    id: commonFieldDefs.id(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accountsTable.id, { onDelete: 'cascade' }),
    // Create from media's posts, or a short video edited from several files.
    kind: varchar('kind', { length: 20 })
      .$type<'post' | 'short_video'>()
      .default('post')
      .notNull(),
    status: varchar('status', { length: 20 })
      .$type<'running' | 'done' | 'failed' | 'stopped'>()
      .notNull(),
    // What was asked: the upload(s), the platforms and the notes (jobs.ts).
    input: jsonb('input').$type<Record<string, unknown>>().notNull(),
    // What the AI wrote (AnalyzeResult), once done.
    result: jsonb('result').$type<Record<string, unknown>>(),
    // The posts as the user last left them, by platform, and the platforms ticked.
    edits: jsonb('edits').$type<Record<string, unknown>>(),
    error: text('error'),
    completedAt: commonFieldDefs.date('completed_at'),
    // Saved as posts, started over, or replaced by another writing.
    closedAt: commonFieldDefs.date('closed_at'),
    ...commonFieldDefs.dates
  },
  table => [
    index('media_post_jobs_account_created_idx').on(
      table.accountId,
      table.createdAt
    )
  ]
)

export type MediaPostJob = typeof mediaPostJobsTable.$inferSelect

// ---------------------------------------------------------------------------
// 15. Schedules (1:1 with Account) — when automatic runs fire
// ---------------------------------------------------------------------------

export const schedulesTable = pgTable('schedules', {
  id: commonFieldDefs.id(),
  accountId: uuid('account_id')
    .notNull()
    .unique()
    .references(() => accountsTable.id, { onDelete: 'cascade' }),
  daysOfWeek: jsonb('days_of_week').$type<number[]>().default([1, 3, 5]),
  timeOfDay: varchar('time_of_day', { length: 10 }).default('09:00').notNull(),
  // IANA zone the days and time are read in; null is the server's zone, for
  // schedules saved before zones were stored.
  timezone: varchar('timezone', { length: 64 }),
  // The goals each chosen day's run serves, by weekday (0 is Sunday). A day
  // with no entry, or null here, serves every active goal.
  dayGoals: jsonb('day_goals').$type<Record<string, string[]> | null>(),
  // The one platform (src/lib/formats) each chosen day's run plans ideas
  // for, by weekday; a day with no entry, or null here, plans for every
  // platform the identity posts on.
  dayPlatforms: jsonb('day_platforms').$type<Record<string, string> | null>(),
  enabled: boolean('enabled').default(false).notNull(),
  // The slot the last scheduled run was claimed for (its scheduled time, not
  // the tick that started it), so it counts for the day it was planned on.
  lastRunAt: commonFieldDefs.date('last_run_at'),
  // Why the last scheduled run did not start; null after one that did.
  lastError: text('last_error'),
  ...commonFieldDefs.dates
})

// ---------------------------------------------------------------------------
// 16. Feedback (1:N with Account) — compounding asset from reviews & edits
// ---------------------------------------------------------------------------

export const feedbackTable = pgTable('feedback', {
  id: commonFieldDefs.id(),
  accountId: uuid('account_id')
    .notNull()
    .references(() => accountsTable.id, { onDelete: 'cascade' }),
  draftId: uuid('draft_id').references(() => postDraftsTable.id, {
    onDelete: 'set null'
  }),
  verdict: varchar('verdict', { length: 20 }).notNull(), // 'approved' | 'rejected' | 'edited'
  reasonTags: jsonb('reason_tags').$type<string[]>().default([]),
  reasonText: text('reason_text'),
  originalBody: text('original_body'),
  finalBody: text('final_body'),
  editDistance: integer('edit_distance').default(0),
  ...commonFieldDefs.dates
},
  table => [
    // Generation reads an account's latest rejection reasons.
    index('feedback_account_verdict_created_idx').on(
      table.accountId,
      table.verdict,
      table.createdAt
    )
  ]
)

// ---------------------------------------------------------------------------
// 17. Brand Themes (1:1 with Account) — how generated images look
// ---------------------------------------------------------------------------

export const brandThemesTable = pgTable('brand_themes', {
  id: commonFieldDefs.id(),
  accountId: uuid('account_id')
    .notNull()
    .unique()
    .references(() => accountsTable.id, { onDelete: 'cascade' }),
  // A PNG data URL, re-encoded on upload. Placed on every generated image by
  // the canvas renderer, never described to the image model.
  logoImage: text('logo_image'),
  // Whether the logo goes on images at all.
  showLogo: boolean('show_logo').default(true).notNull(),
  // Lower-case #rrggbb; see src/lib/brand/theme.ts. The background must be
  // light: every image is laid out on it.
  primaryColor: text('primary_color'),
  accentColor: text('accent_color'),
  backgroundColor: text('background_color'),
  // Google Fonts families from FONT_CHOICES (src/lib/brand/fonts.ts).
  headingFont: text('heading_font'),
  bodyFont: text('body_font'),
  // The image style (IMAGE_STYLES in src/lib/brand/theme.ts):
  // 'photorealistic' | 'illustration' | '3d_render' | 'minimal_graphic'.
  // Rows from before image styles hold 'auto' (the default, read as
  // photorealistic) or 'diagram' (read as minimal_graphic); see
  // resolveImageStyle.
  visualStyle: varchar('visual_style', { length: 20 }).default('auto').notNull(),
  // 'dots' | 'grid' | 'plain'
  backgroundPattern: varchar('background_pattern', { length: 20 })
    .default('dots')
    .notNull(),
  // The website or handle on images; none when empty.
  footerText: text('footer_text'),
  ...commonFieldDefs.dates
})

// ---------------------------------------------------------------------------
// 18. Newsletters (1:N with Account) — publications found by discovery
// ---------------------------------------------------------------------------

export const newslettersTable = pgTable(
  'newsletters',
  {
    id: commonFieldDefs.id(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accountsTable.id, { onDelete: 'cascade' }),
    // The user who ran the discovery that last found it.
    discoveredByUserId: uuid('discovered_by_user_id').references(
      () => authUsersTable.id,
      { onDelete: 'set null' }
    ),
    name: text('name').notNull(),
    publisher: text('publisher').notNull(),
    description: text('description').notNull(),
    category: varchar('category', { length: 20 })
      .$type<NewsletterCategory>()
      .notNull(),
    topics: jsonb('topics').$type<string[]>().default([]).notNull(),
    // 0-100: how well it fits the identity's industry, offerings and audience.
    relevanceScore: integer('relevance_score').notNull(),
    relevanceReason: text('relevance_reason'),
    websiteUrl: text('website_url').notNull(),
    // The page with the subscribe form, fetched and checked during discovery.
    signupUrl: text('signup_url').notNull(),
    // signupUrl normalized (src/lib/urls.ts), so one list is stored once.
    signupUrlKey: text('signup_url_key').notNull(),
    // Declared by the publisher's pages; recorded only, not read yet.
    feedUrl: text('feed_url'),
    feedType: varchar('feed_type', { length: 10 }).$type<'rss' | 'atom'>(),
    status: varchar('status', { length: 30 })
      .$type<NewsletterStatus>()
      .default('discovered')
      .notNull(),
    statusChangedAt: commonFieldDefs.date('status_changed_at'),
    // When the user last opened the signup page; it does not change status.
    signupOpenedAt: commonFieldDefs.date('signup_opened_at'),
    discoveredAt: commonFieldDefs.date('discovered_at').notNull().defaultNow(),
    // Discovery finding it again refreshes the description and score.
    lastDiscoveredAt: commonFieldDefs
      .date('last_discovered_at')
      .notNull()
      .defaultNow(),
    ...commonFieldDefs.dates
  },
  table => [
    uniqueIndex('newsletters_account_signup_key_uq').on(
      table.accountId,
      table.signupUrlKey
    ),
    // The page lists an identity's newsletters best match first.
    index('newsletters_account_score_idx').on(
      table.accountId,
      table.relevanceScore
    ),
    index('newsletters_account_status_idx').on(table.accountId, table.status),
    check(
      'newsletters_status_check',
      sql`${table.status} in (${sqlList(NEWSLETTER_STATUSES)})`
    ),
    check(
      'newsletters_category_check',
      sql`${table.category} in (${sqlList(NEWSLETTER_CATEGORIES)})`
    ),
    check(
      'newsletters_relevance_score_check',
      sql`${table.relevanceScore} between 0 and 100`
    )
  ]
)

// ---------------------------------------------------------------------------
// 19. Inbound Addresses (1:N with Account) — where an identity receives mail
// ---------------------------------------------------------------------------

export const inboundAddressesTable = pgTable(
  'inbound_addresses',
  {
    id: commonFieldDefs.id(),
    // Null once the workspace is deleted: the row stays so the address is
    // never given to anyone else.
    accountId: uuid('account_id').references(() => accountsTable.id, {
      onDelete: 'set null'
    }),
    // The part before the @, lower-case (src/lib/mail/local-part.ts); the
    // domain is INBOUND_EMAIL_DOMAIN. Our mail server accepts any address at
    // the domain, so nothing is created there.
    localPart: text('local_part').notNull().unique(),
    // Null for the address the workspace shows and subscribes with. Set when
    // they chose another: a replaced address still delivers to them.
    replacedAt: commonFieldDefs.date('replaced_at'),
    createdAt: commonFieldDefs.dates.createdAt
  },
  table => [
    uniqueIndex('inbound_addresses_current_uq')
      .on(table.accountId)
      .where(sql`replaced_at is null`),
    index('inbound_addresses_account_idx').on(table.accountId)
  ]
)

// ---------------------------------------------------------------------------
// 20. Mail Sync State — the app's place in the mailbox it reads
// ---------------------------------------------------------------------------

export const mailSyncStateTable = pgTable('mail_sync_state', {
  id: commonFieldDefs.id(),
  // The IMAP account read (MAIL_IMAP_USER); another one starts its own cursor.
  mailbox: text('mailbox').notNull().unique(),
  // The IMAP cursor. UIDs only compare within one UIDVALIDITY: a new value
  // means the mailbox was rebuilt and the cursor starts over.
  uidValidity: bigint('uid_validity', { mode: 'number' }),
  lastUid: bigint('last_uid', { mode: 'number' }).default(0).notNull(),
  // One sync at a time across processes: a pass claims the lease with a
  // conditional update and every write it makes checks it still holds it.
  syncLeaseUntil: commonFieldDefs.date('sync_lease_until'),
  // "Refresh" in the inbox: the next tick syncs without waiting for nextSyncAt.
  syncRequestedAt: commonFieldDefs.date('sync_requested_at'),
  nextSyncAt: commonFieldDefs.date('next_sync_at').defaultNow().notNull(),
  lastSyncedAt: commonFieldDefs.date('last_synced_at'),
  // Why the last pass failed, in words for the inbox; null after one that worked.
  lastError: text('last_error'),
  consecutiveFailures: integer('consecutive_failures').default(0).notNull(),
  ...commonFieldDefs.dates
})

// ---------------------------------------------------------------------------
// 21. Mail Messages (1:N with Account) — emails received for an identity
// ---------------------------------------------------------------------------

export type MailAddress = { name: string | null; address: string }

/** What is kept of an attachment: its description, never its content. */
export type MailAttachmentMeta = {
  filename: string | null
  contentType: string
  size: number
}

export const mailMessagesTable = pgTable(
  'mail_messages',
  {
    id: commonFieldDefs.id(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accountsTable.id, { onDelete: 'cascade' }),
    mailboxId: uuid('mailbox_id')
      .notNull()
      .references(() => mailSyncStateTable.id),
    uidValidity: bigint('uid_validity', { mode: 'number' }).notNull(),
    uid: bigint('uid', { mode: 'number' }).notNull(),
    // Survives a UIDVALIDITY change, so a re-sync recognises stored messages.
    messageIdHeader: text('message_id_header'),
    // sha256 of the sender, subject and both bodies as stored
    // (contentHashOf, src/lib/mail/parse-message.ts): the same email again
    // without a Message-ID, or resent under a new one. Null without a body.
    contentHash: varchar('content_hash', { length: 64 }),
    fromName: text('from_name'),
    fromAddress: text('from_address'),
    toAddresses: jsonb('to_addresses').$type<MailAddress[]>().default([]).notNull(),
    ccAddresses: jsonb('cc_addresses').$type<MailAddress[]>().default([]).notNull(),
    subject: text('subject'),
    snippet: text('snippet'),
    textBody: text('text_body'),
    // As sent. Only ever shown inside a sandboxed iframe (inbox/email-body.tsx).
    htmlBody: text('html_body'),
    attachments: jsonb('attachments')
      .$type<MailAttachmentMeta[]>()
      .default([])
      .notNull(),
    // Only the first MAIL_SYNC_SETTINGS.maxSourceBytes were downloaded.
    truncated: boolean('truncated').default(false).notNull(),
    sentAt: commonFieldDefs.date('sent_at'),
    receivedAt: commonFieldDefs.date('received_at').notNull(),
    // Inbox search: 'simple' (no stemming), as mail comes in any language.
    // The sender's address is also split at @ and . so "acme" finds it.
    searchVector: tsvector('search_vector').generatedAlwaysAs(
      sql`setweight(to_tsvector('simple', coalesce(subject, '')), 'A') || setweight(to_tsvector('simple', coalesce(from_name, '') || ' ' || coalesce(from_address, '') || ' ' || translate(coalesce(from_address, ''), '@.', '  ')), 'B') || setweight(to_tsvector('simple', left(coalesce(text_body, ''), 100000)), 'C')`
    ),
    // Extraction (src/lib/intel): the email's stories and links. The row is
    // its own queue item: claimed with a conditional update, retried with
    // back-off (src/lib/intel/settings.ts).
    extractionStatus: varchar('extraction_status', { length: 20 })
      .$type<ExtractionStatus>()
      .default('pending')
      .notNull(),
    extractionAttempts: integer('extraction_attempts').default(0).notNull(),
    extractionNextAt: commonFieldDefs
      .date('extraction_next_at')
      .defaultNow()
      .notNull(),
    // When the current claim was made; doubles as its token.
    extractionLockedAt: commonFieldDefs.date('extraction_locked_at'),
    extractionError: text('extraction_error'),
    extractedAt: commonFieldDefs.date('extracted_at'),
    // What the digest found (null until extracted): only a newsletter's
    // stories are kept (intel_mentions).
    digestKind: varchar('digest_kind', { length: 20 }).$type<DigestKind>(),
    digestSummary: text('digest_summary'),
    digestTopics: jsonb('digest_topics').$type<string[]>().default([]).notNull(),
    // The newer version of this issue, once one arrives: a correction, a
    // resend, or the issue at a second address (src/lib/intel/extract-email.ts).
    // The stories both carry are kept with the newer one.
    supersededById: uuid('superseded_by_id').references(
      (): AnyPgColumn => mailMessagesTable.id,
      { onDelete: 'set null' }
    ),
    // When the user said they unsubscribed from this email's sender; null
    // while subscribed. Every email from the sender carries it, and one that
    // arrives later inherits it (src/lib/intel/extract-email.ts): what was
    // stored stays, but runs stop using its stories and new mail is not read.
    senderUnsubscribedAt: commonFieldDefs.date('sender_unsubscribed_at'),
    createdAt: commonFieldDefs.dates.createdAt
  },
  table => [
    uniqueIndex('mail_messages_uid_uq').on(
      table.mailboxId,
      table.uidValidity,
      table.uid
    ),
    uniqueIndex('mail_messages_account_message_id_uq')
      .on(table.accountId, table.messageIdHeader)
      .where(sql`message_id_header is not null`),
    uniqueIndex('mail_messages_account_content_hash_uq')
      .on(table.accountId, table.contentHash)
      .where(sql`content_hash is not null`),
    // The inbox list: newest first, with the id as tiebreaker.
    index('mail_messages_account_received_idx').on(
      table.accountId,
      table.receivedAt,
      table.id
    ),
    index('mail_messages_search_idx').using('gin', table.searchVector),
    // Deleting an email finds the older versions pointing to it.
    index('mail_messages_superseded_by_idx')
      .on(table.supersededById)
      .where(sql`superseded_by_id is not null`),
    // The extraction queue: due emails, oldest first.
    index('mail_messages_extraction_due_idx').on(
      table.extractionStatus,
      table.extractionNextAt
    ),
    check(
      'mail_messages_extraction_status_check',
      sql`${table.extractionStatus} in (${sqlList(EXTRACTION_STATUSES)})`
    ),
    check(
      'mail_messages_digest_kind_check',
      sql`${table.digestKind} in (${sqlList(DIGEST_KINDS)})`
    )
  ]
)

// ---------------------------------------------------------------------------
// 22. Intel Articles — pages that newsletter stories link to
// ---------------------------------------------------------------------------

/** A claim from an article with the verbatim quote behind it (knowledge-extraction). */
export type ArticleClaim = { claim: string; quote: string; confidence?: number }

// Shared by every workspace: an article is read once however many
// newsletters link to it. A workspace only reaches the ones its own emails
// mention (intel_mentions).
export const intelArticlesTable = pgTable(
  'intel_articles',
  {
    id: commonFieldDefs.id(),
    // Where the story's link led, without tracking or reader parameters
    // (src/lib/intel/links.ts): one row per page.
    canonicalUrl: text('canonical_url').notNull().unique(),
    // A queue item like an email's extraction; see ARTICLE_STATUSES.
    status: varchar('status', { length: 20 })
      .$type<ArticleStatus>()
      .default('pending')
      .notNull(),
    attempts: integer('attempts').default(0).notNull(),
    nextAttemptAt: commonFieldDefs
      .date('next_attempt_at')
      .defaultNow()
      .notNull(),
    lockedAt: commonFieldDefs.date('locked_at'),
    // Why it was skipped or failed, in words for the inbox.
    lastError: text('last_error'),
    // Set with status 'duplicate': the article with the same text.
    duplicateOfId: uuid('duplicate_of_id').references(
      (): AnyPgColumn => intelArticlesTable.id,
      { onDelete: 'set null' }
    ),
    title: text('title'),
    siteName: text('site_name'),
    author: text('author'),
    publishedAt: commonFieldDefs.date('published_at'),
    content: text('content'),
    wordCount: integer('word_count'),
    // sha256 of the normalised text: the same article at another address.
    contentHash: varchar('content_hash', { length: 64 }),
    // From the knowledge-extraction skill, as for knowledge documents.
    summary: text('summary'),
    topics: jsonb('topics').$type<string[]>().default([]).notNull(),
    keyClaims: jsonb('key_claims').$type<ArticleClaim[]>().default([]).notNull(),
    // Library search ('simple': no stemming, as articles come in any language).
    searchVector: tsvector('search_vector').generatedAlwaysAs(
      sql`setweight(to_tsvector('simple', coalesce(title, '')), 'A') || setweight(to_tsvector('simple', coalesce(summary, '')), 'B') || setweight(to_tsvector('simple', left(coalesce(content, ''), 100000)), 'C')`
    ),
    ...commonFieldDefs.dates
  },
  table => [
    index('intel_articles_due_idx').on(table.status, table.nextAttemptAt),
    index('intel_articles_content_hash_idx').on(table.contentHash),
    index('intel_articles_search_idx').using('gin', table.searchVector),
    check(
      'intel_articles_status_check',
      sql`${table.status} in (${sqlList(ARTICLE_STATUSES)})`
    )
  ]
)

// ---------------------------------------------------------------------------
// 23. Intel Mentions (N:1 with Mail Message) — the stories an email covers
// ---------------------------------------------------------------------------

export const intelMentionsTable = pgTable(
  'intel_mentions',
  {
    id: commonFieldDefs.id(),
    messageId: uuid('message_id')
      .notNull()
      .references(() => mailMessagesTable.id, { onDelete: 'cascade' }),
    // The email's workspace, copied here so its stories are found directly.
    accountId: uuid('account_id')
      .notNull()
      .references(() => accountsTable.id, { onDelete: 'cascade' }),
    // Null when the story has no link, or its link leads to nothing readable.
    articleId: uuid('article_id').references(() => intelArticlesTable.id, {
      onDelete: 'set null'
    }),
    // Its order in the email, from 0.
    position: integer('position').notNull(),
    headline: text('headline').notNull(),
    // The newsletter's own words about it, verbatim (newsletter-digest guard).
    blurb: text('blurb'),
    // Where the link led, or the link as written when it could not be followed.
    url: text('url'),
    isSponsored: boolean('is_sponsored').default(false).notNull(),
    // Whether ideas may use it: automatically while it is recent, kept past
    // that, or never (STORY_USES). Set by the user, never by extraction.
    useInIdeas: varchar('use_in_ideas', { length: 10 })
      .$type<StoryUse>()
      .default('auto')
      .notNull(),
    // What the story is about, for matching it to a run's goals by meaning
    // (src/lib/intel/index-stories.ts): its headline, the newsletter's words
    // and the article's summary, embedded once the article is read. Null
    // until then, or without an embedding model.
    embedding: vector('embedding', { dimensions: EMBEDDING_DIMENSIONS }),
    embeddingModel: varchar('embedding_model', { length: 100 }),
    // Library search, like the inbox's.
    searchVector: tsvector('search_vector').generatedAlwaysAs(
      sql`setweight(to_tsvector('simple', coalesce(headline, '')), 'A') || setweight(to_tsvector('simple', coalesce(blurb, '')), 'B')`
    ),
    createdAt: commonFieldDefs.dates.createdAt
  },
  table => [
    uniqueIndex('intel_mentions_message_position_uq').on(
      table.messageId,
      table.position
    ),
    index('intel_mentions_article_idx').on(table.articleId),
    index('intel_mentions_account_idx').on(table.accountId, table.createdAt),
    index('intel_mentions_embedding_idx').using(
      'hnsw',
      table.embedding.op('vector_cosine_ops')
    ),
    index('intel_mentions_search_idx').using('gin', table.searchVector),
    check(
      'intel_mentions_use_in_ideas_check',
      sql`${table.useInIdeas} in (${sqlList(STORY_USES)})`
    )
  ]
)

// ---------------------------------------------------------------------------
// 23b. Buffer Connections (1 per user) — the user's Buffer OAuth grant
// ---------------------------------------------------------------------------

// The Buffer account a user authorized the app on (docs/BUFFER_OAUTH.md), once
// for every network Buffer publishes to: the X, Threads, Facebook and
// Instagram connections below borrow its token (buffer_connection_id). Tokens
// are encrypted (BUFFER_TOKEN_ENCRYPTION_KEY, bound to user_id) and never leave
// the server. Reconnecting updates the row in place; disconnecting keeps it
// ('disconnected', tokens gone) so its history stays readable.
export const bufferConnectionsTable = pgTable(
  'buffer_connections',
  {
    id: commonFieldDefs.id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => authUsersTable.id, { onDelete: 'cascade' }),
    // Buffer's Account.id, name, email and avatar, as last read.
    bufferAccountId: text('buffer_account_id').notNull(),
    name: text('name'),
    email: text('email'),
    avatarUrl: text('avatar_url'),
    // Encrypted; null once disconnected. Buffer's refresh tokens are
    // single-use: replaced (under a row lock) on every refresh.
    accessToken: text('access_token'),
    accessTokenExpiresAt: commonFieldDefs.date('access_token_expires_at'),
    refreshToken: text('refresh_token'),
    scopes: jsonb('scopes').$type<string[]>().default([]).notNull(),
    status: varchar('status', { length: 20 })
      .$type<ConnectionStatus>()
      .default('connected')
      .notNull(),
    lastError: text('last_error'),
    connectedAt: commonFieldDefs.date('connected_at').notNull().defaultNow(),
    // The last time its channels were read from Buffer without an error.
    lastSyncedAt: commonFieldDefs.date('last_synced_at'),
    ...commonFieldDefs.dates
  },
  table => [
    unique('buffer_connections_user_unique').on(table.userId),
    index('buffer_connections_account_idx').on(table.bufferAccountId),
    check(
      'buffer_connections_status_check',
      sql`${table.status} in (${sqlList(CONNECTION_STATUSES)})`
    )
  ]
)

// The channels (social accounts) in a connected Buffer account, as last read
// from Buffer: what each network's connection picks the account it publishes
// as from. Every service Buffer returns is kept (LinkedIn, TikTok, …), though
// only X, Threads, Facebook and Instagram publish through Buffer here. A
// channel Buffer stops returning stays, with removed_at set.
export const bufferChannelsTable = pgTable(
  'buffer_channels',
  {
    id: commonFieldDefs.id(),
    connectionId: uuid('connection_id')
      .notNull()
      .references(() => bufferConnectionsTable.id, { onDelete: 'cascade' }),
    // Copied from the connection, so every query can filter on the owner.
    userId: uuid('user_id')
      .notNull()
      .references(() => authUsersTable.id, { onDelete: 'cascade' }),
    channelId: text('channel_id').notNull(),
    organizationId: text('organization_id'),
    // Buffer's Service ("twitter", "instagram", "linkedin", …) and ChannelType.
    service: varchar('service', { length: 40 }).notNull(),
    channelType: varchar('channel_type', { length: 40 }),
    name: text('name').notNull(),
    displayName: text('display_name'),
    avatarUrl: text('avatar_url'),
    externalLink: text('external_link'),
    // Buffer lost the network's authorization: reconnect it in Buffer.
    isDisconnected: boolean('is_disconnected').default(false).notNull(),
    // Over the Buffer plan's channel limit: cannot post.
    isLocked: boolean('is_locked').default(false).notNull(),
    removedAt: commonFieldDefs.date('removed_at'),
    lastSyncedAt: commonFieldDefs.date('last_synced_at').notNull().defaultNow(),
    ...commonFieldDefs.dates
  },
  table => [
    unique('buffer_channels_connection_channel_unique').on(
      table.connectionId,
      table.channelId
    ),
    index('buffer_channels_user_service_idx').on(table.userId, table.service)
  ]
)

// ---------------------------------------------------------------------------
// 23c. Publishing settings (1 per user) — which provider publishes
// ---------------------------------------------------------------------------

// The publishing provider a user's posts go out through: Buffer or Postiz,
// never both. No row means Buffer, so users from before Postiz change nothing.
// Switched only by switchPublishingProvider, under a row lock with the
// expected current provider, so two requests cannot both win.
export const publishingSettingsTable = pgTable(
  'publishing_settings',
  {
    userId: uuid('user_id')
      .primaryKey()
      .references(() => authUsersTable.id, { onDelete: 'cascade' }),
    activeProvider: varchar('active_provider', { length: 20 })
      .$type<PublishingProviderId>()
      .default(DEFAULT_PUBLISHING_PROVIDER)
      .notNull(),
    // Bumped on every switch.
    version: integer('version').default(0).notNull(),
    switchedAt: commonFieldDefs.date('switched_at'),
    ...commonFieldDefs.dates
  },
  table => [
    check(
      'publishing_settings_active_provider_check',
      sql`${table.activeProvider} in (${sqlList(PUBLISHING_PROVIDERS)})`
    )
  ]
)

// ---------------------------------------------------------------------------
// 23d. Postiz Connections (1 per user) — the user's own Postiz organization
// ---------------------------------------------------------------------------

// Each user gets their own organization on the self-hosted Postiz
// (docs/POSTIZ.md): Postiz API keys see a whole organization, so one per user
// is what keeps one user's channels away from another's. The key is
// encrypted (TOKEN_ENCRYPTION_KEY, bound to user_id) and never leaves the
// server. Disconnecting keeps the row and the key ('disconnected'), so
// connecting again finds the same organization and its channels.
export const postizConnectionsTable = pgTable(
  'postiz_connections',
  {
    id: commonFieldDefs.id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => authUsersTable.id, { onDelete: 'cascade' }),
    // Postiz's Organization.id, as provisioning returned it.
    postizOrgId: text('postiz_org_id'),
    // Encrypted; null until provisioned.
    apiKey: text('api_key'),
    status: varchar('status', { length: 20 })
      .$type<ConnectionStatus>()
      .default('connected')
      .notNull(),
    lastError: text('last_error'),
    connectedAt: commonFieldDefs.date('connected_at').notNull().defaultNow(),
    // The last time its channels were read from Postiz without an error.
    lastSyncedAt: commonFieldDefs.date('last_synced_at'),
    ...commonFieldDefs.dates
  },
  table => [
    unique('postiz_connections_user_unique').on(table.userId),
    check(
      'postiz_connections_status_check',
      sql`${table.status} in (${sqlList(CONNECTION_STATUSES)})`
    )
  ]
)

// The channels (Postiz "integrations") in a user's Postiz organization, as
// last listed. A channel Postiz stops listing stays, with removed_at set, so
// its identity mappings and exclusions come back when it is reconnected
// (Postiz revives the same id).
export const postizChannelsTable = pgTable(
  'postiz_channels',
  {
    id: commonFieldDefs.id(),
    connectionId: uuid('connection_id')
      .notNull()
      .references(() => postizConnectionsTable.id, { onDelete: 'cascade' }),
    // Copied from the connection, so every query can filter on the owner.
    userId: uuid('user_id')
      .notNull()
      .references(() => authUsersTable.id, { onDelete: 'cascade' }),
    integrationId: text('integration_id').notNull(),
    // Postiz's provider identifier: linkedin, linkedin-page, x, instagram, …
    identifier: varchar('identifier', { length: 40 }).notNull(),
    name: text('name').notNull(),
    avatarUrl: text('avatar_url'),
    // The account's handle on the network, when Postiz has one.
    profile: text('profile'),
    // Disabled in Postiz: cannot post.
    disabled: boolean('disabled').default(false).notNull(),
    removedAt: commonFieldDefs.date('removed_at'),
    lastSyncedAt: commonFieldDefs.date('last_synced_at').notNull().defaultNow(),
    ...commonFieldDefs.dates
  },
  table => [
    unique('postiz_channels_connection_integration_unique').on(
      table.connectionId,
      table.integrationId
    ),
    index('postiz_channels_user_idx').on(table.userId)
  ]
)

// Channels an identity must never be matched to automatically (the user
// marked them "not this identity's"). Keyed by Postiz's channel id, which
// survives a reconnect, so the choice is remembered.
export const postizChannelExclusionsTable = pgTable(
  'postiz_channel_exclusions',
  {
    accountId: uuid('account_id')
      .notNull()
      .references(() => accountsTable.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => authUsersTable.id, { onDelete: 'cascade' }),
    integrationId: text('integration_id').notNull(),
    createdAt: commonFieldDefs.date('created_at').notNull().defaultNow()
  },
  table => [
    primaryKey({
      name: 'postiz_channel_exclusions_pk',
      columns: [table.accountId, table.integrationId]
    }),
    index('postiz_channel_exclusions_user_idx').on(table.userId)
  ]
)

// ---------------------------------------------------------------------------
// 23e. Identity publishing settings (1 per identity) — which provider publishes
// ---------------------------------------------------------------------------

// The provider one identity's posts go out through, overriding its owner's
// publishing_settings. No row: the owner's setting (Buffer when there is none
// either), so nothing changes for anyone until they switch an identity.
// Switched only by switchPublishingProvider, under a row lock with the
// expected current provider, so two requests cannot both win.
export const identityPublishingSettingsTable = pgTable(
  'identity_publishing_settings',
  {
    accountId: uuid('account_id')
      .primaryKey()
      .references(() => accountsTable.id, { onDelete: 'cascade' }),
    // The identity's owner, so every query can filter on it.
    userId: uuid('user_id')
      .notNull()
      .references(() => authUsersTable.id, { onDelete: 'cascade' }),
    activeProvider: varchar('active_provider', { length: 20 })
      .$type<PublishingProviderId>()
      .notNull(),
    // Bumped on every switch.
    version: integer('version').default(0).notNull(),
    switchedAt: commonFieldDefs.date('switched_at'),
    ...commonFieldDefs.dates
  },
  table => [
    index('identity_publishing_settings_user_idx').on(table.userId),
    check(
      'identity_publishing_settings_active_provider_check',
      sql`${table.activeProvider} in (${sqlList(PUBLISHING_PROVIDERS)})`
    )
  ]
)

// ---------------------------------------------------------------------------
// 23f. Bundle.social teams (1 per identity) — where its accounts live
// ---------------------------------------------------------------------------

// Bundle.social (docs/BUNDLE_SOCIAL.md) groups social accounts in teams under
// the app's one organization and API key. Each identity gets its own team,
// created once (under this row's lock) and reused, so one customer's accounts
// can never be published to from another's posts. bundle_team_id is null
// only while the team is being created.
export const bundleTeamsTable = pgTable(
  'bundle_social_teams',
  {
    id: commonFieldDefs.id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => authUsersTable.id, { onDelete: 'cascade' }),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accountsTable.id, { onDelete: 'cascade' }),
    // Bundle.social's Team.id.
    bundleTeamId: text('bundle_team_id'),
    lastError: text('last_error'),
    // The last time its accounts were read from Bundle.social without an error.
    lastSyncedAt: commonFieldDefs.date('last_synced_at'),
    ...commonFieldDefs.dates
  },
  table => [
    unique('bundle_social_teams_account_unique').on(table.accountId),
    unique('bundle_social_teams_bundle_team_unique').on(table.bundleTeamId),
    index('bundle_social_teams_user_idx').on(table.userId)
  ]
)

/** A page, channel or profile a connected account can publish as (Bundle's `channels`). */
export type BundleChannel = {
  id: string
  name: string | null
  username: string | null
  avatarUrl: string | null
}

// The social accounts in an identity's team, as last read from Bundle.social
// (one per platform type: Bundle allows one per type in a team). Bundle is
// the source of truth; this is what Settings shows and what the network
// connections below are kept in line with. An account Bundle stops listing
// stays, with removed_at set.
export const bundleAccountsTable = pgTable(
  'bundle_social_accounts',
  {
    id: commonFieldDefs.id(),
    teamRef: uuid('team_ref')
      .notNull()
      .references(() => bundleTeamsTable.id, { onDelete: 'cascade' }),
    // Copied from the team, so every query can filter on the owner.
    userId: uuid('user_id')
      .notNull()
      .references(() => authUsersTable.id, { onDelete: 'cascade' }),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accountsTable.id, { onDelete: 'cascade' }),
    // Bundle.social's SocialAccount.id and type (INSTAGRAM, LINKEDIN, …).
    socialAccountId: text('social_account_id').notNull(),
    type: varchar('type', { length: 30 }).notNull(),
    username: text('username'),
    displayName: text('display_name'),
    avatarUrl: text('avatar_url'),
    // The selected page, channel or profile; null while one must be chosen.
    externalId: text('external_id'),
    // What can be chosen (Facebook Pages, LinkedIn profile and pages, …).
    channels: jsonb('channels').$type<BundleChannel[]>().default([]).notNull(),
    // Bundle found the platform's authorization broken and will remove the
    // account then, unless it is reconnected.
    deleteOn: commonFieldDefs.date('delete_on'),
    removedAt: commonFieldDefs.date('removed_at'),
    lastSyncedAt: commonFieldDefs.date('last_synced_at').notNull().defaultNow(),
    ...commonFieldDefs.dates
  },
  table => [
    unique('bundle_social_accounts_team_type_unique').on(table.teamRef, table.type),
    index('bundle_social_accounts_user_idx').on(table.userId)
  ]
)

// Bundle.social webhook deliveries already handled, by a hash of the signed
// body: Bundle may deliver the same event more than once.
export const bundleWebhookEventsTable = pgTable(
  'bundle_social_webhook_events',
  {
    id: commonFieldDefs.id(),
    eventKey: text('event_key').notNull(),
    type: varchar('type', { length: 60 }).notNull(),
    bundleTeamId: text('bundle_team_id'),
    resourceId: text('resource_id'),
    receivedAt: commonFieldDefs.date('received_at').notNull().defaultNow(),
    processedAt: commonFieldDefs.date('processed_at'),
    attempts: integer('attempts').default(0).notNull(),
    lastError: text('last_error')
  },
  table => [
    unique('bundle_social_webhook_events_key_unique').on(table.eventKey),
    index('bundle_social_webhook_events_received_idx').on(table.receivedAt)
  ]
)

// ---------------------------------------------------------------------------
// 24. Platform Connections (1 per user and platform) — authorization to publish
// ---------------------------------------------------------------------------

// The platform account a user allowed the app to publish as (docs/PUBLISHING.md).
// Separate from sign-in: signing in with a social provider (auth_accounts)
// never creates one, and a user who signs in with Google can have one. Tokens
// are encrypted (src/lib/publishing/token-crypto.ts) and never leave the
// server. The table keeps its original name, linkedin_connections, from
// before the app wrote for more than one platform.
export const platformConnectionsTable = pgTable(
  'linkedin_connections',
  {
    id: commonFieldDefs.id(),
    // Who connected it: the owner of its identity, and what its tokens are
    // encrypted for.
    userId: uuid('user_id')
      .notNull()
      .references(() => authUsersTable.id, { onDelete: 'cascade' }),
    // The identity it publishes for: one per identity and platform, and
    // reconnecting updates this row in place. Null only for a connection made
    // before its owner had an identity; their first identity takes it on.
    accountId: uuid('account_id').references(() => accountsTable.id, {
      onDelete: 'cascade'
    }),
    // The platform it publishes to (src/lib/platforms). Rows from before X
    // was added are LinkedIn's.
    platform: varchar('platform', { length: 30 })
      .$type<PlatformId>()
      .default(DEFAULT_PLATFORM_ID)
      .notNull(),
    /**
     * The account's id on the platform (for OpenID providers, the `sub`; for
     * X through Buffer, the Buffer channel's id).
     */
    memberId: text('member_id').notNull(),
    name: text('name'),
    pictureUrl: text('picture_url'),
    // Through Buffer: the owner's Buffer connection, whose token it publishes
    // with; member_id is the Buffer channel, and the token columns stay null.
    // Null for LinkedIn, and for Buffer connections made before Buffer had
    // one connection per user (each with its own token or pasted API key).
    // (Its foreign key is below, named to fit Postgres' 63 characters.)
    bufferConnectionId: uuid('buffer_connection_id'),
    // The provider it publishes through. A Buffer row and a Postiz row for the
    // same identity and network live side by side; only the user's active
    // provider's is used. Rows from before Postiz are Buffer's.
    publishingProvider: varchar('publishing_provider', { length: 20 })
      .$type<PublishingProviderId>()
      .default(DEFAULT_PUBLISHING_PROVIDER)
      .notNull(),
    // Through Postiz: the owner's Postiz connection, whose key it publishes
    // with; member_id is the Postiz channel (integration) id.
    postizConnectionId: uuid('postiz_connection_id'),
    // Through Bundle.social: the identity's team, which the app's one API
    // key publishes to; member_id is the Bundle social account id.
    bundleTeamRef: uuid('bundle_team_ref'),
    // Encrypted (an OAuth access token, or a Buffer API key); null once
    // disconnected, and for a connection through bufferConnectionId.
    accessToken: text('access_token'),
    accessTokenExpiresAt: commonFieldDefs.date('access_token_expires_at'),
    // Only for apps the platform has granted programmatic refresh; usually null.
    refreshToken: text('refresh_token'),
    refreshTokenExpiresAt: commonFieldDefs.date('refresh_token_expires_at'),
    scopes: jsonb('scopes').$type<string[]>().default([]).notNull(),
    status: varchar('status', { length: 20 })
      .$type<ConnectionStatus>()
      .default('connected')
      .notNull(),
    connectedAt: commonFieldDefs.date('connected_at').notNull().defaultNow(),
    lastError: text('last_error'),
    // Auto-publishing: approved posts planned for a day go out that day at
    // this time, in this zone. Off until the user turns it on; turning it on
    // records when, so posts planned for earlier slots are never swept up.
    autoPublish: boolean('auto_publish').default(false).notNull(),
    autoPublishTime: varchar('auto_publish_time', { length: 5 })
      .default('09:00')
      .notNull(),
    autoPublishTimezone: varchar('auto_publish_timezone', { length: 64 }),
    autoPublishEnabledAt: commonFieldDefs.date('auto_publish_enabled_at'),
    ...commonFieldDefs.dates
  },
  table => [
    unique('linkedin_connections_account_platform_provider_unique').on(
      table.accountId,
      table.platform,
      table.publishingProvider
    ),
    index('linkedin_connections_user_idx').on(table.userId),
    check(
      'linkedin_connections_publishing_provider_check',
      sql`${table.publishingProvider} in (${sqlList(PUBLISHING_PROVIDERS)})`
    ),
    foreignKey({
      name: 'linkedin_connections_postiz_connection_fk',
      columns: [table.postizConnectionId],
      foreignColumns: [postizConnectionsTable.id]
    }).onDelete('set null'),
    index('linkedin_connections_postiz_connection_idx')
      .on(table.postizConnectionId)
      .where(sql`${table.postizConnectionId} is not null`),
    foreignKey({
      name: 'linkedin_connections_bundle_team_fk',
      columns: [table.bundleTeamRef],
      foreignColumns: [bundleTeamsTable.id]
    }).onDelete('set null'),
    index('linkedin_connections_bundle_team_idx')
      .on(table.bundleTeamRef)
      .where(sql`${table.bundleTeamRef} is not null`),
    foreignKey({
      name: 'linkedin_connections_buffer_connection_fk',
      columns: [table.bufferConnectionId],
      foreignColumns: [bufferConnectionsTable.id]
    }).onDelete('set null'),
    index('linkedin_connections_buffer_connection_idx')
      .on(table.bufferConnectionId)
      .where(sql`${table.bufferConnectionId} is not null`),
    check(
      'linkedin_connections_status_check',
      sql`${table.status} in (${sqlList(CONNECTION_STATUSES)})`
    ),
    index('linkedin_connections_auto_publish_idx')
      .on(table.autoPublish)
      .where(sql`${table.autoPublish}`)
  ]
)

// ---------------------------------------------------------------------------
// 25. Publications (1:N with PostDraft) — each attempt to publish
// ---------------------------------------------------------------------------

// Keeps its original name, linkedin_publications (see platform connections).
export const publicationsTable = pgTable(
  'linkedin_publications',
  {
    id: commonFieldDefs.id(),
    // Who asked; the post must be their identity's and the connection theirs.
    userId: uuid('user_id')
      .notNull()
      .references(() => authUsersTable.id, { onDelete: 'cascade' }),
    // The identity whose post it is, and so whose connection publishes it.
    // Null for a row whose post was deleted before identities had their own
    // connections.
    accountId: uuid('account_id').references(() => accountsTable.id, {
      onDelete: 'cascade'
    }),
    // Null once the post is deleted from the app: the row stays as the record
    // of what was published (and where), but no longer belongs to a post.
    draftId: uuid('draft_id').references(() => postDraftsTable.id, {
      onDelete: 'set null'
    }),
    // Where it goes: the post's platform when it was queued, which picks the
    // connection and the provider. Rows from before X was added are LinkedIn's.
    platform: varchar('platform', { length: 30 })
      .$type<PlatformId>()
      .default(DEFAULT_PLATFORM_ID)
      .notNull(),
    // The provider it was queued for: only that provider sends or confirms
    // it. A switch of provider cancels what has not been sent yet.
    publishingProvider: varchar('publishing_provider', { length: 20 })
      .$type<PublishingProviderId>()
      .default(DEFAULT_PUBLISHING_PROVIDER)
      .notNull(),
    // The connection used, set when it is published; kept for history.
    connectionId: uuid('connection_id').references(
      () => platformConnectionsTable.id,
      { onDelete: 'set null' }
    ),
    /** The platform's id for the account it was published as. */
    authorUrn: text('author_urn'),
    trigger: varchar('trigger', { length: 20 })
      .$type<PublicationTrigger>()
      .notNull(),
    status: varchar('status', { length: 20 })
      .$type<PublicationStatus>()
      .default('scheduled')
      .notNull(),
    /** When the user wants it out (now, for Publish now). */
    scheduledAt: commonFieldDefs.date('scheduled_at').notNull(),
    /** When a worker may next pick it up: scheduledAt, then each retry. */
    nextAttemptAt: commonFieldDefs.date('next_attempt_at').notNull(),
    attempts: integer('attempts').default(0).notNull(),
    maxAttempts: integer('max_attempts').default(3).notNull(),
    /** Set when claimed; a stale lock means the process died mid-publish. */
    lockedAt: commonFieldDefs.date('locked_at'),
    /**
     * The platform's id for the published post (for X, Buffer's id for it).
     * Set while still 'publishing' when the provider sends the post on after
     * answering (Buffer): the row then waits for it to be confirmed.
     */
    externalPostId: text('linkedin_post_urn'),
    publishedAt: commonFieldDefs.date('published_at'),
    /**
     * When the user deleted the post from the platform. The row stays
     * 'published' as the record ("Deleted from X"), but the one-live index
     * skips it, so the post can be published again as a new row.
     */
    deletedAt: commonFieldDefs.date('deleted_at'),
    error: text('error'),
    errorCode: varchar('error_code', { length: 40 }).$type<PublicationErrorCode>(),
    // The image and first comment, and how they went.
    metadata: jsonb('metadata')
      .$type<{
        /** Set just before the create request: from then the post may exist. */
        postRequestedAt?: string
        imageUrn?: string
        /** The published post's link, when the provider gives one (Buffer). */
        postUrl?: string
        commentUrn?: string
        commentError?: string
        httpStatus?: number
      }>()
      .default({})
      .notNull(),
    ...commonFieldDefs.dates
  },
  table => [
    check(
      'linkedin_publications_status_check',
      sql`${table.status} in (${sqlList(PUBLICATION_STATUSES)})`
    ),
    check(
      'linkedin_publications_trigger_check',
      sql`${table.trigger} in (${sqlList(PUBLICATION_TRIGGERS)})`
    ),
    check(
      'linkedin_publications_publishing_provider_check',
      sql`${table.publishingProvider} in (${sqlList(PUBLISHING_PROVIDERS)})`
    ),
    // A post can be waiting, in flight or published once: what stops a
    // second click, tab or worker from publishing it twice. One deleted from
    // its platform no longer counts, so the post can go out again.
    uniqueIndex('linkedin_publications_one_live_per_draft_uq')
      .on(table.draftId)
      .where(
        sql.raw(
          `status in (${LIVE_PUBLICATION_STATUSES.map(s => `'${s}'`).join(', ')}) and deleted_at is null`
        )
      ),
    index('linkedin_publications_due_idx').on(table.status, table.nextAttemptAt),
    index('linkedin_publications_user_created_idx').on(
      table.userId,
      table.createdAt
    ),
    // The latest publication of each post, for Posts and Schedule.
    index('linkedin_publications_draft_created_idx').on(
      table.draftId,
      table.createdAt
    )
  ]
)

// ---------------------------------------------------------------------------
// 26. Platform Insights (1 per Account and platform) — what an identity's
//     public profile on a platform shows (src/lib/profile-insights)
// ---------------------------------------------------------------------------

export const platformInsightsTable = pgTable(
  'platform_insights',
  {
    id: commonFieldDefs.id(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accountsTable.id, { onDelete: 'cascade' }),
    platform: varchar('platform', { length: 30 }).$type<PlatformId>().notNull(),
    // The profile link analyzed: the identity's profile_links entry for this
    // platform. A different link starts over, with nothing kept.
    profileUrl: text('profile_url').notNull(),
    // How the latest analysis went. A failed refresh keeps the insights an
    // earlier one made, and drafting goes on using them.
    status: varchar('status', { length: 20 })
      .$type<InsightStatus>()
      .default('analyzing')
      .notNull(),
    // The latest insights made (or edited); null until one succeeds.
    insights: jsonb('insights').$type<ProfileInsights>(),
    // The posts they were made from, shown beside them (never sent to drafting).
    posts: jsonb('posts').$type<InsightPost[]>().default([]).notNull(),
    sources: jsonb('sources').$type<InsightSources>().default({}).notNull(),
    // Why the latest analysis could not be made, in words for the user.
    error: text('error'),
    // The latest analysis began: a row still 'analyzing' long after this was
    // interrupted, and this tells a run apart from the one that replaced it.
    startedAt: commonFieldDefs.date('started_at'),
    analyzedAt: commonFieldDefs.date('analyzed_at'),
    // Set when the user edits the insights; a refresh replaces the edits.
    editedAt: commonFieldDefs.date('edited_at'),
    ...commonFieldDefs.dates
  },
  table => [
    unique('platform_insights_account_platform_unique').on(
      table.accountId,
      table.platform
    ),
    check(
      'platform_insights_status_check',
      sql`${table.status} in (${sqlList(INSIGHT_STATUSES)})`
    )
  ]
)

// ---------------------------------------------------------------------------
// 26a. LinkedIn Insights (1 per Account) — dedicated LinkedIn research brief
//      and verified source cache (src/lib/linkedin-insights)
// ---------------------------------------------------------------------------

export const linkedinInsightsTable = pgTable(
  'linkedin_insights',
  {
    id: commonFieldDefs.id(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accountsTable.id, { onDelete: 'cascade' }),
    // Failed refreshes keep the previous brief intact while surfacing `error`.
    status: varchar('status', { length: 20 })
      .$type<LinkedInInsightStatus>()
      .default('idle')
      .notNull(),
    // SHA-256 of the identity inputs (profile, offerings, audiences, region,
    // active LinkedIn goals, knowledge docs). Mismatch marks cache stale.
    contextHash: varchar('context_hash', { length: 64 }),
    brief: jsonb('brief').$type<LinkedInResearchBrief>(),
    sources: jsonb('sources').$type<LinkedInResearchSource[]>().default([]).notNull(),
    queries: jsonb('queries').$type<PlannedLinkedInQuery[]>().default([]).notNull(),
    counts: jsonb('counts').$type<LinkedInResearchCounts>().default({}).notNull(),
    modelUsed: text('model_used'),
    error: text('error'),
    // Claim timestamp for concurrency safety and stale-lock recovery.
    startedAt: commonFieldDefs.date('started_at'),
    fetchedAt: commonFieldDefs.date('fetched_at'),
    expiresAt: commonFieldDefs.date('expires_at'),
    ...commonFieldDefs.dates
  },
  table => [
    unique('linkedin_insights_account_id_unique').on(table.accountId),
    index('linkedin_insights_status_expires_idx').on(
      table.status,
      table.expiresAt
    ),
    check(
      'linkedin_insights_status_check',
      sql`${table.status} in (${sqlList(LINKEDIN_INSIGHT_STATUSES)})`
    )
  ]
)

// ---------------------------------------------------------------------------
// 26a-2. Post Metrics — manual & future automatic metrics for published posts
//        (Phase 2 LinkedIn Analytics; missing metrics stay null)
// ---------------------------------------------------------------------------

export const POST_METRICS_SOURCES = ['manual', 'automatic'] as const
export type PostMetricsSource = (typeof POST_METRICS_SOURCES)[number]

export const postMetricsTable = pgTable(
  'post_metrics',
  {
    id: commonFieldDefs.id(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accountsTable.id, { onDelete: 'cascade' }),
    draftId: uuid('draft_id').references(() => postDraftsTable.id, {
      onDelete: 'set null'
    }),
    publicationId: uuid('publication_id').references(() => publicationsTable.id, {
      onDelete: 'cascade'
    }),
    platform: varchar('platform', { length: 30 })
      .$type<PlatformId>()
      .default(DEFAULT_PLATFORM_ID)
      .notNull(),
    source: varchar('source', { length: 20 })
      .$type<PostMetricsSource>()
      .default('manual')
      .notNull(),
    impressions: integer('impressions'),
    reactions: integer('reactions'),
    comments: integer('comments'),
    shares: integer('shares'),
    // More of what Buffer reports (src/lib/performance): unique people
    // reached, saves, reposts (retweets, reblogs), video views, link clicks,
    // and the network's own engagement rate in percent. Null when not reported.
    reach: integer('reach'),
    saves: integer('saves'),
    reposts: integer('reposts'),
    views: integer('views'),
    clicks: integer('clicks'),
    engagementRate: doublePrecision('engagement_rate'),
    // Anything else the network reported, by Buffer's metric type.
    extra: jsonb('extra').$type<Record<string, number>>().default({}).notNull(),
    // When the network's numbers were last read by Buffer (automatic only).
    platformUpdatedAt: commonFieldDefs.date('platform_updated_at'),
    // Why automatic results could not be read the last time (no values then).
    error: text('error'),
    notes: text('notes'),
    // When the numbers were entered, or last read from Buffer.
    recordedAt: commonFieldDefs.date('recorded_at').defaultNow().notNull(),
    ...commonFieldDefs.dates
  },
  table => [
    uniqueIndex('post_metrics_publication_source_uq')
      .on(table.publicationId, table.source)
      .where(sql`${table.publicationId} is not null`),
    // One row per post and source: a post published again keeps its row,
    // which then follows the newest publication.
    uniqueIndex('post_metrics_draft_source_uq')
      .on(table.draftId, table.source)
      .where(sql`${table.draftId} is not null`),
    index('post_metrics_account_platform_idx').on(
      table.accountId,
      table.platform,
      table.recordedAt
    ),
    check(
      'post_metrics_source_check',
      sql`${table.source} in (${sqlList(POST_METRICS_SOURCES)})`
    )
  ]
)

// ---------------------------------------------------------------------------
// 26a-3. Performance Insights — what each platform's results taught
// ---------------------------------------------------------------------------

// One row per identity and platform (src/lib/performance): the posts with
// results ranked against the platform's usual, comparisons measured in code
// (post type, length, opening, day, time), and lessons the model drew from
// the best and weakest posts, each resting on posts that show it. Lessons
// the author turned off are kept in `dismissed` and never come back.
export const performanceInsightsTable = pgTable(
  'performance_insights',
  {
    id: commonFieldDefs.id(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accountsTable.id, { onDelete: 'cascade' }),
    platform: varchar('platform', { length: 30 }).$type<PlatformId>().notNull(),
    status: varchar('status', { length: 20 })
      .$type<PerformanceStatus>()
      .default('not_enough')
      .notNull(),
    postsWithResults: integer('posts_with_results').default(0).notNull(),
    stats: jsonb('stats').$type<PerformanceStats | null>(),
    ranking: jsonb('ranking').$type<RankedPost[]>().default([]).notNull(),
    summary: text('summary'),
    lessons: jsonb('lessons').$type<PerformanceLesson[]>().default([]).notNull(),
    dismissed: jsonb('dismissed').$type<DismissedLesson[]>().default([]).notNull(),
    // SHA-256 of what the lessons were drawn from: unchanged results are not
    // sent to the model again.
    inputHash: varchar('input_hash', { length: 64 }),
    modelUsed: text('model_used'),
    error: text('error'),
    learnedAt: commonFieldDefs.date('learned_at'),
    ...commonFieldDefs.dates
  },
  table => [
    unique('performance_insights_account_platform_uq').on(
      table.accountId,
      table.platform
    ),
    check(
      'performance_insights_status_check',
      sql`${table.status} in (${sqlList(PERFORMANCE_STATUSES)})`
    )
  ]
)

// ---------------------------------------------------------------------------
// 26a-4. Competitors (1:N with Account) — who an identity competes with, for
//        Competitor Content Intelligence (src/lib/competitors). Kept apart
//        from the capability switch: turning it off keeps these.
// ---------------------------------------------------------------------------

export const competitorsTable = pgTable(
  'competitors',
  {
    id: commonFieldDefs.id(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accountsTable.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 120 }).notNull(),
    websiteUrl: text('website_url'),
    // Public profile links, one per platform (CompetitorProfileLink).
    profiles: jsonb('profiles').$type<CompetitorProfileLink[]>().default([]).notNull(),
    // What the user knows about them: what they sell, why they compete.
    notes: varchar('notes', { length: 500 }).default('').notNull(),
    ...commonFieldDefs.dates
  },
  table => [index('competitors_account_idx').on(table.accountId, table.createdAt)]
)

// One row per identity: the latest competitor research, its state and its
// retries. A failed refresh keeps the last good brief.
export const competitorInsightsTable = pgTable(
  'competitor_insights',
  {
    id: commonFieldDefs.id(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accountsTable.id, { onDelete: 'cascade' }),
    status: varchar('status', { length: 20 })
      .$type<CompetitorInsightStatus>()
      .default('idle')
      .notNull(),
    // computeCompetitorsHash of the competitors the brief was made for.
    competitorsHash: varchar('competitors_hash', { length: 64 }),
    // The competitors the brief covers, so each one's status can be shown.
    competitorIds: jsonb('competitor_ids').$type<string[]>().default([]).notNull(),
    brief: jsonb('brief').$type<CompetitorIntelligenceBrief>(),
    sources: jsonb('sources').$type<CompetitorSource[]>().default([]).notNull(),
    coverage: jsonb('coverage').$type<CompetitorCoverage[]>().default([]).notNull(),
    counts: jsonb('counts').$type<CompetitorResearchCounts>().default({}).notNull(),
    modelUsed: text('model_used'),
    error: text('error'),
    // Failed attempts since the last success, for retry backoff.
    attempts: integer('attempts').default(0).notNull(),
    // Someone pressed Refresh: the next pass researches it whatever its age.
    requestedAt: commonFieldDefs.date('requested_at'),
    // The claim of the refresh in progress (stale after a while).
    startedAt: commonFieldDefs.date('started_at'),
    // The last successful refresh.
    fetchedAt: commonFieldDefs.date('fetched_at'),
    // When the next scheduled refresh is due.
    expiresAt: commonFieldDefs.date('expires_at'),
    ...commonFieldDefs.dates
  },
  table => [
    unique('competitor_insights_account_id_unique').on(table.accountId),
    check(
      'competitor_insights_status_check',
      sql`${table.status} in (${sqlList(COMPETITOR_INSIGHT_STATUSES)})`
    )
  ]
)

// ---------------------------------------------------------------------------
// 26b. Visual Examples — images an identity posts, which new images follow
// ---------------------------------------------------------------------------

// One row per image: from the profile analysis of a platform (replaced each
// time it reads the profile again) or uploaded by the user (kept until
// removed). The image itself is in storage (`storage://examples/...`) or, with
// no bucket, a data URL. See src/lib/visual-examples.
export const visualExamplesTable = pgTable(
  'visual_examples',
  {
    id: commonFieldDefs.id(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accountsTable.id, { onDelete: 'cascade' }),
    platform: varchar('platform', { length: 30 }).$type<PlatformId>().notNull(),
    source: varchar('source', { length: 10 })
      .$type<VisualExampleSource>()
      .notNull(),
    imageUrl: text('image_url').notNull(),
    // The post it was found on; null for an upload.
    postUrl: text('post_url'),
    width: integer('width'),
    height: integer('height'),
    ...commonFieldDefs.dates
  },
  table => [
    index('visual_examples_account_platform_idx').on(
      table.accountId,
      table.platform
    ),
    check(
      'visual_examples_source_check',
      sql`${table.source} in (${sqlList(VISUAL_EXAMPLE_SOURCES)})`
    )
  ]
)

// ---------------------------------------------------------------------------
// 26c. Learning — what the writer learns from the author (src/lib/learning)
// ---------------------------------------------------------------------------

// One row per identity, made the first time its learning runs: whether it
// learns at all, when the author last reset what was learned, and how far
// the feedback has been read and distilled.
export const writingProfilesTable = pgTable('writing_profiles', {
  id: commonFieldDefs.id(),
  accountId: uuid('account_id')
    .notNull()
    .unique()
    .references(() => accountsTable.id, { onDelete: 'cascade' }),
  // Off: nothing is read or distilled, and prompts carry no preferences. The
  // preferences stay, for when it is turned on again.
  enabled: boolean('enabled').default(true).notNull(),
  // Feedback from before this is never read again: set by "Start over".
  resetAt: commonFieldDefs.date('reset_at'),
  // The feedback in the app's own tables was last read into learning_signals.
  harvestedAt: commonFieldDefs.date('harvested_at'),
  // Pending signals were last distilled into preferences.
  distilledAt: commonFieldDefs.date('distilled_at'),
  // Bumped whenever the preferences change; drafts record which they used.
  version: integer('version').default(0).notNull(),
  // Why the last distillation failed, for the Learning page; null when it ran.
  lastError: text('last_error'),
  ...commonFieldDefs.dates
})

// One piece of feedback: an edit, an instruction, a verdict. Read from the
// tables the app already writes (posts, their versions, feedback, ideas,
// blogs and their versions; src/lib/learning/harvest.ts), so nothing the
// author does is slowed by learning, and history from before learning existed
// counts. `dedupeKey` names its source (post_edit:<post>:<version>), so
// reading again updates a row rather than adding one.
export const learningSignalsTable = pgTable(
  'learning_signals',
  {
    id: commonFieldDefs.id(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accountsTable.id, { onDelete: 'cascade' }),
    kind: varchar('kind', { length: 20 }).$type<LearningSignalKind>().notNull(),
    surface: varchar('surface', { length: 10 }).$type<LearningSurface>().notNull(),
    // The post's platform id, 'blog' for a blog or article; null for an idea.
    platform: varchar('platform', { length: 30 }),
    // The post, idea or blog it is about. No foreign key: the signal outlives
    // what it was about, as the preferences it taught do.
    subjectId: uuid('subject_id'),
    dedupeKey: text('dedupe_key').notNull(),
    // What the model wrote and what the author made of it (edits); for a
    // verdict, the piece's opening.
    before: text('before'),
    after: text('after'),
    // The instruction or reason, in the author's words.
    note: text('note'),
    // The edit measured in code (src/lib/learning/edit-features.ts).
    features: jsonb('features').$type<EditFeatures | null>(),
    occurredAt: commonFieldDefs.date('occurred_at').notNull(),
    // When it was last distilled; null while it waits. Updated feedback (a
    // post edited again) is distilled again.
    distilledAt: commonFieldDefs.date('distilled_at'),
    outcome: varchar('outcome', { length: 12 }).$type<SignalOutcome>(),
    ...commonFieldDefs.dates
  },
  table => [
    uniqueIndex('learning_signals_account_key_uq').on(table.accountId, table.dedupeKey),
    index('learning_signals_account_pending_idx').on(table.accountId, table.distilledAt),
    index('learning_signals_account_occurred_idx').on(table.accountId, table.occurredAt),
    check('learning_signals_kind_check', sql`${table.kind} in (${sqlList(LEARNING_SIGNAL_KINDS)})`),
    check('learning_signals_surface_check', sql`${table.surface} in (${sqlList(LEARNING_SURFACES)})`),
    check(
      'learning_signals_outcome_check',
      sql`${table.outcome} is null or ${table.outcome} in (${sqlList(SIGNAL_OUTCOMES)})`
    )
  ]
)

// What the writer follows for one identity: learned from feedback, counted
// from edits, or written by the author. Every prompt that writes for the
// identity reads the active ones that apply to it (src/lib/learning/render.ts).
export const writingPreferencesTable = pgTable(
  'writing_preferences',
  {
    id: commonFieldDefs.id(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accountsTable.id, { onDelete: 'cascade' }),
    // A counted habit's stable name (length:linkedin, phrase:<words>), so
    // counting again updates it; null for learned and written preferences.
    key: text('key'),
    category: varchar('category', { length: 12 }).$type<PreferenceCategory>().notNull(),
    rule: text('rule').notNull(),
    origin: varchar('origin', { length: 10 }).$type<PreferenceOrigin>().notNull(),
    status: varchar('status', { length: 10 }).$type<PreferenceStatus>().notNull(),
    // Empty: the category's surfaces (CATEGORY_SURFACES).
    surfaces: jsonb('surfaces').$type<LearningSurface[]>().default([]).notNull(),
    // Platform ids ('blog' for blogs); empty means every platform.
    platforms: jsonb('platforms').$type<string[]>().default([]).notNull(),
    data: jsonb('data').$type<PreferenceData>().default({}).notNull(),
    evidence: jsonb('evidence')
      .$type<PreferenceEvidence>()
      .default({ signals: [], subjects: [], examples: [] })
      .notNull(),
    // Different pieces the feedback behind it was about.
    support: integer('support').default(0).notNull(),
    // Different pieces whose feedback went against it.
    contradictions: integer('contradictions').default(0).notNull(),
    // Some of that feedback was in the author's words.
    fromWords: boolean('from_words').default(false).notNull(),
    // The author rewrote it: learning never changes or retires it again.
    userEdited: boolean('user_edited').default(false).notNull(),
    lastEvidenceAt: commonFieldDefs.date('last_evidence_at'),
    ...commonFieldDefs.dates
  },
  table => [
    index('writing_preferences_account_idx').on(table.accountId, table.status),
    uniqueIndex('writing_preferences_account_key_uq')
      .on(table.accountId, table.key)
      .where(sql`${table.key} is not null`),
    check('writing_preferences_category_check', sql`${table.category} in (${sqlList(PREFERENCE_CATEGORIES)})`),
    check('writing_preferences_origin_check', sql`${table.origin} in (${sqlList(PREFERENCE_ORIGINS)})`),
    check('writing_preferences_status_check', sql`${table.status} in (${sqlList(PREFERENCE_STATUSES)})`)
  ]
)

// ---------------------------------------------------------------------------
// 27. AI Usage — every paid model call, in one ledger (src/lib/ai/spend.ts)
// ---------------------------------------------------------------------------

// One row per billed call: a model answer, a research-agent step, an
// embedding request, an image. Written by the few functions every paid call
// goes through, so spend outside runs (newsletters, setup, post editing) is
// recorded too, and the spending limit reads it. Run totals (runs.cost_usd)
// are still summed from run_steps; this is the account-wide record.
export const aiUsageTable = pgTable(
  'ai_usage',
  {
    id: commonFieldDefs.id(),
    // Who the call is charged to: the user who owns the work and the identity
    // it was for. The spending limit is per user, so it covers every identity
    // they own and the setup done before an identity exists. Both stay when
    // the identity is deleted, so deleting one does not hand its spend back.
    // Null for shared work no one account caused (embedding the newsletter
    // stories of every workspace at once).
    userId: uuid('user_id').references(() => authUsersTable.id, {
      onDelete: 'set null'
    }),
    accountId: uuid('account_id').references(() => accountsTable.id, {
      onDelete: 'set null'
    }),
    runId: uuid('run_id').references(() => runsTable.id, {
      onDelete: 'set null'
    }),
    // The post the call was for: writing it, its image, slides or video, and
    // every rewrite since, so each post can show what it cost. No foreign
    // key: drafting's calls are recorded before the post row is saved, and a
    // deleted post's spend stays counted. Null for work no one post owns
    // (research, ideation) and for calls from before posts were tagged.
    draftId: uuid('draft_id'),
    source: varchar('source', { length: 20 }).$type<AiSpendSource>().notNull(),
    // A text call's stage (AIStage in src/lib/ai.ts), else 'embedding' or
    // 'image'. Rows copied from run_steps keep the step's stage.
    stage: varchar('stage', { length: 30 }).notNull(),
    model: varchar('model', { length: 100 }).notNull(),
    calls: integer('calls').default(1).notNull(),
    inputTokens: integer('input_tokens').default(0).notNull(),
    outputTokens: integer('output_tokens').default(0).notNull(),
    cacheReadTokens: integer('cache_read_tokens').default(0).notNull(),
    cacheWriteTokens: integer('cache_write_tokens').default(0).notNull(),
    reasoningTokens: integer('reasoning_tokens').default(0).notNull(),
    totalTokens: integer('total_tokens').default(0).notNull(),
    // Unrounded: an embedding request costs millionths of a dollar.
    costUsd: numeric('cost_usd', { precision: 14, scale: 8 })
      .default('0')
      .notNull(),
    // The cost is the rate-table estimate (src/lib/ai/usage.ts), or unknown
    // for an image the gateway did not price, rather than the gateway's bill.
    costEstimated: boolean('cost_estimated').default(false).notNull(),
    createdAt: commonFieldDefs.dates.createdAt
  },
  table => [
    // The spending limit: one user's last 30 days.
    index('ai_usage_user_created_idx').on(table.userId, table.createdAt),
    // The usage cards, and the limit of an identity no user owns.
    index('ai_usage_account_created_idx').on(table.accountId, table.createdAt),
    // Each post's cost, on the posts pages.
    index('ai_usage_draft_idx').on(table.draftId),
    check(
      'ai_usage_source_check',
      sql`${table.source} in (${sqlList(AI_SPEND_SOURCES)})`
    )
  ]
)

// ---------------------------------------------------------------------------
// Onboarding progress (1:1 with Account) — the guided first-post journey
// ---------------------------------------------------------------------------

// Only what saved data cannot show (src/lib/onboarding): the optional steps
// the user chose to leave for later, the steps whose defaults they confirmed
// (preferences, the channels Buffer picked), and whether the guide was put
// away. Everything else is read from the tables the steps write. No row
// until the user skips, confirms or hides something.
export const onboardingProgressTable = pgTable('onboarding_progress', {
  accountId: uuid('account_id')
    .primaryKey()
    .references(() => accountsTable.id, { onDelete: 'cascade' }),
  skipped: jsonb('skipped').$type<string[]>().default([]).notNull(),
  confirmed: jsonb('confirmed').$type<string[]>().default([]).notNull(),
  // The guide was put away (the checklist's done card dismissed).
  hiddenAt: commonFieldDefs.date('hidden_at'),
  // When the first post went out, first noticed; kept for the record.
  completedAt: commonFieldDefs.date('completed_at'),
  ...commonFieldDefs.dates
})

// ---------------------------------------------------------------------------
// Blogs & articles (1:N with Account) — long-form, SEO-ready pieces
// ---------------------------------------------------------------------------

/**
 * A blog post or article for the identity's own website (src/lib/blogs), kept
 * apart from social posts: written from its brief by
 * src/lib/ai/pipeline/blog-run.ts, edited in the document editor, then copied
 * or exported by hand. While a generation runs, `generation_started_at` is its
 * claim token (src/lib/blogs/claim.ts). `lock_version` goes up with every
 * write, so a save from a stale tab is refused instead of overwriting.
 */
export const blogsTable = pgTable(
  'blogs',
  {
    id: commonFieldDefs.id(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accountsTable.id, { onDelete: 'cascade' }),
    // The idea it was started from, if any. Writing a blog never changes the
    // idea's status, which belongs to the post pipeline.
    ideaId: uuid('idea_id').references(() => ideasTable.id, {
      onDelete: 'set null'
    }),
    // The goal whose action the call to action serves, if one was chosen.
    goalId: uuid('goal_id').references(() => goalsTable.id, {
      onDelete: 'set null'
    }),
    kind: varchar('kind', { length: 10 }).$type<BlogKind>().default('blog').notNull(),
    // Publishing, set by the user: blogs go out by hand, outside the app.
    status: varchar('status', { length: 20 })
      .$type<BlogStatus>()
      .default('draft')
      .notNull(),
    generationStatus: varchar('generation_status', { length: 20 })
      .$type<BlogGenerationStatus>()
      .default('generating')
      .notNull(),
    // What a running generation is doing, for the progress view.
    generationStage: varchar('generation_stage', { length: 20 }).$type<BlogGenerationStage>(),
    generationError: text('generation_error'),
    generationStartedAt: commonFieldDefs.date('generation_started_at'),
    generatedAt: commonFieldDefs.date('generated_at'),
    // What was asked for: topic, keywords, length, style, reader, sources.
    brief: jsonb('brief').$type<BlogBrief>().notNull(),
    // The skills picked for it (SkillChoice), used by every writing of it,
    // and those its current text was written with.
    skillIds: jsonb('skill_ids').$type<string[] | null>(),
    skillsUsed: jsonb('skills_used').$type<SkillUse[] | null>(),
    // The page's H1.
    title: text('title').default('').notNull(),
    slug: text('slug').default('').notNull(),
    metaTitle: text('meta_title').default('').notNull(),
    metaDescription: text('meta_description').default('').notNull(),
    primaryKeyword: text('primary_keyword').default('').notNull(),
    // Secondary keywords.
    keywords: jsonb('keywords').$type<string[]>().default([]).notNull(),
    // What the person searching wants; empty for blogs written before it existed.
    searchIntent: varchar('search_intent', { length: 20 })
      .$type<SearchIntent | ''>()
      .default('')
      .notNull(),
    // The plan the text was written from (src/lib/ai/skills/blog-planning).
    plan: jsonb('plan').$type<BlogPlan>(),
    // The featured image (a storage key or data URL, with its alt text), or
    // the reason the last attempt failed; null when there is none.
    featuredImage: jsonb('featured_image').$type<FeaturedImage>(),
    // The last check of its citations (src/lib/blogs/citations.ts).
    verification: jsonb('verification').$type<BlogVerification>(),
    // Pages of the identity's site the text links, or could.
    internalLinks: jsonb('internal_links')
      .$type<InternalLink[]>()
      .default([])
      .notNull(),
    // Questions people search about the topic ("People also ask", related
    // searches), gathered with the research; reused without new research.
    searchQuestions: jsonb('search_questions')
      .$type<SearchQuestion[]>()
      .default([])
      .notNull(),
    // The section pictures, append-only: image nodes in the text name them
    // by id (src/lib/blogs/types.ts, BlogImage).
    images: jsonb('images').$type<BlogImage[]>().default([]).notNull(),
    // The body as TipTap document JSON (src/lib/blogs/doc.ts): H2/H3 only.
    content: jsonb('content')
      .$type<BlogDoc>()
      .default({ type: 'doc', content: [] })
      .notNull(),
    faq: jsonb('faq').$type<FaqItem[]>().default([]).notNull(),
    // The evidence it was written from, the cited ones marked; reused when
    // regenerating without new research.
    sources: jsonb('sources').$type<BlogSource[]>().default([]).notNull(),
    wordCount: integer('word_count').default(0).notNull(),
    // The latest truth, writing and SEO checks, as of the last write.
    checks: jsonb('checks').$type<LintFinding[]>().default([]).notNull(),
    selfFlags: jsonb('self_flags').$type<string[]>().default([]).notNull(),
    // What every generation and rewrite of it has cost, summed.
    usage: jsonb('usage').$type<Partial<CallUsage>>().default({}).notNull(),
    model: varchar('model', { length: 100 }),
    lockVersion: integer('lock_version').default(1).notNull(),
    publishedUrl: text('published_url'),
    publishedAt: commonFieldDefs.date('published_at'),
    // Where it went out: a website or CMS (src/lib/blogs/destinations.ts),
    // never a social platform. Null for a draft, and for a blog marked
    // published before the app asked where.
    publishedTo: varchar('published_to', { length: 20 }).$type<BlogDestinationId>(),
    // The secret in its public link (/share/<token>, src/lib/blogs/share.ts):
    // anyone with the link reads the saved text, without signing in. Null
    // when it is not shared; sharing again makes a new one, so an old link
    // stays off.
    shareToken: text('share_token'),
    // What the public link shows after the body: the FAQ and the References
    // (src/lib/blogs/render.ts, BlogInclude). Kept when sharing stops, so
    // sharing again shows what it did.
    shareFaq: boolean('share_faq').default(true).notNull(),
    shareSources: boolean('share_sources').default(true).notNull(),
    ...commonFieldDefs.dates
  },
  table => [
    index('blogs_account_updated_idx').on(table.accountId, table.updatedAt),
    uniqueIndex('blogs_share_token_uq').on(table.shareToken),
    check('blogs_kind_check', sql`${table.kind} in (${sqlList(BLOG_KINDS)})`),
    check('blogs_status_check', sql`${table.status} in (${sqlList(BLOG_STATUSES)})`),
    check(
      'blogs_generation_status_check',
      sql`${table.generationStatus} in (${sqlList(BLOG_GENERATION_STATUSES)})`
    ),
    check(
      'blogs_published_to_check',
      sql`${table.publishedTo} is null or ${table.publishedTo} in (${sqlList(BLOG_DESTINATION_IDS)})`
    ),
    check(
      'blogs_search_intent_check',
      sql`${table.searchIntent} = '' or ${table.searchIntent} in (${sqlList(SEARCH_INTENTS)})`
    )
  ]
)

/**
 * An earlier version of a blog's text, kept so it can be restored: saved just
 * before an edit, a regenerate, a section rewrite or a restore overwrites it.
 */
export const blogRevisionsTable = pgTable(
  'blog_revisions',
  {
    id: commonFieldDefs.id(),
    blogId: uuid('blog_id')
      .notNull()
      .references(() => blogsTable.id, { onDelete: 'cascade' }),
    // 1, 2, 3… per blog, oldest first.
    number: integer('number').notNull(),
    replacedBy: varchar('replaced_by', { length: 20 }).$type<BlogReplacedBy>().notNull(),
    // What the user asked for when regenerating or rewriting, if anything.
    instruction: text('instruction'),
    snapshot: jsonb('snapshot').$type<BlogSnapshot>().notNull(),
    createdAt: commonFieldDefs.dates.createdAt
  },
  table => [
    uniqueIndex('blog_revisions_blog_number_uq').on(table.blogId, table.number)
  ]
)

// ---------------------------------------------------------------------------
// 28. Assistant chats (threads, messages, actions)
// ---------------------------------------------------------------------------
// Made for the in-app AI Copilot (removed 2026-12-04). Since 2026-12-07 Kavi,
// the content assistant, saves its chats in agent_threads and agent_messages
// (src/lib/assistant/chats.ts). Its approvals are signed instead of stored;
// what its tools did, and what the user declined, is in agent_actions
// (src/lib/assistant/actions.ts). The Copilot's agent_approvals table was
// dropped in 0082.

const AGENT_MESSAGE_ROLES = ['user', 'assistant', 'system'] as const

/** A chat with the assistant, for one user and identity. */
export const agentThreadsTable = pgTable(
  'agent_threads',
  {
    id: commonFieldDefs.id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => authUsersTable.id, { onDelete: 'cascade' }),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accountsTable.id, { onDelete: 'cascade' }),
    title: text('title').default('New chat').notNull(),
    summary: text('summary'),
    summaryUpToSeq: integer('summary_up_to_seq').default(0).notNull(),
    loadedSkills: jsonb('loaded_skills').$type<string[]>().default([]).notNull(),
    /** Ideas the user picked on a pick card in this chat: the only ones Kavi may write. */
    pickedIdeaIds: jsonb('picked_idea_ids')
      .$type<string[]>()
      .default([])
      .notNull(),
    activeTurnLockUntil: commonFieldDefs.date('active_turn_lock_until'),
    archivedAt: commonFieldDefs.date('archived_at'),
    lastMessageAt: commonFieldDefs
      .date('last_message_at')
      .defaultNow()
      .notNull(),
    ...commonFieldDefs.dates
  },
  table => [
    index('agent_threads_user_account_last_idx').on(
      table.userId,
      table.accountId,
      table.lastMessageAt
    )
  ]
)

/** One message in an assistant chat, as AI SDK UIMessage parts. */
export const agentMessagesTable = pgTable(
  'agent_messages',
  {
    id: commonFieldDefs.id(),
    threadId: uuid('thread_id')
      .notNull()
      .references(() => agentThreadsTable.id, { onDelete: 'cascade' }),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accountsTable.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    role: varchar('role', { length: 20 })
      .$type<(typeof AGENT_MESSAGE_ROLES)[number]>()
      .notNull(),
    parts: jsonb('parts').$type<unknown[]>().default([]).notNull(),
    model: varchar('model', { length: 100 }),
    usage: jsonb('usage').$type<Partial<CallUsage>>(),
    createdAt: commonFieldDefs.dates.createdAt
  },
  table => [
    uniqueIndex('agent_messages_thread_seq_uq').on(table.threadId, table.seq),
    index('agent_messages_account_idx').on(table.accountId, table.createdAt),
    check(
      'agent_messages_role_check',
      sql`${table.role} in (${sqlList(AGENT_MESSAGE_ROLES)})`
    )
  ]
)

/**
 * write: Kavi changed something; critical: it ran after the user approved
 * it on a card; choice: what the user picked or decided on a card (ideas and
 * formats to write, posts to fix), recorded when the browser answers.
 */
export const AGENT_ACTION_RISKS = ['write', 'critical', 'choice'] as const
export type AgentActionRisk = (typeof AGENT_ACTION_RISKS)[number]

/**
 * running: started (a background rewrite stays here until it ends); done and
 * failed: how it ended; declined: the user said no on its approval card.
 */
export const AGENT_ACTION_STATUSES = [
  'running',
  'done',
  'failed',
  'declined'
] as const
export type AgentActionStatus = (typeof AGENT_ACTION_STATUSES)[number]

/**
 * One thing Kavi did, or was refused by the user: a call to a tool that
 * changes something, or the user's answer on a card. Written by the server, never from the browser's copy of
 * the chat, so it is the record of who approved what. A tool call runs at
 * most once (the unique call id), so an approval sent again cannot repeat it.
 */
export const agentActionsTable = pgTable(
  'agent_actions',
  {
    id: commonFieldDefs.id(),
    // Kept when the chat is deleted: the record outlives the conversation.
    threadId: uuid('thread_id').references(() => agentThreadsTable.id, {
      onDelete: 'set null'
    }),
    userId: uuid('user_id')
      .notNull()
      .references(() => authUsersTable.id, { onDelete: 'cascade' }),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accountsTable.id, { onDelete: 'cascade' }),
    toolCallId: varchar('tool_call_id', { length: 200 }).notNull(),
    toolName: varchar('tool_name', { length: 64 }).notNull(),
    risk: varchar('risk', { length: 20 }).$type<AgentActionRisk>().notNull(),
    input: jsonb('input').$type<unknown>(),
    status: varchar('status', { length: 20 })
      .$type<AgentActionStatus>()
      .notNull(),
    /** Critical tools: true when it ran after the user approved, false when declined. */
    approved: boolean('approved'),
    /** The user's words on the approval card (a change asked for, posts left out). */
    reason: text('reason'),
    result: jsonb('result').$type<unknown>(),
    error: text('error'),
    finishedAt: commonFieldDefs.date('finished_at'),
    createdAt: commonFieldDefs.dates.createdAt
  },
  table => [
    uniqueIndex('agent_actions_account_call_uq').on(
      table.accountId,
      table.toolCallId
    ),
    index('agent_actions_account_created_idx').on(
      table.accountId,
      table.createdAt
    ),
    index('agent_actions_thread_tool_idx').on(table.threadId, table.toolName),
    check(
      'agent_actions_status_check',
      sql`${table.status} in (${sqlList(AGENT_ACTION_STATUSES)})`
    ),
    check(
      'agent_actions_risk_check',
      sql`${table.risk} in (${sqlList(AGENT_ACTION_RISKS)})`
    )
  ]
)

// ---------------------------------------------------------------------------
// Convenience aliases
// ---------------------------------------------------------------------------

export const accounts = accountsTable
export const voiceConfigs = voiceConfigsTable
export const offerings = offeringsTable
export const samplePosts = samplePostsTable
export const writingExampleImports = writingExampleImportsTable
export const audiences = audiencesTable
export const knowledgeDocuments = knowledgeDocumentsTable
export const goals = goalsTable
export const preferences = preferencesTable
export const runs = runsTable
export const runSteps = runStepsTable
export const researchFindings = researchFindingsTable
export const ideas = ideasTable
export const postDrafts = postDraftsTable
export const postVariants = postVariantsTable
export const postRevisions = postRevisionsTable
export const postCitations = postCitationsTable
export const postMedia = postMediaTable
export const postSlides = postSlidesTable
export const schedules = schedulesTable
export const feedback = feedbackTable
export const newsletters = newslettersTable

// Backward-compatible aliases
export const draftsTable = postDraftsTable
export const drafts = postDraftsTable

// ---------------------------------------------------------------------------
// Inferred TypeScript types
// ---------------------------------------------------------------------------

export type Account = typeof accountsTable.$inferSelect
export type NewAccount = typeof accountsTable.$inferInsert

export type VoiceConfig = typeof voiceConfigsTable.$inferSelect
export type NewVoiceConfig = typeof voiceConfigsTable.$inferInsert

export type Offering = typeof offeringsTable.$inferSelect
export type NewOffering = typeof offeringsTable.$inferInsert

export type SamplePost = typeof samplePostsTable.$inferSelect
export type NewSamplePost = typeof samplePostsTable.$inferInsert
export type WritingExampleImport = typeof writingExampleImportsTable.$inferSelect
export type NewWritingExampleImport = typeof writingExampleImportsTable.$inferInsert

export type Audience = typeof audiencesTable.$inferSelect
export type NewAudience = typeof audiencesTable.$inferInsert

export type KnowledgeDocument = typeof knowledgeDocumentsTable.$inferSelect
export type NewKnowledgeDocument = typeof knowledgeDocumentsTable.$inferInsert

export type DocumentChunk = typeof documentChunksTable.$inferSelect
export type NewDocumentChunk = typeof documentChunksTable.$inferInsert

export type KnowledgeSource = typeof knowledgeSourcesTable.$inferSelect
export type NewKnowledgeSource = typeof knowledgeSourcesTable.$inferInsert

export type KnowledgeCrawl = typeof knowledgeCrawlsTable.$inferSelect

export type Goal = typeof goalsTable.$inferSelect
export type NewGoal = typeof goalsTable.$inferInsert

export type Preference = typeof preferencesTable.$inferSelect
export type NewPreference = typeof preferencesTable.$inferInsert

export type Run = typeof runsTable.$inferSelect
export type NewRun = typeof runsTable.$inferInsert

export type RunStep = typeof runStepsTable.$inferSelect
export type NewRunStep = typeof runStepsTable.$inferInsert

export type ResearchFinding = typeof researchFindingsTable.$inferSelect
export type NewResearchFinding = typeof researchFindingsTable.$inferInsert

export type Idea = typeof ideasTable.$inferSelect
export type NewIdea = typeof ideasTable.$inferInsert

export type PostDraft = typeof postDraftsTable.$inferSelect
export type NewPostDraft = typeof postDraftsTable.$inferInsert
export type Draft = PostDraft

export type PostVariant = typeof postVariantsTable.$inferSelect
export type NewPostVariant = typeof postVariantsTable.$inferInsert

export type PostRevision = typeof postRevisionsTable.$inferSelect
export type NewPostRevision = typeof postRevisionsTable.$inferInsert

export type PostCitation = typeof postCitationsTable.$inferSelect
export type NewPostCitation = typeof postCitationsTable.$inferInsert

export type PostMedia = typeof postMediaTable.$inferSelect
export type PostSlide = typeof postSlidesTable.$inferSelect
export type NewPostSlide = typeof postSlidesTable.$inferInsert
export type NewPostMedia = typeof postMediaTable.$inferInsert


export type Schedule = typeof schedulesTable.$inferSelect
export type NewSchedule = typeof schedulesTable.$inferInsert

export type Feedback = typeof feedbackTable.$inferSelect
export type NewFeedback = typeof feedbackTable.$inferInsert

export type BrandTheme = typeof brandThemesTable.$inferSelect
export type NewBrandTheme = typeof brandThemesTable.$inferInsert

export type Newsletter = typeof newslettersTable.$inferSelect
export type NewNewsletter = typeof newslettersTable.$inferInsert

export type MailSyncState = typeof mailSyncStateTable.$inferSelect

export type NewMailMessage = typeof mailMessagesTable.$inferInsert

export type IntelArticle = typeof intelArticlesTable.$inferSelect
export type IntelMention = typeof intelMentionsTable.$inferSelect

export type PlatformConnection = typeof platformConnectionsTable.$inferSelect
export type BufferConnection = typeof bufferConnectionsTable.$inferSelect
export type BufferChannelRow = typeof bufferChannelsTable.$inferSelect
export type PublishingSettings = typeof publishingSettingsTable.$inferSelect
export type PostizConnection = typeof postizConnectionsTable.$inferSelect
export type PostizChannelRow = typeof postizChannelsTable.$inferSelect
export type BundleTeam = typeof bundleTeamsTable.$inferSelect
export type BundleAccountRow = typeof bundleAccountsTable.$inferSelect
export type Publication = typeof publicationsTable.$inferSelect
export type PlatformInsightRow = typeof platformInsightsTable.$inferSelect
export type LinkedInInsightRow = typeof linkedinInsightsTable.$inferSelect
export type CompetitorRow = typeof competitorsTable.$inferSelect
export type CompetitorInsightRow = typeof competitorInsightsTable.$inferSelect
export type PostMetricRow = typeof postMetricsTable.$inferSelect
export type PerformanceInsightRow = typeof performanceInsightsTable.$inferSelect
export type NewPostMetricRow = typeof postMetricsTable.$inferInsert
export type AiUsageRow = typeof aiUsageTable.$inferSelect
export type Blog = typeof blogsTable.$inferSelect
export type NewBlog = typeof blogsTable.$inferInsert
export type BlogRevision = typeof blogRevisionsTable.$inferSelect
export type WritingProfile = typeof writingProfilesTable.$inferSelect
export type LearningSignal = typeof learningSignalsTable.$inferSelect
export type NewLearningSignal = typeof learningSignalsTable.$inferInsert
export type WritingPreference = typeof writingPreferencesTable.$inferSelect

// ---------------------------------------------------------------------------
// Email preferences (1:1 with a user): the weekly results email
// ---------------------------------------------------------------------------

/**
 * What a user gets by email besides sign-in codes. No row means the
 * defaults: the weekly results email on (src/lib/performance/weekly.ts).
 */
export const emailPreferencesTable = pgTable('email_preferences', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => authUsersTable.id, { onDelete: 'cascade' }),
  weeklyResults: boolean('weekly_results').default(true).notNull(),
  // When the weekly email was last considered (sent, or nothing to report):
  // claimed before sending, so it goes out once a week at most.
  weeklyResultsCheckedAt: commonFieldDefs.date('weekly_results_checked_at'),
  weeklyResultsSentAt: commonFieldDefs.date('weekly_results_sent_at'),
  // The secret in the email's unsubscribe link (/api/email/unsubscribe).
  unsubscribeToken: text('unsubscribe_token').notNull().unique(),
  ...commonFieldDefs.dates
})

// ---------------------------------------------------------------------------
// Google Search Console (1:1 with Account): how blogs do in Google search
// ---------------------------------------------------------------------------

/**
 * An identity's Google Search Console connection: the Google account's
 * refresh token (encrypted, bound to the identity's id), the properties it
 * can read and the one the identity's blogs are on.
 */
export const searchConsoleConnectionsTable = pgTable(
  'search_console_connections',
  {
    id: commonFieldDefs.id(),
    accountId: uuid('account_id')
      .notNull()
      .unique()
      .references(() => accountsTable.id, { onDelete: 'cascade' }),
    connectedBy: uuid('connected_by').references(() => authUsersTable.id, {
      onDelete: 'set null'
    }),
    googleEmail: text('google_email'),
    refreshToken: text('refresh_token').notNull(),
    sites: jsonb('sites').$type<string[]>().default([]).notNull(),
    // Null until a property is chosen (or matched to the blogs' addresses).
    siteUrl: text('site_url'),
    status: varchar('status', { length: 20 })
      .$type<SearchConsoleStatus>()
      .default('connected')
      .notNull(),
    lastError: text('last_error'),
    lastSyncedAt: commonFieldDefs.date('last_synced_at'),
    ...commonFieldDefs.dates
  },
  table => [
    check(
      'search_console_connections_status_check',
      sql`${table.status} in (${sqlList(SEARCH_CONSOLE_STATUSES)})`
    )
  ]
)

/**
 * A published blog's Google search results: the last SEARCH_WINDOW_DAYS
 * and the last SEARCH_WEEK_DAYS, ending SEARCH_LAG_DAYS back, with the
 * searches that showed it. One row per blog, replaced on every read.
 */
export const blogSearchResultsTable = pgTable(
  'blog_search_results',
  {
    blogId: uuid('blog_id')
      .primaryKey()
      .references(() => blogsTable.id, { onDelete: 'cascade' }),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accountsTable.id, { onDelete: 'cascade' }),
    siteUrl: text('site_url').notNull(),
    pageUrl: text('page_url').notNull(),
    startDate: date('start_date', { mode: 'string' }).notNull(),
    endDate: date('end_date', { mode: 'string' }).notNull(),
    clicks: integer('clicks').default(0).notNull(),
    impressions: integer('impressions').default(0).notNull(),
    // Clicks over impressions (0.034 is 3.4%), and average position.
    ctr: doublePrecision('ctr'),
    position: doublePrecision('position'),
    weekClicks: integer('week_clicks').default(0).notNull(),
    weekImpressions: integer('week_impressions').default(0).notNull(),
    queries: jsonb('queries').$type<SearchQueryRow[]>().default([]).notNull(),
    fetchedAt: commonFieldDefs.date('fetched_at').notNull(),
    ...commonFieldDefs.dates
  },
  table => [index('blog_search_results_account_idx').on(table.accountId)]
)

export type EmailPreferences = typeof emailPreferencesTable.$inferSelect
export type SearchConsoleConnection = typeof searchConsoleConnectionsTable.$inferSelect
export type BlogSearchResult = typeof blogSearchResultsTable.$inferSelect
