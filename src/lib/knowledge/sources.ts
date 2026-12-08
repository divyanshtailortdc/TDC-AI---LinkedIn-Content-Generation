import 'server-only'

import { db } from '@/db'
import {
  documentChunksTable,
  knowledgeCrawlsTable,
  knowledgeDocumentsTable,
  knowledgeSourcesTable,
  type KnowledgeCrawl,
  type KnowledgeSource
} from '@/db/schema'
import { NotFoundError } from '@/lib/account-guard'
import {
  parsePublicHttpUrl,
  resolvePublicHttpUrl,
  UnsafeUrlError
} from '@/lib/safe-url'
import { SetupInputError } from '@/lib/setup-payloads'
import {
  and,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  ne,
  sql
} from 'drizzle-orm'
import { bareHost } from './crawl/urls'
import type { KnowledgeScope } from './scope'
import {
  KNOWLEDGE_LIMITS,
  normalizeSourceSettings,
  type CrawlTrigger,
  type KnowledgeCrawlState,
  type KnowledgeDocumentStatus,
  type KnowledgeSourceKind,
  type KnowledgeSourceSettings,
  type PageType
} from './types'

/**
 * Knowledge sources: adding, changing and removing them, and asking for a
 * refresh (docs/KNOWLEDGE_BASE_RAG.md §5.6, §13). Every function takes a
 * KnowledgeScope and finds rows only within it, so another identity's id is
 * "not found". The knowledge pass (./refresh/pass.ts) does the reading.
 */

const MAX_WEBSITES_PER_IDENTITY = 10

type Db = typeof db
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

export interface SourceSummary {
  id: string
  kind: KnowledgeSourceKind
  url: string | null
  host: string | null
  label: string
  isOwn: boolean
  status: KnowledgeSource['status']
  settings: KnowledgeSourceSettings
  pageCount: number
  chunkCount: number
  lastRefreshAt: string | null
  lastSuccessAt: string | null
  nextRefreshAt: string | null
  lastError: string | null
  refreshRequested: boolean
  pages: Record<KnowledgeDocumentStatus, number>
  latestCrawl: CrawlSummary | null
}

export interface CrawlSummary {
  id: string
  trigger: CrawlTrigger
  status: KnowledgeCrawl['status']
  stats: KnowledgeCrawl['stats']
  costUsd: number
  error: string | null
  startedAt: string
  finishedAt: string | null
}

const iso = (d: Date | null | undefined) => d?.toISOString() ?? null

export function crawlSummary(row: KnowledgeCrawl): CrawlSummary {
  return {
    id: row.id,
    trigger: row.trigger,
    status: row.status,
    stats: row.stats,
    costUsd: Number(row.costUsd),
    error: row.error,
    startedAt: row.startedAt.toISOString(),
    finishedAt: iso(row.finishedAt)
  }
}

async function findSource(
  scope: KnowledgeScope,
  sourceId: string,
  database: Db | Tx = db
) {
  const [row] = await database
    .select()
    .from(knowledgeSourcesTable)
    .where(
      and(
        eq(knowledgeSourcesTable.id, sourceId),
        eq(knowledgeSourcesTable.accountId, scope.accountId)
      )
    )
    .limit(1)
  if (!row) throw new NotFoundError('Knowledge source')
  return row
}

/**
 * A website's root as kept on its source: http(s), public, no query,
 * fragment or trailing slash ("https://acme.com", "https://acme.com/en").
 */
