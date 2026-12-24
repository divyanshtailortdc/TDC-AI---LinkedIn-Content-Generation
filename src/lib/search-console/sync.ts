import 'server-only'

import { db } from '@/db'
import { accountsTable, blogSearchResultsTable, blogsTable, searchConsoleConnectionsTable } from '@/db/schema'
import { and, eq, isNotNull, lt, notInArray, or, isNull } from 'drizzle-orm'
import { refreshAccess, searchAnalytics, SearchConsoleError } from './google'
import { pickSite, queriesFor, siteCovers, totalsFor, utcDay } from './match'
import { getSearchConsoleConnection, refreshTokenOf, searchConsoleConfig } from './store'
import { SEARCH_LAG_DAYS, SEARCH_WEEK_DAYS, SEARCH_WINDOW_DAYS } from './types'

/**
 * Reads how an identity's published blogs did in Google search: three
 * queries for the whole property (pages over four weeks, pages over the
 * last week, pages with their searches), matched to the blogs' addresses
 * and saved per blog. Daily from the performance pass; "Fetch now" on
 * Settings → Integrations.
 */

/** Connections read per pass; the rest wait an hour. */
const SYNCS_PER_PASS = 10
/** How long a read is fresh. */
const FRESH_MS = 20 * 3_600_000

export type SyncOutcome =
  | { ok: true; site: string; blogs: number; found: number }
  | { ok: false; reason: 'not_configured' | 'not_connected' | 'no_site' | 'error'; message: string }

const fail = async (accountId: string, reason: 'no_site' | 'error', message: string, expired = false): Promise<SyncOutcome> => {
  await db
    .update(searchConsoleConnectionsTable)
    // Tried again in a day (or now, with Fetch now).
    .set({ lastError: message, lastSyncedAt: new Date(), ...(expired ? { status: 'expired' as const } : {}), updatedAt: new Date() })
    .where(eq(searchConsoleConnectionsTable.accountId, accountId))
  return { ok: false, reason, message }
}

export async function syncSearchConsole(
  accountId: string,
  { now = new Date(), fetchImpl = fetch }: { now?: Date; fetchImpl?: typeof fetch } = {}
): Promise<SyncOutcome> {
  const config = searchConsoleConfig()
  if (!config) return { ok: false, reason: 'not_configured', message: 'Search Console is not set up on this server.' }
  const connection = await getSearchConsoleConnection(accountId)
  if (!connection || connection.status !== 'connected') {
    return { ok: false, reason: 'not_connected', message: 'Search Console is not connected.' }
  }

  try {
    const { accessToken } = await refreshAccess(config.oauth, refreshTokenOf(connection, config.key), fetchImpl)
    const blogs = await db
      .select({ id: blogsTable.id, url: blogsTable.publishedUrl })
      .from(blogsTable)
      .where(and(eq(blogsTable.accountId, accountId), isNotNull(blogsTable.publishedUrl)))
    let site = connection.siteUrl
    if (!site) {
      const [account] = await db
        .select({ website: accountsTable.websiteUrl })
        .from(accountsTable)
        .where(eq(accountsTable.id, accountId))
      site = pickSite(connection.sites, [...blogs.map(b => b.url), account?.website])
      if (!site) {
        return fail(
          accountId,
          'no_site',
          connection.sites.length === 0
            ? 'This Google account has no Search Console properties. Add your site in Search Console, or connect another account.'
            : 'Choose the Search Console property your blogs are on.'
        )
      }
      await db
        .update(searchConsoleConnectionsTable)
        .set({ siteUrl: site })
        .where(eq(searchConsoleConnectionsTable.accountId, accountId))
    }

    const endDate = utcDay(now, SEARCH_LAG_DAYS)
    const startDate = utcDay(now, SEARCH_LAG_DAYS + SEARCH_WINDOW_DAYS - 1)
    const weekStart = utcDay(now, SEARCH_LAG_DAYS + SEARCH_WEEK_DAYS - 1)
    const [pages, weekPages, pageQueries] = await Promise.all([
      searchAnalytics(accessToken, site, { startDate, endDate, dimensions: ['page'] }, fetchImpl),
      searchAnalytics(accessToken, site, { startDate: weekStart, endDate, dimensions: ['page'] }, fetchImpl),
      searchAnalytics(accessToken, site, { startDate, endDate, dimensions: ['page', 'query'] }, fetchImpl)
    ])

    const covered = blogs.filter((b): b is { id: string; url: string } => !!b.url && siteCovers(site!, b.url))
    let found = 0
    for (const blog of covered) {
      const totals = totalsFor(blog.url, pages)
      const week = totalsFor(blog.url, weekPages)
      if (totals.impressions > 0) found++
      const values = {
        accountId,
        siteUrl: site,
        pageUrl: blog.url,
        startDate,
        endDate,
        clicks: totals.clicks,
        impressions: totals.impressions,
        ctr: totals.ctr,
        position: totals.position,
        weekClicks: week.clicks,
        weekImpressions: week.impressions,
        queries: queriesFor(blog.url, pageQueries),
        fetchedAt: now,
        updatedAt: now
      }
      await db
        .insert(blogSearchResultsTable)
        .values({ blogId: blog.id, ...values })
        .onConflictDoUpdate({ target: blogSearchResultsTable.blogId, set: values })
    }
    // Blogs no longer on the property (moved, or unpublished) lose their old numbers.
    await db
      .delete(blogSearchResultsTable)
      .where(
        and(
          eq(blogSearchResultsTable.accountId, accountId),
          covered.length > 0 ? notInArray(blogSearchResultsTable.blogId, covered.map(b => b.id)) : undefined
        )
      )
    await db
      .update(searchConsoleConnectionsTable)
      .set({ lastSyncedAt: now, lastError: null, updatedAt: now })
      .where(eq(searchConsoleConnectionsTable.accountId, accountId))
    return { ok: true, site, blogs: covered.length, found }
  } catch (err) {
    if (err instanceof SearchConsoleError) return fail(accountId, 'error', err.message, err.kind === 'auth')
    console.error(`Search Console read failed for ${accountId}:`, err)
    return fail(accountId, 'error', 'Search Console could not be read just now. It is tried again later.')
  }
}

/** One pass: connected identities not read in the last 20 hours. */
export async function runSearchConsolePass(now = new Date()): Promise<{ synced: number; failed: number }> {
  if (!searchConsoleConfig()) return { synced: 0, failed: 0 }
  const due = await db
    .select({ accountId: searchConsoleConnectionsTable.accountId })
    .from(searchConsoleConnectionsTable)
    .where(
      and(
        eq(searchConsoleConnectionsTable.status, 'connected'),
        or(
          isNull(searchConsoleConnectionsTable.lastSyncedAt),
          lt(searchConsoleConnectionsTable.lastSyncedAt, new Date(now.getTime() - FRESH_MS))
        )
      )
    )
    .limit(SYNCS_PER_PASS)
  const tally = { synced: 0, failed: 0 }
  for (const { accountId } of due) {
    const outcome = await syncSearchConsole(accountId, { now })
    tally[outcome.ok ? 'synced' : 'failed']++
  }
  return tally
}
