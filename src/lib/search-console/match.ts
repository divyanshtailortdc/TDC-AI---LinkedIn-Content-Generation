import { compactNumber } from '@/lib/performance/numbers'
import type { AnalyticsRow } from './google'
import type { SearchLearning, SearchQueryRow, SiteSearchRow } from './types'

/**
 * Which Search Console property a blog is on, and which of Google's page
 * rows are its page. Google reports pages as it found them (with or without
 * www, a trailing slash or tracking parameters), so addresses are compared
 * by host without www and path without a trailing slash. Pure.
 */

/** "example.com/blog/post": host without www, path without a trailing slash, no query or fragment. */
export function normalizePageUrl(raw: string | null | undefined): string | null {
  if (!raw) return null
  try {
    const url = new URL(raw.trim())
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    const host = url.hostname.toLowerCase().replace(/^www\./, '')
    const path = url.pathname.replace(/\/+$/, '')
    return `${host}${path}`
  } catch {
    return null
  }
}

/** Whether a property covers a page: a domain property its host and subdomains, a URL prefix what starts with it. */
export function siteCovers(siteUrl: string, pageUrl: string): boolean {
  const page = normalizePageUrl(pageUrl)
  if (!page) return false
  if (siteUrl.startsWith('sc-domain:')) {
    const domain = siteUrl.slice('sc-domain:'.length).toLowerCase().replace(/^www\./, '')
    const host = page.split('/')[0]!
    return host === domain || host.endsWith(`.${domain}`)
  }
  const prefix = normalizePageUrl(siteUrl)
  return !!prefix && (page === prefix || page.startsWith(`${prefix}/`))
}

/**
 * The property most of these addresses are on; a domain property wins a
 * tie (it covers every spelling of the site). Null when none covers any.
 */
export function pickSite(sites: readonly string[], urls: ReadonlyArray<string | null | undefined>): string | null {
  const pages = urls.filter((u): u is string => !!normalizePageUrl(u))
  let best: { site: string; covered: number } | null = null
  for (const site of sites) {
    const covered = pages.filter(p => siteCovers(site, p)).length
    if (covered === 0) continue
    if (
      !best ||
      covered > best.covered ||
      (covered === best.covered && site.startsWith('sc-domain:') && !best.site.startsWith('sc-domain:'))
    ) {
      best = { site, covered }
    }
  }
  return best?.site ?? null
}

export type PageTotals = {
  clicks: number
  impressions: number
  /** Clicks over impressions; null with no impressions. */
  ctr: number | null
  /** Average position, weighted by impressions; null with no impressions. */
  position: number | null
}

/** One page's totals over rows keyed by page (first key), however Google spelled it. */
export function totalsFor(pageUrl: string, rows: readonly AnalyticsRow[]): PageTotals {
  const target = normalizePageUrl(pageUrl)
  let clicks = 0
  let impressions = 0
  let weighted = 0
  for (const row of rows) {
    if (!target || normalizePageUrl(row.keys[0]) !== target) continue
    clicks += row.clicks
    impressions += row.impressions
    weighted += row.position * row.impressions
  }
  return {
    clicks,
    impressions,
    ctr: impressions > 0 ? Math.round((clicks / impressions) * 10_000) / 10_000 : null,
    position: impressions > 0 ? Math.round((weighted / impressions) * 10) / 10 : null
  }
}

/** The searches that showed a page, from rows keyed by page then query: most clicks first, then impressions. */
export function queriesFor(pageUrl: string, rows: readonly AnalyticsRow[], limit = 10): SearchQueryRow[] {
  const target = normalizePageUrl(pageUrl)
  const byQuery = new Map<string, { clicks: number; impressions: number; weighted: number }>()
  for (const row of rows) {
    const query = row.keys[1]?.trim()
    if (!target || !query || normalizePageUrl(row.keys[0]) !== target) continue
    const q = byQuery.get(query) ?? { clicks: 0, impressions: 0, weighted: 0 }
    q.clicks += row.clicks
    q.impressions += row.impressions
    q.weighted += row.position * row.impressions
    byQuery.set(query, q)
  }
  return [...byQuery.entries()]
    .map(([query, q]) => ({
      query,
      clicks: q.clicks,
      impressions: q.impressions,
      position: q.impressions > 0 ? Math.round((q.weighted / q.impressions) * 10) / 10 : null
    }))
    .sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions || a.query.localeCompare(b.query))
    .slice(0, limit)
}

/** YYYY-MM-DD in UTC, `daysBack` days before `now`. */
export const utcDay = (now: Date, daysBack: number) =>
  new Date(now.getTime() - daysBack * 86_400_000).toISOString().slice(0, 10)

/**
 * A blog's search results in one line, "1.2k impressions · 34 clicks ·
 * position 8.3 in Google search, last 4 weeks"; null with nothing shown, or
 * numbers read for another address.
 */
export function searchSummary(
  row: { pageUrl: string; impressions: number; clicks: number; position: number | null },
  liveUrl: string | null
): string | null {
  if (row.impressions === 0 || normalizePageUrl(row.pageUrl) !== normalizePageUrl(liveUrl)) return null
  const parts = [
    `${compactNumber(row.impressions)}\u00a0${row.impressions === 1 ? 'impression' : 'impressions'}`,
    `${compactNumber(row.clicks)}\u00a0${row.clicks === 1 ? 'click' : 'clicks'}`
  ]
  if (row.position !== null) parts.push(`position\u00a0${row.position.toFixed(1)}`)
  return `${parts.join(' · ')} in Google search, last 4 weeks`
}

/** Searches of the author's other blogs a plan reads; the rest add little. */
const SITE_SEARCHES = 12

/**
 * What a blog's plan learns from search: this blog's own searches (when it
 * is published and was read at its address) and the searches that find the
 * author's other blogs, best first, each search once (with the blog it
 * shows best). Null with nothing shown.
 */
export function searchLearningOf(
  rows: ReadonlyArray<{ blogId: string; pageUrl: string; title: string; url: string | null; queries: SearchQueryRow[] }>,
  blog: { id: string | null; publishedUrl: string | null }
): SearchLearning | null {
  const own = rows.find(r => r.blogId === blog.id)
  const page =
    own && blog.publishedUrl && normalizePageUrl(own.pageUrl) === normalizePageUrl(blog.publishedUrl)
      ? own.queries.filter(q => q.impressions > 0)
      : []
  const best = new Map<string, SiteSearchRow>()
  for (const row of rows) {
    if (row.blogId === blog.id || !row.url || !row.title.trim()) continue
    for (const q of row.queries) {
      if (q.impressions === 0) continue
      const key = q.query.trim().toLowerCase()
      const seen = best.get(key)
      if (!seen || q.clicks > seen.clicks || (q.clicks === seen.clicks && q.impressions > seen.impressions)) {
        best.set(key, { ...q, title: row.title.trim(), url: row.url })
      }
    }
  }
  const site = [...best.values()]
    .sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions || a.query.localeCompare(b.query))
    .slice(0, SITE_SEARCHES)
  return page.length > 0 || site.length > 0 ? { page, site } : null
}