export function websiteRoot(input: string): URL {
  const trimmed = input.trim()
  let url: URL
  try {
    url = parsePublicHttpUrl(
      /^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`
    )
  } catch (err) {
    throw new SetupInputError(
      err instanceof UnsafeUrlError
        ? err.message
        : 'Enter the address of a public website, such as https://example.com'
    )
  }
  url.hash = ''
  url.search = ''
  url.username = ''
  url.password = ''
  url.pathname = url.pathname.replace(/\/+$/, '') || '/'
  return url
}

const rootString = (url: URL) =>
  url.pathname === '/' ? url.origin : `${url.origin}${url.pathname}`

/**
 * Adds a website for the knowledge pass to crawl, and asks for its first
 * crawl at once. A path ("https://acme.com/docs") keeps the crawl to that
 * part of the site.
 */
export async function addWebsiteSource(
  scope: KnowledgeScope,
  input: {
    url: string
    label?: string
    isOwn?: boolean
    settings?: Partial<KnowledgeSourceSettings>
    requestedBy?: string | null
  }
): Promise<KnowledgeSource> {
  const root = websiteRoot(input.url)
  try {
    await resolvePublicHttpUrl(root.toString())
  } catch (err) {
    throw new SetupInputError(
      err instanceof UnsafeUrlError
        ? err.message
        : `Could not find the website ${root.hostname}`
    )
  }
  const [{ websites } = { websites: 0 }] = await db
    .select({ websites: count() })
    .from(knowledgeSourcesTable)
    .where(
      and(
        eq(knowledgeSourcesTable.accountId, scope.accountId),
        eq(knowledgeSourcesTable.kind, 'website')
      )
    )
  if (websites >= MAX_WEBSITES_PER_IDENTITY) {
    throw new SetupInputError(
      `An identity can have up to ${MAX_WEBSITES_PER_IDENTITY} websites. Remove one first.`
    )
  }
  const isOwn = input.isOwn ?? false
  const settings = normalizeSourceSettings(
    'website',
    {
      ...input.settings,
      includePaths:
        input.settings?.includePaths ??
        (root.pathname !== '/' ? [root.pathname] : [])
    },
    isOwn
  )
  const now = new Date()
  const crawlState: KnowledgeCrawlState = {
    request: {
      trigger: 'manual',
      by: input.requestedBy ?? null,
      at: now.toISOString()
    }
  }
  const url = rootString(root)
  const [created] = await db
    .insert(knowledgeSourcesTable)
    .values({
      accountId: scope.accountId,
      kind: 'website',
      url,
      host: bareHost(root.hostname),
      label: input.label?.trim().slice(0, 200) || bareHost(root.hostname),
      isOwn,
      settings,
      nextRefreshAt: now,
      crawlState
    })
    .onConflictDoNothing()
    .returning()
  if (!created)
    throw new SetupInputError(
      `${url} is already in this identity's knowledge base`
    )
  return created
}

/**
 * The identity's own website as a source, made when it has none for that
 * host yet (after AI setup, or when the website changes). Its pages rate as
 * official sources. Returns null when the address is not a usable website.
 */
export async function ensureOwnWebsiteSource(
  accountId: string,
  websiteUrl: string | null | undefined,
  requestedBy: string | null = null
): Promise<KnowledgeSource | null> {
  if (!websiteUrl?.trim()) return null
  let root: URL
  try {
    root = websiteRoot(websiteUrl)
  } catch {
    return null
  }
  const host = bareHost(root.hostname)
  const existing = await db
    .select()
    .from(knowledgeSourcesTable)
    .where(
      and(
        eq(knowledgeSourcesTable.accountId, accountId),
        eq(knowledgeSourcesTable.kind, 'website'),
        eq(knowledgeSourcesTable.host, host)
      )
    )
    .limit(1)
  if (existing[0]) {
    if (!existing[0].isOwn) {
      await db
        .update(knowledgeSourcesTable)
        .set({ isOwn: true, updatedAt: new Date() })
        .where(eq(knowledgeSourcesTable.id, existing[0].id))
    }
    return existing[0]
  }
  try {
    return await addWebsiteSource({ accountId } as KnowledgeScope, {
      url: rootString(root),
      isOwn: true,
      requestedBy
    })
  } catch (err) {
    if (err instanceof SetupInputError) return null
    throw err
  }
}

/** Changes a source's settings: paths, page cap, refresh interval, pause. */
export async function updateSourceSettings(
  scope: KnowledgeScope,
  sourceId: string,
  patch: Partial<KnowledgeSourceSettings> & { paused?: boolean; label?: string }
): Promise<KnowledgeSource> {
  const source = await findSource(scope, sourceId)
  const settings = normalizeSourceSettings(
    source.kind,
    { ...source.settings, ...patch },
    source.isOwn
  )
  const status =
    patch.paused === true
      ? 'paused'
      : patch.paused === false && source.status !== 'active'
        ? 'active'
        : source.status
  const resumed = status === 'active' && source.status !== 'active'
  const [updated] = await db
    .update(knowledgeSourcesTable)
    .set({
      settings,
      status,
      label: patch.label?.trim()
        ? patch.label.trim().slice(0, 200)
        : source.label,
      ...(resumed
        ? { consecutiveFailures: 0, lastError: null, nextRefreshAt: new Date() }
        : {}),
      // A new interval applies from the last refresh.
      ...(settings.refreshDays !== source.settings.refreshDays && !resumed
        ? {
            nextRefreshAt:
              settings.refreshDays > 0
                ? new Date(
                    (source.lastRefreshAt ?? new Date()).getTime() +
                      settings.refreshDays * 86_400_000
                  )
                : null
          }
        : {}),
      updatedAt: new Date()
    })
    .where(
      and(
        eq(knowledgeSourcesTable.id, source.id),
        eq(knowledgeSourcesTable.accountId, scope.accountId)
      )
    )
    .returning()
  // Pages a narrower setting leaves out go at the next crawl (its finish
  // step removes pages outside the paths); they stop being searched now.
  return updated!
}

/**
 * Asks for a source to be read again now: the next pass discovers it and
 * re-reads every page, ignoring sitemap dates and ETags; an unchanged page
 * still costs no AI. Once every 10 minutes per source and 20 times a day per
 * user (the agent's refreshes count too).
 */
export async function requestSourceRefresh(
  scope: KnowledgeScope,
  sourceId: string,
  by: { userId: string | null; trigger?: 'manual' | 'agent' }
): Promise<KnowledgeSource> {
  const source = await findSource(scope, sourceId)
  if (source.kind !== 'website' && source.kind !== 'page') {
    throw new SetupInputError('Only websites and web pages can be refreshed.')
  }
  if (source.status === 'paused')
    throw new SetupInputError('This source is paused. Resume it first.')
  const now = Date.now()
  const pending = source.crawlState.request
  if (
    pending &&
    now - new Date(pending.at).getTime() <
      KNOWLEDGE_LIMITS.sourceRefreshCooldownMs
  ) {
    throw new SetupInputError('A refresh of this source is already on its way.')
  }
  const [open] = await db
    .select({ id: knowledgeCrawlsTable.id })
    .from(knowledgeCrawlsTable)
    .where(
      and(
        eq(knowledgeCrawlsTable.sourceId, source.id),
        eq(knowledgeCrawlsTable.status, 'fetching')
      )
    )
    .limit(1)
  if (open) throw new SetupInputError('This source is being read right now.')
  const [recent] = await db
    .select({ startedAt: knowledgeCrawlsTable.startedAt })
    .from(knowledgeCrawlsTable)
    .where(
      and(
        eq(knowledgeCrawlsTable.sourceId, source.id),
        inArray(knowledgeCrawlsTable.trigger, ['manual', 'agent', 'initial']),
        gte(
          knowledgeCrawlsTable.startedAt,
          new Date(now - KNOWLEDGE_LIMITS.sourceRefreshCooldownMs)
        )
      )
    )
    .limit(1)
  if (recent) {
    const wait = Math.ceil(
      (recent.startedAt.getTime() +
        KNOWLEDGE_LIMITS.sourceRefreshCooldownMs -
        now) /
        60_000
    )
    throw new SetupInputError(
      `This source was refreshed a moment ago. Try again in ${wait} minute${wait === 1 ? '' : 's'}.`
    )
  }
  if (by.userId) {
    const [{ used } = { used: 0 }] = await db
      .select({ used: count() })
      .from(knowledgeCrawlsTable)
      .where(
        and(
          eq(knowledgeCrawlsTable.requestedBy, by.userId),
          gte(knowledgeCrawlsTable.startedAt, new Date(now - 86_400_000))
        )
      )
    if (used >= KNOWLEDGE_LIMITS.userManualRefreshesPerDay) {
      throw new SetupInputError(
        `You have refreshed ${KNOWLEDGE_LIMITS.userManualRefreshesPerDay} sources in the last 24 hours, the daily limit. Scheduled refreshes go on as usual.`
      )
    }
  }
  const [updated] = await db
    .update(knowledgeSourcesTable)
    .set({
      nextRefreshAt: new Date(now),
      status: 'active',
      consecutiveFailures: 0,
      lastError: null,
      crawlState: {
        ...source.crawlState,
        request: {
          trigger: by.trigger ?? 'manual',
          by: by.userId,
          at: new Date(now).toISOString()
        }
      },
      updatedAt: new Date(now)
    })
    .where(
      and(
        eq(knowledgeSourcesTable.id, source.id),
        eq(knowledgeSourcesTable.accountId, scope.accountId)
      )
    )
    .returning()
  return updated!
}

async function findDocument(scope: KnowledgeScope, documentId: string) {
  const [row] = await db
    .select({
      id: knowledgeDocumentsTable.id,
      sourceId: knowledgeDocumentsTable.sourceId,
      status: knowledgeDocumentsTable.status,
      fetchedAt: knowledgeDocumentsTable.fetchedAt,
      canonicalUrl: knowledgeDocumentsTable.canonicalUrl,
      sourceKind: knowledgeSourcesTable.kind
    })
    .from(knowledgeDocumentsTable)
    .innerJoin(
      knowledgeSourcesTable,
      eq(knowledgeSourcesTable.id, knowledgeDocumentsTable.sourceId)
    )
    .where(
      and(
        eq(knowledgeDocumentsTable.id, documentId),
        eq(knowledgeDocumentsTable.accountId, scope.accountId)
      )
    )
    .limit(1)
  if (!row) throw new NotFoundError('Knowledge document')
  return row
}

/** Re-reads one page at the next pass, ignoring its ETag. */
export async function requestDocumentRefresh(
  scope: KnowledgeScope,
  documentId: string
): Promise<void> {
  const doc = await findDocument(scope, documentId)
  if (
    !doc.canonicalUrl ||
    (doc.sourceKind !== 'website' && doc.sourceKind !== 'page')
  ) {
    throw new SetupInputError('Only pages read from the web can be refreshed.')
  }
  if (doc.status === 'excluded')
    throw new SetupInputError('Put the page back first.')
  if (doc.fetchedAt && Date.now() - doc.fetchedAt.getTime() < 2 * 60_000) {
    throw new SetupInputError('This page was read a moment ago.')
  }
  await db
    .update(knowledgeDocumentsTable)
    .set({
      refreshDueAt: new Date(),
      etag: null,
      lastModified: null,
      attempts: 0,
      status:
        doc.status === 'gone' || doc.status === 'failed'
          ? 'pending'
          : doc.status,
      updatedAt: new Date()
    })
    .where(
      and(
        eq(knowledgeDocumentsTable.id, doc.id),
        eq(knowledgeDocumentsTable.accountId, scope.accountId)
      )
    )
}

/** Takes a crawled page out of search; crawls leave it excluded until it is put back. */
export async function excludeDocument(
  scope: KnowledgeScope,
  documentId: string
): Promise<void> {
  const doc = await findDocument(scope, documentId)
  if (doc.sourceKind !== 'website') {
    throw new SetupInputError(
      'Only pages of a website can be excluded; delete the document instead.'
    )
  }
  await db.transaction(async tx => {
    await tx
      .delete(documentChunksTable)
      .where(eq(documentChunksTable.documentId, doc.id))
    await tx
      .update(knowledgeDocumentsTable)
      .set({
        status: 'excluded',
        lastError: 'Excluded by you',
        lockedAt: null,
        refreshDueAt: null,
        updatedAt: new Date()
      })
      .where(
        and(
          eq(knowledgeDocumentsTable.id, doc.id),
          eq(knowledgeDocumentsTable.accountId, scope.accountId)
        )
      )
  })
}

/** Puts an excluded page back: it is read again at the next pass. */
export async function restoreDocument(
  scope: KnowledgeScope,
  documentId: string
): Promise<void> {
  const doc = await findDocument(scope, documentId)
  if (doc.status !== 'excluded') return
  await db
    .update(knowledgeDocumentsTable)
    .set({
      status: 'pending',
      lastError: null,
      attempts: 0,
      etag: null,
      lastModified: null,
      contentHash: null,
      refreshDueAt: new Date(),
      updatedAt: new Date()
    })
    .where(
      and(
        eq(knowledgeDocumentsTable.id, doc.id),
        eq(knowledgeDocumentsTable.accountId, scope.accountId)
      )
    )
}

/** Deletes a source with its pages, chunks and crawl history. */
export async function removeSource(
  scope: KnowledgeScope,
  sourceId: string
): Promise<void> {
  const source = await findSource(scope, sourceId)
  await db
    .delete(knowledgeSourcesTable)
    .where(
      and(
        eq(knowledgeSourcesTable.id, source.id),
        eq(knowledgeSourcesTable.accountId, scope.accountId)
      )
    )
}

/**
 * Deletes a document the user added (a page or pasted text) with its source.
 * A website's page is excluded instead, since its next crawl would find it
 * again.
 */
export async function deleteDocument(
  scope: KnowledgeScope,
  documentId: string
): Promise<'deleted' | 'excluded'> {
  const doc = await findDocument(scope, documentId)
  if (doc.sourceKind === 'website') {
    await excludeDocument(scope, documentId)
    return 'excluded'
  }
  await db.transaction(async tx => {
    await tx
      .delete(knowledgeDocumentsTable)
      .where(
        and(
          eq(knowledgeDocumentsTable.id, doc.id),
          eq(knowledgeDocumentsTable.accountId, scope.accountId)
        )
      )
    // The source owned only this document.
    await tx
      .delete(knowledgeSourcesTable)
      .where(
        and(
          eq(knowledgeSourcesTable.id, doc.sourceId),
          eq(knowledgeSourcesTable.accountId, scope.accountId),
          ne(knowledgeSourcesTable.kind, 'website'),
          sql`not exists (select 1 from knowledge_documents d where d.source_id = ${knowledgeSourcesTable.id})`
        )
      )
  })
  return 'deleted'
}

/** The identity's websites, with page counts by status and their latest crawl. */
export async function listWebsiteSources(
  scope: KnowledgeScope
): Promise<SourceSummary[]> {
  const sources = await db
    .select()
    .from(knowledgeSourcesTable)
    .where(
      and(
        eq(knowledgeSourcesTable.accountId, scope.accountId),
        eq(knowledgeSourcesTable.kind, 'website')
      )
    )
    .orderBy(desc(knowledgeSourcesTable.isOwn), knowledgeSourcesTable.createdAt)
  if (sources.length === 0) return []
  const ids = sources.map(s => s.id)
  const counts = await db
    .select({
      sourceId: knowledgeDocumentsTable.sourceId,
      status: knowledgeDocumentsTable.status,
      n: count()
    })
    .from(knowledgeDocumentsTable)
    .where(
      and(
        eq(knowledgeDocumentsTable.accountId, scope.accountId),
        inArray(knowledgeDocumentsTable.sourceId, ids)
      )
    )
    .groupBy(knowledgeDocumentsTable.sourceId, knowledgeDocumentsTable.status)
  const crawls = await db
    .selectDistinctOn([knowledgeCrawlsTable.sourceId])
    .from(knowledgeCrawlsTable)
    .where(
      and(
        eq(knowledgeCrawlsTable.accountId, scope.accountId),
        inArray(knowledgeCrawlsTable.sourceId, ids)
      )
    )
    .orderBy(
      knowledgeCrawlsTable.sourceId,
      desc(knowledgeCrawlsTable.startedAt)
    )
  return sources.map(s => {
    const pages: SourceSummary['pages'] = {
      pending: 0,
      active: 0,
      failed: 0,
      gone: 0,
      excluded: 0
    }
    for (const c of counts)
      if (c.sourceId === s.id) pages[c.status] = Number(c.n)
    const latest = crawls.find(c => c.sourceId === s.id)
    return {
      id: s.id,
      kind: s.kind,
      url: s.url,
      host: s.host,
      label: s.label,
      isOwn: s.isOwn,
      status: s.status,
      settings: normalizeSourceSettings(s.kind, s.settings, s.isOwn),
      pageCount: s.pageCount,
      chunkCount: s.chunkCount,
      lastRefreshAt: iso(s.lastRefreshAt),
      lastSuccessAt: iso(s.lastSuccessAt),
      nextRefreshAt: iso(s.nextRefreshAt),
      lastError: s.lastError,
      refreshRequested: Boolean(s.crawlState.request),
      pages,
      latestCrawl: latest ? crawlSummary(latest) : null
    }
  })
}

export interface PageSummary {
  id: string
  title: string
  url: string | null
  status: KnowledgeDocumentStatus
  pageType: PageType | null
  wordCount: number
  summary: string | null
  claimsCount: number
  fetchedAt: string | null
  changedAt: string | null
  goneAt: string | null
  redirectedTo: string | null
  lastError: string | null
  refreshDueAt: string | null
}

/** A website's pages, newest change first; by status when asked. */
export async function listSourcePages(
  scope: KnowledgeScope,
  sourceId: string,
  options: {
    status?: KnowledgeDocumentStatus
    limit?: number
    offset?: number
  } = {}
): Promise<{ pages: PageSummary[]; total: number }> {
  const source = await findSource(scope, sourceId)
  const where = and(
    eq(knowledgeDocumentsTable.accountId, scope.accountId),
    eq(knowledgeDocumentsTable.sourceId, source.id),
    options.status
      ? eq(knowledgeDocumentsTable.status, options.status)
      : undefined
  )
  const [rows, [{ total } = { total: 0 }]] = await Promise.all([
    db
      .select({
        id: knowledgeDocumentsTable.id,
        title: knowledgeDocumentsTable.title,
        url: knowledgeDocumentsTable.canonicalUrl,
        status: knowledgeDocumentsTable.status,
        pageType: knowledgeDocumentsTable.pageType,
        wordCount: knowledgeDocumentsTable.wordCount,
        summary: knowledgeDocumentsTable.summary,
        claims:
          sql<number>`coalesce(jsonb_array_length(${knowledgeDocumentsTable.keyClaims}), 0)`.mapWith(
            Number
          ),
        fetchedAt: knowledgeDocumentsTable.fetchedAt,
        changedAt: knowledgeDocumentsTable.changedAt,
        goneAt: knowledgeDocumentsTable.goneAt,
        redirectedTo: knowledgeDocumentsTable.redirectedTo,
        lastError: knowledgeDocumentsTable.lastError,
        refreshDueAt: knowledgeDocumentsTable.refreshDueAt,
        priority: knowledgeDocumentsTable.priority
      })
      .from(knowledgeDocumentsTable)
      .where(where)
      .orderBy(
        desc(knowledgeDocumentsTable.priority),
        sql`${knowledgeDocumentsTable.changedAt} desc nulls last`,
        knowledgeDocumentsTable.canonicalUrl
      )
      .limit(Math.min(200, options.limit ?? 100))
      .offset(options.offset ?? 0),
    db.select({ total: count() }).from(knowledgeDocumentsTable).where(where)
  ])
  return {
    total: Number(total),
    pages: rows.map(r => ({
      id: r.id,
      title: r.title,
      url: r.url,
      status: r.status,
      pageType: r.pageType,
      wordCount: r.wordCount,
      summary: r.summary,
      claimsCount: r.claims,
      fetchedAt: iso(r.fetchedAt),
      changedAt: iso(r.changedAt),
      goneAt: iso(r.goneAt),
      redirectedTo: r.redirectedTo,
      lastError: r.lastError,
      refreshDueAt: iso(r.refreshDueAt)
    }))
  }
}

/**
 * The source a document added one at a time gets (a saved page or pasted
 * text), inside the transaction that inserts the document.
 */
export async function createSingleDocumentSource(
  tx: Tx | Db,
  input: {
    accountId: string
    kind: 'page' | 'text'
    url: string | null
    label: string
  }
): Promise<KnowledgeSource> {
  const settings = normalizeSourceSettings(input.kind, { refreshDays: 0 })
  let url = input.kind === 'page' ? input.url : null
  if (url) {
    // A second document from the same address becomes text, so a page
    // source owns one document.
    const [taken] = await tx
      .select({ id: knowledgeSourcesTable.id })
      .from(knowledgeSourcesTable)
      .where(
        and(
          eq(knowledgeSourcesTable.accountId, input.accountId),
          eq(knowledgeSourcesTable.kind, 'page'),
          eq(knowledgeSourcesTable.url, url)
        )
      )
      .limit(1)
    if (taken) url = null
  }
  let host: string | null = null
  if (url) {
    try {
      host = bareHost(new URL(url).hostname)
    } catch {
      url = null
    }
  }
  const [source] = await tx
    .insert(knowledgeSourcesTable)
    .values({
      accountId: input.accountId,
      kind: url ? 'page' : 'text',
      url,
      host,
      label: input.label.slice(0, 300),
      settings,
      pageCount: 1,
      lastRefreshAt: new Date(),
      lastSuccessAt: new Date()
    })
    .returning()
  return source!
}

/** Sources that own no documents any more (a website keeps its row). */
export async function deleteOrphanSources(accountId?: string): Promise<number> {
  const rows = await db
    .delete(knowledgeSourcesTable)
    .where(
      and(
        accountId ? eq(knowledgeSourcesTable.accountId, accountId) : undefined,
        ne(knowledgeSourcesTable.kind, 'website'),
        sql`not exists (select 1 from knowledge_documents d where d.source_id = ${knowledgeSourcesTable.id})`
      )
    )
    .returning({ id: knowledgeSourcesTable.id })
  return rows.length
}

/** Whether any of these documents' pages changed text since `since` (crawl feature checks). */
export async function hasActiveWebsite(
  scope: KnowledgeScope
): Promise<boolean> {
  const [row] = await db
    .select({ id: knowledgeSourcesTable.id })
    .from(knowledgeSourcesTable)
    .where(
      and(
        eq(knowledgeSourcesTable.accountId, scope.accountId),
        eq(knowledgeSourcesTable.kind, 'website'),
        isNotNull(knowledgeSourcesTable.lastSuccessAt)
      )
    )
    .limit(1)
  return Boolean(row)
}
