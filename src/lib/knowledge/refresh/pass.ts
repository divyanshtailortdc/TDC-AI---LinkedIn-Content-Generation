import 'server-only'

import { db } from '@/db'
import {
  aiUsageTable,
  documentChunksTable,
  knowledgeCrawlsTable,
  knowledgeDocumentsTable,
  knowledgeSourcesTable,
  type KnowledgeCrawl,
  type KnowledgeDocument,
  type KnowledgeSource
} from '@/db/schema'
import { extractKnowledgeClaims } from '@/lib/ai/skills/knowledge-extraction'
import { extractHeuristically } from '@/lib/ai/skills/knowledge-extraction/fallback'
import type { KnowledgeExtractionResult } from '@/lib/ai/skills/knowledge-extraction/schema'
import { AiSpendLimitError, withAiSpend } from '@/lib/ai/spend'
import { titleFromUrl } from '@/lib/blogs/link-candidates'
import {
  and,
  eq,
  gte,
  inArray,
  isNull,
  lte,
  notInArray,
  or,
  sql,
  type SQL
} from 'drizzle-orm'
import { createHash } from 'node:crypto'
import { removeBoilerplate } from '../crawl/boilerplate'
import { discoverSite, robotsAllow, robotsFor } from '../crawl/discover'
import {
  fetchPage,
  webFetcher,
  type Fetcher,
  type JinaReader
} from '../crawl/fetch-page'
import { detectPageType } from '../crawl/page-type'
import {
  isWantedPage,
  normalizePageUrl,
  originOf,
  pagePriority
} from '../crawl/urls'
import { chunkHash, chunkPage, embeddingInput } from '../index/chunk'
import type { KnowledgeEmbedder } from '../index/embedder'
import {
  accountsWithUnembeddedChunks,
  embedMissingChunks,
  indexDocument,
  savedChunkHashes
} from '../index/index-document'
import {
  EMPTY_CRAWL_STATS,
  KNOWLEDGE_LIMITS,
  normalizeSourceSettings,
  READABLE_DOCUMENT_STATUSES,
  type CrawlTrigger,
  type KnowledgeCrawlStats,
  type KnowledgeSourceSettings
} from '../types'
import {
  decideExtraction,
  nextPageRefresh,
  nextSourceRefresh,
  pageRetryDelayMs,
  sourceRetryDelayMs
} from './decide'
import { flagStaleCitations } from './stale-citations'

/**
 * The knowledge pass (docs/KNOWLEDGE_BASE_RAG.md §5.7): every minute on the
 * worker, from /api/cron/jobs, and after a manual refresh.
 *
 * 1. Discovery: claims a few sources due for a refresh, finds their pages,
 *    and opens a crawl; the pages to read become due at the crawl's start.
 * 2. Pages: claims due pages (at most 5 per identity per pass, so one big
 *    site cannot hold up the rest), reads them politely (one request at a
 *    time per host, 500 ms or the site's Crawl-delay apart), and applies the
 *    outcome: unchanged, changed (re-chunked, re-embedded only where chunks
 *    changed, re-summarised only when the change is real), removed,
 *    excluded or failed.
 * 3. Finishing: a crawl with no due page left gets its counts and cost, and
 *    its source the next refresh date.
 * 4. Embedding: chunks written without a vector (spend limit, no model) are
 *    embedded a batch at a time.
 *
 * Safe in several processes at once: sources and pages are claimed with
 * conditional updates, and a claim older than 10 minutes can be taken over.
 * Spend goes to the identity under source 'knowledge' (its daily limit,
 * AI_KNOWLEDGE_DAILY_LIMIT_USD); past it, pages get a summary written
 * without AI and their chunks wait for a vector.
 */

const CLAIM_STALE_MS = 10 * 60_000
const CRAWL_MAX_OPEN_MS = 6 * 3_600_000
const PAGES_PER_IDENTITY = 5
const HOST_CONCURRENCY = 3
const MIN_REQUEST_GAP_MS = 500
const EXTRACTION_TIMEOUT_MS = 45_000
/** Pages due within this long of a crawl are read in it, so a crawl reads the site at once. */
const DUE_SOON_MS = 12 * 3_600_000
const MAX_LINK_DEPTH = 2

export interface PassOptions {
  fetcher?: Fetcher
  readJina?: JinaReader | null
  now?: () => Date
  deadlineMs?: number
  maxPages?: number
  maxDiscoveries?: number
  /** Gap between requests to one host; tests set 0. */
  requestGapMs?: number
  /** The model calls, replaced in tests: the configured embedder when absent (null: none)… */
  embedder?: KnowledgeEmbedder | null
  /** …and the summary-and-claims extraction (extractKnowledgeClaims). */
  extract?: (title: string, text: string) => Promise<KnowledgeExtractionResult>
  /** Only these identities' sources, pages and crawls (tests); every identity when absent. */
  accountIds?: string[]
}

