/**
 * The knowledge base's plain constants and shapes: the schema, the crawler,
 * search and the Knowledge page all read them, so nothing here may import
 * server-only code. Design: docs/KNOWLEDGE_BASE_RAG.md.
 */

/**
 * Where a knowledge document came from. A website source owns many
 * documents (its pages); every other kind owns one.
 *
 * - website: a site the pass discovers and refreshes;
 * - page: one web page, read again every refreshDays;
 * - text: pasted text (an "artifact"), never refreshed;
 * - file: an uploaded file (not built yet);
 * - newsletter: documents saved from newsletters before stories had a table
 *   of their own.
 */
export const KNOWLEDGE_SOURCE_KINDS = [
  'website',
  'page',
  'text',
  'file',
  'newsletter'
] as const
export type KnowledgeSourceKind = (typeof KNOWLEDGE_SOURCE_KINDS)[number]

/** Kinds the knowledge pass reads from the web. */
export const CRAWLED_SOURCE_KINDS = [
  'website',
  'page'
] as const satisfies readonly KnowledgeSourceKind[]

export const KNOWLEDGE_SOURCE_STATUSES = ['active', 'paused', 'error'] as const
export type KnowledgeSourceStatus = (typeof KNOWLEDGE_SOURCE_STATUSES)[number]

/**
 * A document's state. Only active documents have chunks, so search never
 * needs to look at the status.
 *
 * - pending: found by a crawl, not read yet;
 * - active: read, chunked and searchable;
 * - failed: could not be read three times in a row;
 * - gone: removed from the site (404, 410, redirected away); kept as a
 *   tombstone for 30 days;
 * - excluded: left out by its owner, by noindex or robots.txt, or as a
 *   duplicate of another page.
 */
export const KNOWLEDGE_DOCUMENT_STATUSES = [
  'pending',
  'active',
  'failed',
  'gone',
  'excluded'
] as const
export type KnowledgeDocumentStatus =
  (typeof KNOWLEDGE_DOCUMENT_STATUSES)[number]

/** Statuses the pass still reads. */
export const READABLE_DOCUMENT_STATUSES = [
  'pending',
  'active',
  'failed'
] as const satisfies readonly KnowledgeDocumentStatus[]

/** What a page is, from its address and JSON-LD (crawl/page-type.ts). */
export const PAGE_TYPES = [
  'home',
  'product',
  'pricing',
  'about',
  'case_study',
  'blog',
  'docs',
  'faq',
  'careers',
  'legal',
  'contact',
  'other'
] as const
export type PageType = (typeof PAGE_TYPES)[number]

/** Pages that rarely hold facts worth a post: no AI summary, left out of search by default. */
export const LOW_VALUE_PAGE_TYPES: readonly PageType[] = [
  'careers',
  'legal',
  'contact'
]

export const PAGE_TYPE_LABELS: Record<PageType, string> = {
  home: 'Home',
  product: 'Product',
  pricing: 'Pricing',
  about: 'About',
  case_study: 'Case study',
  blog: 'Blog post',
  docs: 'Docs',
  faq: 'FAQ',
  careers: 'Careers',
  legal: 'Legal',
  contact: 'Contact',
  other: 'Other'
}

export const CHUNK_KINDS = ['section', 'summary', 'faq', 'table'] as const
export type ChunkKind = (typeof CHUNK_KINDS)[number]

export const CRAWL_TRIGGERS = [
  'initial',
  'schedule',
  'manual',
  'agent'
] as const
export type CrawlTrigger = (typeof CRAWL_TRIGGERS)[number]

export const CRAWL_STATUSES = [
  'fetching',
  'done',
  'failed',
  'cancelled'
] as const
export type CrawlStatus = (typeof CRAWL_STATUSES)[number]

export interface KnowledgeSourceSettings {
  /** Website: pages kept, by priority. */
  maxPages: number
  /** Website: only these path prefixes when any are given, e.g. ['/products']. */
  includePaths: string[]
  /** Website: never these path prefixes, e.g. ['/careers']. */
  excludePaths: string[]
  /** Days between refreshes; 0 = only when someone presses Refresh. */
  refreshDays: number
  /** Website: newest blog and news posts kept. */
  blogPostsKept: number
}

/** What crawls learned about a source, and a refresh someone asked for. */
export interface KnowledgeCrawlState {
  /** Whether the sitemap's lastmod values look real (not all equal, not all today). */
  lastmodTrusted?: boolean
  /** Hashes of lines repeated on most pages (menus, footers, banners). */
  boilerplate?: string[]
  /** Sitemaps found, for the next discovery. */
  sitemaps?: string[]
  /** A refresh someone asked for, taken by the next discovery. */
  request?: {
    trigger: Extract<CrawlTrigger, 'manual' | 'agent'>
    by: string | null
    at: string
  }
}

