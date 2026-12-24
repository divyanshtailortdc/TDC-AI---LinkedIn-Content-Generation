import 'server-only'

import { db } from '@/db'
import {
  blogSearchResultsTable,
  blogsTable,
  searchConsoleConnectionsTable,
  type BlogSearchResult,
  type SearchConsoleConnection
} from '@/db/schema'
import { env } from '@/env'
import { appUrl } from '@/lib/publishing/config'
import { decryptToken, encryptToken, parseEncryptionKey } from '@/lib/publishing/token-crypto'
import { and, eq, inArray } from 'drizzle-orm'
import type { GoogleOAuth } from './google'
import { normalizePageUrl, searchLearningOf, siteCovers } from './match'
import type { BlogSearchView, SearchLearning } from './types'

/**
 * An identity's Search Console connection: set up with the app's Google
 * sign-in client (GOOGLE_CLIENT_ID/SECRET, with this callback added to its
 * redirect URIs and the Search Console API enabled) and TOKEN_ENCRYPTION_KEY,
 * which encrypts the refresh token, bound to the identity's id.
 */

export const SEARCH_CONSOLE_CALLBACK_PATH = '/api/integrations/search-console/callback'
export const SEARCH_CONSOLE_CONNECT_PATH = '/api/integrations/search-console/connect'
export const SEARCH_CONSOLE_FLOW = 'search_console'
export const SEARCH_CONSOLE_STATE_COOKIE = 'tdc_search_console_state'

export type SearchConsoleConfig = { oauth: GoogleOAuth; key: Buffer }

/** Null when Google or the token key is not set up: the card says so. */
export function searchConsoleConfig(): SearchConsoleConfig | null {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !env.TOKEN_ENCRYPTION_KEY) return null
  return {
    oauth: {
      clientId: env.GOOGLE_CLIENT_ID,
      clientSecret: env.GOOGLE_CLIENT_SECRET,
      redirectUri: `${appUrl().replace(/\/$/, '')}${SEARCH_CONSOLE_CALLBACK_PATH}`
    },
    key: parseEncryptionKey(env.TOKEN_ENCRYPTION_KEY)
  }
}

export async function getSearchConsoleConnection(accountId: string): Promise<SearchConsoleConnection | null> {
  const [row] = await db
    .select()
    .from(searchConsoleConnectionsTable)
    .where(eq(searchConsoleConnectionsTable.accountId, accountId))
    .limit(1)
  return row ?? null
}

export const refreshTokenOf = (row: Pick<SearchConsoleConnection, 'refreshToken' | 'accountId'>, key: Buffer) =>
  decryptToken(row.refreshToken, key, row.accountId)

/** Saves (or replaces) the identity's connection after the consent screen. */
export async function saveSearchConsoleConnection(
  input: {
    accountId: string
    userId: string
    googleEmail: string | null
    refreshToken: string
    sites: string[]
    siteUrl: string | null
  },
  key: Buffer
): Promise<void> {
  const now = new Date()
  const values = {
    connectedBy: input.userId,
    googleEmail: input.googleEmail,
    refreshToken: encryptToken(input.refreshToken, key, input.accountId),
    sites: input.sites,
    siteUrl: input.siteUrl,
    status: 'connected' as const,
    lastError: null,
    updatedAt: now
  }
  await db
    .insert(searchConsoleConnectionsTable)
    .values({ accountId: input.accountId, ...values })
    .onConflictDoUpdate({ target: searchConsoleConnectionsTable.accountId, set: values })
}

/** Chooses the property the identity's blogs are on; only one the account can read. */
export async function chooseSearchConsoleSite(accountId: string, siteUrl: string): Promise<boolean> {
  const row = await getSearchConsoleConnection(accountId)
  if (!row || !row.sites.includes(siteUrl)) return false
  await db
    .update(searchConsoleConnectionsTable)
    .set({ siteUrl, lastError: null, lastSyncedAt: null, updatedAt: new Date() })
    .where(eq(searchConsoleConnectionsTable.accountId, accountId))
  // The old property's numbers are no longer this identity's.
  await db.delete(blogSearchResultsTable).where(eq(blogSearchResultsTable.accountId, accountId))
  return true
}