export interface PassResult {
  discovered: number
  pages: number
  finished: number
  embedded: number
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')
const words = (text: string) =>
  text.split(/\s+/).filter(w => /[\p{L}\p{N}]/u.test(w)).length
const message = (err: unknown) =>
  (err instanceof Error ? err.message : String(err)).slice(0, 500)

/** Adds to a crawl's counters in one statement, so passes running side by side do not lose counts. */
async function bumpStats(
  crawlId: string | null,
  delta: Partial<KnowledgeCrawlStats>,
  database: typeof db | Tx = db
) {
  if (!crawlId) return
  const entries = Object.entries(delta).filter(([, n]) => n)
  if (entries.length === 0) return
  const merged = sql.join(
    entries.map(
      ([key, n]) =>
        sql`${key}::text, coalesce((stats->>${key})::int, 0) + ${n}::int`
    ),
    sql`, `
  )
  await database
    .update(knowledgeCrawlsTable)
    .set({ stats: sql`stats || jsonb_build_object(${merged})` })
    .where(eq(knowledgeCrawlsTable.id, crawlId))
}

// ---------------------------------------------------------------------------
// 1. Discovery
// ---------------------------------------------------------------------------

async function claimDueSources(
  now: Date,
  limit: number,
  accountIds?: string[]
): Promise<KnowledgeSource[]> {
  if (limit <= 0 || accountIds?.length === 0) return []
  const stale = new Date(now.getTime() - CLAIM_STALE_MS)
  const unclaimed = or(
    isNull(knowledgeSourcesTable.lockedAt),
    lte(knowledgeSourcesTable.lockedAt, stale)
  )!
  const due = await db
    .select({ id: knowledgeSourcesTable.id })
    .from(knowledgeSourcesTable)
    .where(
      and(
        eq(knowledgeSourcesTable.status, 'active'),
        inArray(knowledgeSourcesTable.kind, ['website', 'page']),
        lte(knowledgeSourcesTable.nextRefreshAt, now),
        unclaimed,
        accountIds
          ? inArray(knowledgeSourcesTable.accountId, accountIds)
          : undefined
      )
    )
    .orderBy(knowledgeSourcesTable.nextRefreshAt)
    .limit(limit)
  if (due.length === 0) return []
  return db
    .update(knowledgeSourcesTable)
    .set({ lockedAt: now })
    .where(
      and(
        inArray(
          knowledgeSourcesTable.id,
          due.map(d => d.id)
        ),
        unclaimed
      )
    )
    .returning()
}

/** Gives up a crawl that could not start: the source tries again later, and stops after five failures in a row. */
async function failDiscovery(
  source: KnowledgeSource,
  crawlId: string,
  error: string,
  now: Date
) {
  const failures = source.consecutiveFailures + 1
  const giveUp = failures >= KNOWLEDGE_LIMITS.sourceFailuresBeforeError
  const { request: _request, ...crawlState } = source.crawlState
  await db.transaction(async tx => {
    await tx
      .update(knowledgeCrawlsTable)
      .set({ status: 'failed', error, finishedAt: now })
      .where(eq(knowledgeCrawlsTable.id, crawlId))
    await tx
      .update(knowledgeSourcesTable)
      .set({
        lockedAt: null,
        lastRefreshAt: now,
        consecutiveFailures: failures,
        lastError: error,
        status: giveUp ? 'error' : source.status,
        nextRefreshAt: giveUp
          ? null
          : new Date(now.getTime() + sourceRetryDelayMs(failures)),
        crawlState,
        updatedAt: now
      })
      .where(eq(knowledgeSourcesTable.id, source.id))
  })
}

async function identityPageCount(
  accountId: string,
  exceptSourceId: string
): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(knowledgeDocumentsTable)
    .where(
      and(
        eq(knowledgeDocumentsTable.accountId, accountId),
        sql`${knowledgeDocumentsTable.sourceId} <> ${exceptSourceId}::uuid`,
        notInArray(knowledgeDocumentsTable.status, ['gone', 'excluded'])
      )
    )
  return row?.n ?? 0
}

