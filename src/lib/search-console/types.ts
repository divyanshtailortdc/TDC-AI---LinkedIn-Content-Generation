/**
 * Google Search Console for an identity's blogs: how people find them in
 * Google search (impressions, clicks, average position) and what they
 * searched. Free of dependencies, so the schema, the server and the browser
 * read the same definitions.
 */

/** connected: the token works; expired: Google refused it, so the user connects again. */
export const SEARCH_CONSOLE_STATUSES = ['connected', 'expired'] as const
export type SearchConsoleStatus = (typeof SEARCH_CONSOLE_STATUSES)[number]

/** One search that showed a page, over the period read. */
export type SearchQueryRow = {
  query: string
  clicks: number
  impressions: number
  /** Average position in Google's results (1 is the top); null when unknown. */
  position: number | null
}

/** Days of search data a blog's results cover, ending a few days back (Google's data lags). */
export const SEARCH_WINDOW_DAYS = 28
/** The shorter window the weekly email reports. */
export const SEARCH_WEEK_DAYS = 7
/** Days Google's numbers trail behind today. */
export const SEARCH_LAG_DAYS = 2

/**
 * A published blog's search results as its page shows them: not connected
 * (a pointer to Settings), nothing read for it (and why), or its numbers
 * over the last four weeks.
 */
export type BlogSearchView =
  | { state: 'not_connected' }
  | { state: 'not_read'; reason: string }
  | {
      state: 'read'
      clicks: number
      impressions: number
      ctr: number | null
      position: number | null
      weekClicks: number
      weekImpressions: number
      queries: SearchQueryRow[]
      /** The days covered, "2026-11-23" to "2026-12-20". */
      startDate: string
      endDate: string
      fetchedAt: string
    }

/** A search that brings readers to one of the author's other blogs. */
export type SiteSearchRow = SearchQueryRow & { title: string; url: string }

/**
 * What Google search already shows an identity's blogs for, for planning a
 * blog: the searches that show this piece (once it is published) and those
 * that bring readers to the author's other blogs.
 */
export type SearchLearning = {
  page: SearchQueryRow[]
  site: SiteSearchRow[]
}