/** Forgets the connection and the results read with it. */
export async function disconnectSearchConsole(accountId: string): Promise<void> {
  await db.delete(blogSearchResultsTable).where(eq(blogSearchResultsTable.accountId, accountId))
  await db.delete(searchConsoleConnectionsTable).where(eq(searchConsoleConnectionsTable.accountId, accountId))
}

export async function loadBlogSearchResults(
  accountId: string,
  blogIds?: string[]
): Promise<Map<string, BlogSearchResult>> {
  if (blogIds && blogIds.length === 0) return new Map()
  const rows = await db
    .select()
    .from(blogSearchResultsTable)
    .where(
      and(
        eq(blogSearchResultsTable.accountId, accountId),
        blogIds ? inArray(blogSearchResultsTable.blogId, blogIds) : undefined
      )
    )
  return new Map(rows.map(r => [r.blogId, r]))
}

/** "example.com" for a domain property, the address for a URL prefix. */
export const siteName = (site: string) =>
  site.startsWith('sc-domain:') ? site.slice('sc-domain:'.length) : site

/** One published blog's search results for its page; null when it is not published. */
export async function blogSearchView(
  accountId: string,
  blog: { id: string; publishedUrl: string | null }
): Promise<BlogSearchView | null> {
  if (!blog.publishedUrl) return null
  const [connection, results] = await Promise.all([
    getSearchConsoleConnection(accountId),
    loadBlogSearchResults(accountId, [blog.id])
  ])
  if (!connection) return { state: 'not_connected' }
  const row = results.get(blog.id)
  // Numbers read for an earlier address are not this page's.
  if (row && normalizePageUrl(row.pageUrl) === normalizePageUrl(blog.publishedUrl)) {
    return {
      state: 'read',
      clicks: row.clicks,
      impressions: row.impressions,
      ctr: row.ctr,
      position: row.position,
      weekClicks: row.weekClicks,
      weekImpressions: row.weekImpressions,
      queries: row.queries,
      startDate: row.startDate,
      endDate: row.endDate,
      fetchedAt: row.fetchedAt.toISOString()
    }
  }
  if (connection.status === 'expired') {
    return { state: 'not_read', reason: 'Search Console needs connecting again (Settings, Integrations).' }
  }
  if (connection.siteUrl && !siteCovers(connection.siteUrl, blog.publishedUrl)) {
    return {
      state: 'not_read',
      reason: `Its address is not on the Search Console property read (${siteName(connection.siteUrl)}).`
    }
  }
  return { state: 'not_read', reason: 'Not read yet. Search results are read once a day.' }
}

/**
 * What Google search shows the identity's blogs for, for planning one of
 * them; null when nothing was read (Search Console not connected, or no blog
 * shown yet). A failure reads as nothing: planning never waits on it.
 */
export async function loadSearchLearning(
  accountId: string,
  blog: { id: string | null; publishedUrl: string | null }
): Promise<SearchLearning | null> {
  try {
    const rows = await db
      .select({
        blogId: blogSearchResultsTable.blogId,
        pageUrl: blogSearchResultsTable.pageUrl,
        queries: blogSearchResultsTable.queries,
        title: blogsTable.title,
        url: blogsTable.publishedUrl
      })
      .from(blogSearchResultsTable)
      .innerJoin(blogsTable, eq(blogsTable.id, blogSearchResultsTable.blogId))
      .where(and(eq(blogSearchResultsTable.accountId, accountId), eq(blogsTable.accountId, accountId)))
    return searchLearningOf(rows, blog)
  } catch (error) {
    console.error('Could not read blog search results for planning:', error)
    return null
  }
}