async function discoverSource(
  source: KnowledgeSource,
  opts: Required<Pick<PassOptions, 'fetcher'>> & PassOptions,
  now: Date,
  deadline: number
) {
  const request = source.crawlState.request
  const trigger: CrawlTrigger =
    request?.trigger ?? (source.lastSuccessAt ? 'schedule' : 'initial')
  const force = trigger !== 'schedule'
  const settings = normalizeSourceSettings(
    source.kind,
    source.settings,
    source.isOwn
  )
  const [crawl] = await db
    .insert(knowledgeCrawlsTable)
    .values({
      accountId: source.accountId,
      sourceId: source.id,
      trigger,
      requestedBy: request?.by ?? null,
      status: 'fetching',
      stats: { ...EMPTY_CRAWL_STATS },
      startedAt: now
    })
    .returning()
  const startedAt = crawl!.startedAt
  const { request: _request, ...crawlState } = source.crawlState

  if (source.kind === 'page') {
    // One page: read it again in this crawl.
    if (!source.url)
      return failDiscovery(source, crawl!.id, 'The page has no address', now)
    await db.transaction(async tx => {
      const updated = await tx
        .update(knowledgeDocumentsTable)
        .set({
          refreshDueAt: startedAt,
          ...(force ? { etag: null, lastModified: null } : {}),
          lastSeenAt: now
        })
        .where(
          and(
            eq(knowledgeDocumentsTable.sourceId, source.id),
            inArray(knowledgeDocumentsTable.status, [
              ...READABLE_DOCUMENT_STATUSES
            ])
          )
        )
        .returning({ id: knowledgeDocumentsTable.id })
      if (updated.length === 0) {
        await tx
          .insert(knowledgeDocumentsTable)
          .values({
            accountId: source.accountId,
            sourceId: source.id,
            title: source.label,
            sourceType: 'url',
            sourceUrl: source.url,
            canonicalUrl: source.url,
            status: 'pending',
            content: '',
            refreshDueAt: startedAt,
            lastSeenAt: now
          })
          .onConflictDoNothing()
      }
      await tx
        .update(knowledgeCrawlsTable)
        .set({ stats: { ...EMPTY_CRAWL_STATS, discovered: 1 } })
        .where(eq(knowledgeCrawlsTable.id, crawl!.id))
      await tx
        .update(knowledgeSourcesTable)
        .set({
          lockedAt: null,
          nextRefreshAt: null,
          lastRefreshAt: now,
          crawlState,
          updatedAt: now
        })
        .where(eq(knowledgeSourcesTable.id, source.id))
    })
    return
  }

  if (!source.url)
    return failDiscovery(source, crawl!.id, 'The website has no address', now)
  const room = Math.max(
    0,
    KNOWLEDGE_LIMITS.identityMaxPages -
      (await identityPageCount(source.accountId, source.id))
  )
  const maxPages = Math.min(
    room,
    trigger === 'initial'
      ? Math.min(settings.maxPages, KNOWLEDGE_LIMITS.initialCrawlPages)
      : settings.maxPages
  )
  const found = await discoverSite(
    { url: source.url, settings },
    {
      fetcher: opts.fetcher,
      maxPages,
      knownSitemaps: source.crawlState.sitemaps,
      learnBoilerplate: force || source.crawlState.boilerplate === undefined,
      deadline: Math.min(deadline, Date.now() + 30_000),
      now
    }
  )
  if (found.error) return failDiscovery(source, crawl!.id, found.error, now)

  const existing = await db
    .select({
      id: knowledgeDocumentsTable.id,
      canonicalUrl: knowledgeDocumentsTable.canonicalUrl,
      status: knowledgeDocumentsTable.status,
      lastError: knowledgeDocumentsTable.lastError,
      fetchedAt: knowledgeDocumentsTable.fetchedAt,
      refreshDueAt: knowledgeDocumentsTable.refreshDueAt,
      unchangedStreak: knowledgeDocumentsTable.unchangedStreak,
      lastSeenAt: knowledgeDocumentsTable.lastSeenAt
    })
    .from(knowledgeDocumentsTable)
    .where(eq(knowledgeDocumentsTable.sourceId, source.id))
  const byUrl = new Map(existing.map(d => [d.canonicalUrl ?? '', d]))
  const seen = new Set<string>()
  let notChecked = 0

  await db.transaction(async tx => {
    const fresh: Array<typeof knowledgeDocumentsTable.$inferInsert> = []
    for (const page of found.pages) {
      seen.add(page.url)
      const known = byUrl.get(page.url)
      if (!known) {
        fresh.push({
          accountId: source.accountId,
          sourceId: source.id,
          title: titleFromUrl(page.url),
          sourceType: 'site',
          sourceUrl: page.url,
          canonicalUrl: page.url,
          status: 'pending',
          content: '',
          priority: page.priority,
          depth: page.depth,
          sitemapLastmod: page.lastmod,
          lastSeenAt: now,
          refreshDueAt: startedAt
        })
        continue
      }
      const userExcluded =
        known.status === 'excluded' && known.lastError === 'Excluded by you'
      let due: Partial<typeof knowledgeDocumentsTable.$inferInsert> = {}
      if (known.status === 'excluded') {
        // Excluded by noindex, robots.txt or as a duplicate: checked again on a manual refresh.
        if (force && !userExcluded)
          due = {
            status: 'pending',
            refreshDueAt: startedAt,
            etag: null,
            lastModified: null
          }
      } else if (known.status === 'gone') {
        due = { status: 'pending', refreshDueAt: startedAt, attempts: 0 }
      } else if (force) {
        due = { refreshDueAt: startedAt, etag: null, lastModified: null }
      } else if (
        found.lastmodTrusted &&
        page.lastmod &&
        known.fetchedAt &&
        known.status === 'active'
      ) {
        if (page.lastmod > known.fetchedAt) due = { refreshDueAt: startedAt }
        else {
          // The sitemap says it has not changed since it was read: no request.
          due = {
            refreshDueAt: nextPageRefresh(
              now,
              settings.refreshDays,
              known.unchangedStreak
            )
          }
          notChecked++
        }
      } else if (
        !known.refreshDueAt ||
        known.refreshDueAt.getTime() <= startedAt.getTime() + DUE_SOON_MS
      ) {
        due = { refreshDueAt: startedAt }
      }
      await tx
        .update(knowledgeDocumentsTable)
        .set({
          priority: page.priority,
          depth: page.depth,
          sitemapLastmod: page.lastmod,
          lastSeenAt: now,
          ...due
        })
        .where(eq(knowledgeDocumentsTable.id, known.id))
    }
    if (fresh.length > 0)
      await tx
        .insert(knowledgeDocumentsTable)
        .values(fresh)
        .onConflictDoNothing()
    // Pages no crawl has found twice in a row drop to the lowest priority:
    // still true while they answer, and the first to go over the cap.
    const lastCrawl = source.lastRefreshAt
    const unseen = existing.filter(
      d =>
        !seen.has(d.canonicalUrl ?? '') &&
        (!d.lastSeenAt || (lastCrawl && d.lastSeenAt < lastCrawl))
    )
    if (unseen.length > 0) {
      await tx
        .update(knowledgeDocumentsTable)
        .set({ priority: 0 })
        .where(
          inArray(
            knowledgeDocumentsTable.id,
            unseen.map(d => d.id)
          )
        )
    }
    const originChanged =
      originOf(source.url!) !== found.origin && existing.length === 0
    await tx
      .update(knowledgeCrawlsTable)
      .set({
        stats: {
          ...EMPTY_CRAWL_STATS,
          discovered: found.pages.length,
          unchanged: notChecked
        }
      })
      .where(eq(knowledgeCrawlsTable.id, crawl!.id))
    await tx
      .update(knowledgeSourcesTable)
      .set({
        lockedAt: null,
        nextRefreshAt: null,
        lastRefreshAt: now,
        crawlState: {
          ...crawlState,
          lastmodTrusted: found.lastmodTrusted,
          sitemaps: found.sitemaps.slice(0, 20),
          ...(found.boilerplate ? { boilerplate: found.boilerplate } : {})
        },
        // A first crawl follows the homepage's move to another address.
        ...(originChanged
          ? {
              url: found.origin,
              host: new URL(found.origin).hostname.replace(/^www\./, '')
            }
          : {}),
        updatedAt: now
      })
      .where(eq(knowledgeSourcesTable.id, source.id))
  })
}