export interface KnowledgeCrawlStats {
  discovered: number
  fetched: number
  notModified: number
  unchanged: number
  changed: number
  added: number
  removed: number
  failed: number
  excluded: number
  chunksEmbedded: number
  chunksReused: number
  extractions: number
}

export const EMPTY_CRAWL_STATS: KnowledgeCrawlStats = {
  discovered: 0,
  fetched: 0,
  notModified: 0,
  unchanged: 0,
  changed: 0,
  added: 0,
  removed: 0,
  failed: 0,
  excluded: 0,
  chunksEmbedded: 0,
  chunksReused: 0,
  extractions: 0
}

/** JSON-LD facts kept with a page (crawl/main-content.ts). */
export interface PageStructuredData {
  faq?: Array<{ question: string; answer: string }>
  offers?: Array<{ name: string; price?: string; currency?: string }>
  author?: string
  datePublished?: string
  dateModified?: string
  organization?: { name?: string; sameAs?: string[] }
  description?: string
}

export const KNOWLEDGE_LIMITS = {
  /** Website pages kept by default, and at most. */
  defaultMaxPages: 100,
  maxPagesCap: 500,
  /** A first crawl reads fewer pages, so setup feels quick; the next refresh fills up. */
  initialCrawlPages: 50,
  defaultBlogPostsKept: 30,
  /** Per identity, across its sources. */
  identityMaxPages: 2000,
  identityMaxChunks: 20_000,
  /** A page's chunks. */
  maxChunksPerPage: 120,
  /** Manual refreshes. */
  sourceRefreshCooldownMs: 10 * 60_000,
  userManualRefreshesPerDay: 20,
  /** Removed pages are kept as tombstones this long. */
  tombstoneDays: 30,
  crawlHistoryDays: 90,
  /** Failed reads in a row before a page is marked failed. */
  pageFailuresBeforeFailed: 3,
  /** Failed crawls in a row before a source stops refreshing. */
  sourceFailuresBeforeError: 5
} as const

export function defaultSourceSettings(
  kind: KnowledgeSourceKind,
  isOwn = false
): KnowledgeSourceSettings {
  return {
    maxPages:
      kind === 'website' ? (isOwn ? KNOWLEDGE_LIMITS.defaultMaxPages : 50) : 1,
    includePaths: [],
    excludePaths: [],
    refreshDays: kind === 'website' ? 7 : kind === 'page' ? 30 : 0,
    blogPostsKept: KNOWLEDGE_LIMITS.defaultBlogPostsKept
  }
}

/** Settings read from a row, with anything missing or out of range set to its default. */
export function normalizeSourceSettings(
  kind: KnowledgeSourceKind,
  raw: Partial<KnowledgeSourceSettings> | null | undefined,
  isOwn = false
): KnowledgeSourceSettings {
  const base = defaultSourceSettings(kind, isOwn)
  const int = (value: unknown, min: number, max: number, fallback: number) =>
    typeof value === 'number' && Number.isFinite(value)
      ? Math.min(max, Math.max(min, Math.round(value)))
      : fallback
  const paths = (value: unknown) =>
    Array.isArray(value)
      ? [
          ...new Set(
            value
              .filter((p): p is string => typeof p === 'string')
              .map(normalizePathPrefix)
              .filter((p): p is string => p !== null)
          )
        ].slice(0, 20)
      : []
  return {
    maxPages:
      kind === 'website'
        ? int(raw?.maxPages, 1, KNOWLEDGE_LIMITS.maxPagesCap, base.maxPages)
        : 1,
    includePaths: paths(raw?.includePaths),
    excludePaths: paths(raw?.excludePaths),
    refreshDays: int(raw?.refreshDays, 0, 90, base.refreshDays),
    blogPostsKept: int(raw?.blogPostsKept, 0, 200, base.blogPostsKept)
  }
}

/** "products/" or "/products" → "/products"; null for anything that is not a path. */
export function normalizePathPrefix(value: string): string | null {
  const trimmed = value.trim()
  if (!trimmed || /\s/.test(trimmed) || /^[a-z]+:/i.test(trimmed)) return null
  const path = `/${trimmed.replace(/^\/+/, '')}`.replace(/\/+$/, '')
  return path === '' ? '/' : path.toLowerCase()
}