// ---------------------------------------------------------------------------
// 2. Pages
// ---------------------------------------------------------------------------

async function claimDuePages(
  now: Date,
  limit: number,
  accountIds?: string[]
): Promise<KnowledgeDocument[]> {
  if (limit <= 0 || accountIds?.length === 0) return []
  const onlyAccounts = accountIds
    ? sql`and d.account_id in (${sql.join(
        accountIds.map(id => sql`${id}::uuid`),
        sql`, `
      )})`
    : sql``
  const stale = new Date(now.getTime() - CLAIM_STALE_MS)
  const picked = await db.execute<{ id: string }>(sql`
    with due as (
      select d.id, d.refresh_due_at, d.priority,
        row_number() over (partition by d.account_id order by d.priority desc, d.refresh_due_at) as nth
      from knowledge_documents d
      join knowledge_sources s on s.id = d.source_id
      where d.status in ('pending', 'active', 'failed')
        and d.refresh_due_at <= ${now.toISOString()}::timestamptz
        and d.canonical_url is not null
        and (d.locked_at is null or d.locked_at <= ${stale.toISOString()}::timestamptz)
        and s.status = 'active' and s.kind in ('website', 'page')
        ${onlyAccounts}
      order by d.refresh_due_at
      limit 500
    )
    select id from due where nth <= ${PAGES_PER_IDENTITY}
    order by refresh_due_at, priority desc
    limit ${limit}
  `)
  const ids = [...picked].map(r => r.id)
  if (ids.length === 0) return []
  return db
    .update(knowledgeDocumentsTable)
    .set({ lockedAt: now })
    .where(
      and(
        inArray(knowledgeDocumentsTable.id, ids),
        or(
          isNull(knowledgeDocumentsTable.lockedAt),
          lte(knowledgeDocumentsTable.lockedAt, stale)
        )
      )
    )
    .returning()
}

interface PageContext {
  page: KnowledgeDocument
  source: KnowledgeSource
  settings: KnowledgeSourceSettings
  crawl: KnowledgeCrawl | null
}

/** Writes a page's new state and releases its claim. */
async function savePage(
  id: string,
  values: Partial<typeof knowledgeDocumentsTable.$inferInsert>,
  database: typeof db | Tx = db
) {
  await database
    .update(knowledgeDocumentsTable)
    .set({ ...values, lockedAt: null, updatedAt: new Date() })
    .where(eq(knowledgeDocumentsTable.id, id))
}

/** A page out of search: its chunks go in the same transaction. */
async function retirePage(
  id: string,
  values: Partial<typeof knowledgeDocumentsTable.$inferInsert>
) {
  await db.transaction(async tx => {
    await tx
      .delete(documentChunksTable)
      .where(eq(documentChunksTable.documentId, id))
    await savePage(id, values, tx)
  })
}

/** Makes sure a page of the source exists, as one to read in the current crawl. */
async function ensurePage(
  ctx: PageContext,
  url: string,
  now: Date,
  depth: number
) {
  if (!isWantedPage(url, originOf(ctx.source.url!), ctx.settings)) return
  const [{ n } = { n: 0 }] = await db
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(knowledgeDocumentsTable)
    .where(
      and(
        eq(knowledgeDocumentsTable.sourceId, ctx.source.id),
        notInArray(knowledgeDocumentsTable.status, ['gone', 'excluded'])
      )
    )
  if (n >= ctx.settings.maxPages) return
  await db
    .insert(knowledgeDocumentsTable)
    .values({
      accountId: ctx.source.accountId,
      sourceId: ctx.source.id,
      title: titleFromUrl(url),
      sourceType: 'site',
      sourceUrl: url,
      canonicalUrl: url,
      status: 'pending',
      content: '',
      priority: pagePriority(url),
      depth,
      lastSeenAt: now,
      refreshDueAt: ctx.crawl?.startedAt ?? now
    })
    .onConflictDoNothing()
}

async function failPage(ctx: PageContext, error: string, now: Date) {
  const attempts = ctx.page.attempts + 1
  if (attempts >= KNOWLEDGE_LIMITS.pageFailuresBeforeFailed) {
    await retirePage(ctx.page.id, {
      status: 'failed',
      attempts,
      lastError: error,
      refreshDueAt: nextPageRefresh(now, ctx.settings.refreshDays, 0)
    })
    await bumpStats(ctx.crawl?.id ?? null, { failed: 1 })
    return
  }
  // Keeps its last good text, still searchable, and is tried again soon.
  await savePage(ctx.page.id, {
    attempts,
    lastError: error,
    refreshDueAt: new Date(now.getTime() + pageRetryDelayMs(attempts))
  })
}

async function processPage(
  ctx: PageContext,
  opts: Required<Pick<PassOptions, 'fetcher'>> & PassOptions
) {
  const now = (opts.now ?? (() => new Date()))()
  const { page, source, settings, crawl } = ctx
  const url = page.canonicalUrl!
  const isSite = source.kind === 'website'
  const crawlId = crawl?.id ?? null
  const wasActive = page.status === 'active'

  const origin = originOf(url)
  const robots = isSite ? await robotsFor(origin, opts.fetcher) : null
  if (robots && !robotsAllow(robots, url)) {
    await retirePage(page.id, {
      status: 'excluded',
      lastError: 'robots.txt asks crawlers not to read it',
      refreshDueAt: null
    })
    await bumpStats(crawlId, {
      excluded: 1,
      ...(wasActive ? { removed: 1 } : {})
    })
    return
  }

  const result = await fetchPage(url, {
    fetcher: opts.fetcher,
    etag: page.etag,
    lastModified: page.lastModified,
    readJina: opts.readJina
  })

  if (result.kind === 'not_modified') {
    await savePage(page.id, {
      fetchedAt: now,
      etag: result.etag,
      lastModified: result.lastModified,
      attempts: 0,
      lastError: null,
      unchangedStreak: page.unchangedStreak + 1,
      refreshDueAt: nextPageRefresh(
        now,
        settings.refreshDays,
        page.unchangedStreak + 1
      )
    })
    await bumpStats(crawlId, { fetched: 1, notModified: 1 })
    return
  }
  if (result.kind === 'gone') {
    await retirePage(page.id, {
      status: 'gone',
      goneAt: now,
      fetchedAt: now,
      lastError: `Removed from the site (${result.status})`,
      refreshDueAt: null
    })
    await bumpStats(crawlId, {
      fetched: 1,
      ...(wasActive ? { removed: 1 } : {})
    })
    if (wasActive) await flagStaleCitations(source.accountId, url, null)
    return
  }
  if (result.kind === 'excluded') {
    await retirePage(page.id, {
      status: 'excluded',
      lastError: result.reason,
      refreshDueAt: null,
      fetchedAt: now
    })
    await bumpStats(crawlId, {
      fetched: 1,
      excluded: 1,
      ...(wasActive ? { removed: 1 } : {})
    })
    return
  }
  if (result.kind === 'error') {
    await failPage(ctx, result.message, now)
    return
  }

  // Read. A website page that now lives at another address is gone from
  // this one; the new address becomes a page to read.
  if (isSite) {
    const finalKey = normalizePageUrl(result.finalUrl, originOf(source.url!))
    if (finalKey !== url) {
      if (finalKey) await ensurePage(ctx, finalKey, now, page.depth)
      await retirePage(page.id, {
        status: 'gone',
        goneAt: now,
        fetchedAt: now,
        redirectedTo: finalKey ?? result.finalUrl,
        lastError: 'Moved to another address',
        refreshDueAt: null
      })
      await bumpStats(crawlId, {
        fetched: 1,
        ...(wasActive ? { removed: 1 } : {})
      })
      return
    }
    // A duplicate address of another page (rel=canonical) folds into it.
    const canonical =
      result.content.canonicalUrl &&
      normalizePageUrl(result.content.canonicalUrl, originOf(source.url!))
    if (canonical && canonical !== url) {
      const [target] = await db
        .select({ status: knowledgeDocumentsTable.status })
        .from(knowledgeDocumentsTable)
        .where(
          and(
            eq(knowledgeDocumentsTable.sourceId, source.id),
            eq(knowledgeDocumentsTable.canonicalUrl, canonical)
          )
        )
        .limit(1)
      if (!target) await ensurePage(ctx, canonical, now, page.depth)
      const [after] = target
        ? [target]
        : await db
            .select({ status: knowledgeDocumentsTable.status })
            .from(knowledgeDocumentsTable)
            .where(
              and(
                eq(knowledgeDocumentsTable.sourceId, source.id),
                eq(knowledgeDocumentsTable.canonicalUrl, canonical)
              )
            )
            .limit(1)
      if (after && (after.status === 'active' || after.status === 'pending')) {
        await retirePage(page.id, {
          status: 'excluded',
          redirectedTo: canonical,
          lastError: `A copy of ${canonical}`,
          refreshDueAt: null,
          fetchedAt: now
        })
        await bumpStats(crawlId, {
          fetched: 1,
          excluded: 1,
          ...(wasActive ? { removed: 1 } : {})
        })
        return
      }
    }
    // Sites without a sitemap: follow the links of pages near the homepage.
    if (!source.crawlState.sitemaps?.length && page.depth < MAX_LINK_DEPTH) {
      const links = [
        ...new Set(
          result.content.links
            .map(l => normalizePageUrl(l, originOf(source.url!)))
            .filter((l): l is string => l !== null)
        )
      ]
      for (const link of links.slice(0, 50))
        await ensurePage(ctx, link, now, page.depth + 1)
    }
  }

  const title = (result.content.title || page.title).slice(0, 300)
  const text = removeBoilerplate(
    result.content.markdown,
    source.crawlState.boilerplate ?? []
  )
  if (words(text) < 20) {
    await failPage(ctx, 'No readable text on the page', now)
    return
  }
  const contentHash = sha256(`${title}\n${text}`)
  const validators = { etag: result.etag, lastModified: result.lastModified }

  if (wasActive && contentHash === page.contentHash) {
    await savePage(page.id, {
      ...validators,
      fetchedAt: now,
      attempts: 0,
      lastError: null,
      unchangedStreak: page.unchangedStreak + 1,
      refreshDueAt: nextPageRefresh(
        now,
        settings.refreshDays,
        page.unchangedStreak + 1
      )
    })
    await bumpStats(crawlId, { fetched: 1, unchanged: 1 })
    return
  }

  // New or changed: summary and claims (only when the change is real), then
  // chunks, with the document's update in the same transaction.
  const pageType = detectPageType(result.finalUrl, result.content.jsonLdTypes)
  const nextHashes = chunkPage(text, { title }).map(chunk =>
    chunkHash(embeddingInput(title, chunk))
  )
  const previous =
    wasActive && page.summary
      ? {
          summary: page.summary,
          claims: page.keyClaims ?? [],
          chunkHashes: await savedChunkHashes(page.id)
        }
      : null
  const decision = decideExtraction({
    pageType,
    content: text,
    previous,
    nextChunkHashes: nextHashes
  })
  const spend = {
    source: 'knowledge' as const,
    accountId: source.accountId,
    ...(crawl?.requestedBy ? { userId: crawl.requestedBy } : {})
  }
  const extraction =
    decision.action === 'keep'
      ? {
          summary: previous!.summary,
          topics: page.topics ?? [],
          claims: decision.claims
        }
      : decision.action === 'heuristic'
        ? extractHeuristically(title, text)
        : await withAiSpend(spend, () =>
            opts.extract
              ? opts.extract(title, text)
              : extractKnowledgeClaims(title, text, {
                  timeoutMs: EXTRACTION_TIMEOUT_MS
                })
          )

  const publishedAt = result.content.publishedAt
    ? new Date(result.content.publishedAt)
    : null
  const modifiedAt = result.content.modifiedAt
    ? new Date(result.content.modifiedAt)
    : null
  const indexed = await withAiSpend(spend, () =>
    indexDocument(
      {
        id: page.id,
        accountId: source.accountId,
        sourceId: source.id,
        title,
        content: text,
        summary: extraction.summary,
        pageType,
        docDate: modifiedAt ?? publishedAt
      },
      {
        alsoWrite: tx =>
          savePage(
            page.id,
            {
              ...validators,
              title,
              content: text,
              contentHash,
              summary: extraction.summary,
              topics: extraction.topics,
              keyClaims: extraction.claims,
              wordCount: words(text),
              pageType,
              language: result.content.language,
              structured: result.content.structured,
              author: result.content.author,
              publishedAt,
              modifiedAt,
              sourceUrl: url,
              status: 'active',
              fetchedAt: now,
              changedAt: now,
              goneAt: null,
              redirectedTo: null,
              attempts: 0,
              lastError: null,
              unchangedStreak: 0,
              refreshDueAt: nextPageRefresh(now, settings.refreshDays, 0)
            },
            tx
          ),
        embedder: opts.embedder
      }
    )
  )
  await bumpStats(crawlId, {
    fetched: 1,
    ...(wasActive ? { changed: 1 } : { added: 1 }),
    chunksEmbedded: indexed.embedded,
    chunksReused: indexed.reused,
    ...(decision.action === 'extract' ? { extractions: 1 } : {})
  })
  if (wasActive) await flagStaleCitations(source.accountId, url, text)
}

/**
 * Reads claimed pages: hosts side by side (three at once), one request at a
 * time per host with a gap between them.
 */
async function processPages(
  pages: KnowledgeDocument[],
  opts: Required<Pick<PassOptions, 'fetcher'>> & PassOptions,
  deadline: number
) {
  const sourceIds = [...new Set(pages.map(p => p.sourceId))]
  const sources = await db
    .select()
    .from(knowledgeSourcesTable)
    .where(inArray(knowledgeSourcesTable.id, sourceIds))
  const crawls = await db
    .select()
    .from(knowledgeCrawlsTable)
    .where(
      and(
        inArray(knowledgeCrawlsTable.sourceId, sourceIds),
        eq(knowledgeCrawlsTable.status, 'fetching')
      )
    )
  const byHost = new Map<string, PageContext[]>()
  for (const page of pages) {
    const source = sources.find(s => s.id === page.sourceId)
    if (!source) continue
    let host = source.host ?? ''
    try {
      host = new URL(page.canonicalUrl!).hostname
    } catch {
      // keeps the source's host
    }
    const ctx: PageContext = {
      page,
      source,
      settings: normalizeSourceSettings(
        source.kind,
        source.settings,
        source.isOwn
      ),
      crawl: crawls.find(c => c.sourceId === source.id) ?? null
    }
    byHost.set(host, [...(byHost.get(host) ?? []), ctx])
  }
  const queues = [...byHost.entries()]
  const gap = opts.requestGapMs ?? MIN_REQUEST_GAP_MS
  const worker = async () => {
    for (;;) {
      const next = queues.shift()
      if (!next) return
      const [host, contexts] = next
      let delay = gap
      if (gap > 0) {
        const robots = await robotsFor(
          originOf(contexts[0]!.page.canonicalUrl!),
          opts.fetcher
        ).catch(() => null)
        if (robots?.crawlDelay) delay = Math.max(gap, robots.crawlDelay * 1000)
      }
      for (const [i, ctx] of contexts.entries()) {
        if (Date.now() > deadline) {
          // Out of time: the rest are released for the next pass.
          await db
            .update(knowledgeDocumentsTable)
            .set({ lockedAt: null })
            .where(
              inArray(
                knowledgeDocumentsTable.id,
                contexts.slice(i).map(c => c.page.id)
              )
            )
          break
        }
        if (i > 0 && delay > 0)
          await new Promise(resolve => setTimeout(resolve, delay))
        try {
          await processPage(ctx, opts)
        } catch (err) {
          console.error(
            `Knowledge pass: could not process ${ctx.page.canonicalUrl} (${host}):`,
            err
          )
          await failPage(ctx, message(err), new Date()).catch(() => {})
        }
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(HOST_CONCURRENCY, queues.length) }, worker)
  )
}

// ---------------------------------------------------------------------------
// 3. Finishing crawls
// ---------------------------------------------------------------------------

async function finishCrawls(now: Date, accountIds?: string[]): Promise<number> {
  if (accountIds?.length === 0) return 0
  const open = await db
    .select()
    .from(knowledgeCrawlsTable)
    .where(
      and(
        eq(knowledgeCrawlsTable.status, 'fetching'),
        accountIds
          ? inArray(knowledgeCrawlsTable.accountId, accountIds)
          : undefined
      )
    )
  let finished = 0
  for (const crawl of open) {
    const [{ due } = { due: 0 }] = await db
      .select({ due: sql<number>`count(*)`.mapWith(Number) })
      .from(knowledgeDocumentsTable)
      .where(
        and(
          eq(knowledgeDocumentsTable.sourceId, crawl.sourceId),
          inArray(knowledgeDocumentsTable.status, [
            ...READABLE_DOCUMENT_STATUSES
          ]),
          lte(knowledgeDocumentsTable.refreshDueAt, crawl.startedAt)
        )
      )
    const timedOut =
      now.getTime() - crawl.startedAt.getTime() > CRAWL_MAX_OPEN_MS
    if (due > 0 && !timedOut) continue
    const [source] = await db
      .select()
      .from(knowledgeSourcesTable)
      .where(eq(knowledgeSourcesTable.id, crawl.sourceId))
    if (!source) continue
    const settings = normalizeSourceSettings(
      source.kind,
      source.settings,
      source.isOwn
    )
    await db.transaction(async tx => {
      if (source.kind === 'website' && source.url) {
        // Pages outside the source's paths (after a settings change), then
        // the lowest-priority pages over its cap, are deleted: they were
        // never removed from the site, so no tombstone is kept.
        const pages = await tx
          .select({
            id: knowledgeDocumentsTable.id,
            url: knowledgeDocumentsTable.canonicalUrl,
            status: knowledgeDocumentsTable.status,
            priority: knowledgeDocumentsTable.priority,
            lastSeenAt: knowledgeDocumentsTable.lastSeenAt
          })
          .from(knowledgeDocumentsTable)
          .where(eq(knowledgeDocumentsTable.sourceId, source.id))
        const origin = originOf(source.url)
        const outside = pages.filter(
          p =>
            p.url &&
            p.status !== 'gone' &&
            !isWantedPage(p.url, origin, settings)
        )
        const live = pages
          .filter(
            p =>
              !outside.includes(p) &&
              p.status !== 'gone' &&
              p.status !== 'excluded'
          )
          .sort(
            (a, b) =>
              b.priority - a.priority ||
              (b.lastSeenAt?.getTime() ?? 0) - (a.lastSeenAt?.getTime() ?? 0)
          )
        const over = live.slice(settings.maxPages)
        const drop = [...outside, ...over].map(p => p.id)
        if (drop.length > 0)
          await tx
            .delete(knowledgeDocumentsTable)
            .where(inArray(knowledgeDocumentsTable.id, drop))
      }
      const [counts] = await tx
        .select({
          pages:
            sql<number>`(select count(*) from knowledge_documents d where d.source_id = ${source.id}::uuid and d.status = 'active')`.mapWith(
              Number
            ),
          chunks:
            sql<number>`(select count(*) from document_chunks c where c.source_id = ${source.id}::uuid)`.mapWith(
              Number
            )
        })
        .from(sql`(select 1) as one`)
      const [cost] = await tx
        .select({
          usd: sql<number>`coalesce(sum(${aiUsageTable.costUsd}), 0)`.mapWith(
            Number
          )
        })
        .from(aiUsageTable)
        .where(
          and(
            eq(aiUsageTable.accountId, source.accountId),
            eq(aiUsageTable.source, 'knowledge'),
            gte(aiUsageTable.createdAt, crawl.startedAt)
          )
        )
      const [stats] = await tx
        .select({ stats: knowledgeCrawlsTable.stats })
        .from(knowledgeCrawlsTable)
        .where(eq(knowledgeCrawlsTable.id, crawl.id))
      const s = stats?.stats ?? crawl.stats
      // Every page failed: the site is down or refusing us.
      const allFailed = s.fetched === 0 && s.failed > 0
      const failures = allFailed ? source.consecutiveFailures + 1 : 0
      const giveUp = failures >= KNOWLEDGE_LIMITS.sourceFailuresBeforeError
      await tx
        .update(knowledgeCrawlsTable)
        .set({
          status: allFailed ? 'failed' : 'done',
          finishedAt: now,
          costUsd: (cost?.usd ?? 0).toFixed(8),
          error: allFailed
            ? 'No page could be read'
            : timedOut && due > 0
              ? `Stopped after 6 hours with ${due} page${due === 1 ? '' : 's'} still to read; the next refresh continues`
              : null
        })
        .where(eq(knowledgeCrawlsTable.id, crawl.id))
      await tx
        .update(knowledgeSourcesTable)
        .set({
          pageCount: counts?.pages ?? 0,
          chunkCount: counts?.chunks ?? 0,
          consecutiveFailures: failures,
          lastError: allFailed
            ? 'No page could be read on the last refresh'
            : null,
          ...(allFailed ? {} : { lastSuccessAt: now }),
          status: giveUp ? 'error' : source.status,
          nextRefreshAt: giveUp
            ? null
            : allFailed
              ? new Date(now.getTime() + sourceRetryDelayMs(failures))
              : (source.nextRefreshAt ??
                nextSourceRefresh(now, settings.refreshDays, source.id)),
          updatedAt: now
        })
        .where(eq(knowledgeSourcesTable.id, source.id))
    })
    finished++
  }
  return finished
}

// ---------------------------------------------------------------------------
// 4. Embedding what waited
// ---------------------------------------------------------------------------

async function embedWaiting(
  deadline: number,
  embedder: KnowledgeEmbedder | null | undefined,
  accountIds?: string[]
): Promise<number> {
  let embedded = 0
  for (const accountId of await accountsWithUnembeddedChunks(
    3,
    embedder,
    accountIds
  )) {
    if (Date.now() > deadline) break
    try {
      embedded += await withAiSpend({ source: 'knowledge', accountId }, () =>
        embedMissingChunks(accountId, 64, embedder)
      )
    } catch (err) {
      if (!(err instanceof AiSpendLimitError))
        console.warn(
          `Knowledge pass: could not embed chunks of ${accountId}:`,
          err
        )
    }
  }
  return embedded
}

export async function runKnowledgePass(
  options: PassOptions = {}
): Promise<PassResult> {
  const opts = { ...options, fetcher: options.fetcher ?? webFetcher }
  const clock = options.now ?? (() => new Date())
  const deadline = Date.now() + (options.deadlineMs ?? 45_000)
  const maxPages = options.maxPages ?? 20
  const result: PassResult = {
    discovered: 0,
    pages: 0,
    finished: 0,
    embedded: 0
  }

  for (const source of await claimDueSources(
    clock(),
    options.maxDiscoveries ?? 2,
    options.accountIds
  )) {
    if (Date.now() > deadline) {
      await db
        .update(knowledgeSourcesTable)
        .set({ lockedAt: null })
        .where(eq(knowledgeSourcesTable.id, source.id))
      continue
    }
    try {
      await discoverSource(source, opts, clock(), deadline)
      result.discovered++
    } catch (err) {
      console.error(`Knowledge pass: discovery of ${source.url} failed:`, err)
      await db
        .update(knowledgeSourcesTable)
        .set({ lockedAt: null, lastError: message(err) })
        .where(eq(knowledgeSourcesTable.id, source.id))
        .catch(() => {})
    }
  }

  while (result.pages < maxPages && Date.now() < deadline) {
    const batch = await claimDuePages(
      clock(),
      Math.min(6, maxPages - result.pages),
      options.accountIds
    )
    if (batch.length === 0) break
    await processPages(batch, opts, deadline)
    result.pages += batch.length
  }

  result.finished = await finishCrawls(clock(), options.accountIds)
  if (Date.now() < deadline)
    result.embedded = await embedWaiting(
      deadline,
      options.embedder,
      options.accountIds
    )
  return result
}

/** Exposed for tests: the SQL condition of pages a crawl still has to read. */
export function dueInCrawl(
  crawl: Pick<KnowledgeCrawl, 'sourceId' | 'startedAt'>
): SQL {
  return and(
    eq(knowledgeDocumentsTable.sourceId, crawl.sourceId),
    inArray(knowledgeDocumentsTable.status, [...READABLE_DOCUMENT_STATUSES]),
    lte(knowledgeDocumentsTable.refreshDueAt, crawl.startedAt)
  )!
}
