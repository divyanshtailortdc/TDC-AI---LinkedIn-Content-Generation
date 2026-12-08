import type { KnowledgeSourceSettings } from '../types'
import { findBoilerplate } from './boilerplate'
import { fetchText, webFetcher, type Fetcher } from './fetch-page'
import { readMainContent } from './main-content'
import {
  isAllowedByRobots,
  NO_ROBOTS_RULES,
  parseRobots,
  type RobotsRules
} from './robots'
import {
  lastmodsLookReal,
  parseSitemapEntries,
  type SitemapEntry
} from './sitemap'
import {
  isWantedPage,
  normalizePageUrl,
  originOf,
  pagePriority,
  selectPages,
  type PageCandidate
} from './urls'

/**
 * Finding a website's pages (docs/KNOWLEDGE_BASE_RAG.md §5.1): robots.txt,
 * its sitemaps (with each page's lastmod), and the homepage's links (all of
 * them when there is no sitemap; the pass then follows links one level
 * further as it reads pages). Candidates are filtered (same site, a page
 * not a file, the source's paths, robots.txt) and kept by priority up to the
 * cap. Optionally it reads a few pages to learn the site's boilerplate.
 */

const MAX_SITEMAP_FILES = 10
const MAX_SITEMAP_URLS = 5000
const ROBOTS_TTL_MS = 10 * 60_000

const robotsCache = new Map<string, { at: number; rules: RobotsRules }>()

/** robots.txt of an origin, cached for 10 minutes; no rules when it cannot be read. */
export async function robotsFor(
  origin: string,
  fetcher: Fetcher = webFetcher
): Promise<RobotsRules> {
  const cached = robotsCache.get(origin)
  if (cached && Date.now() - cached.at < ROBOTS_TTL_MS) return cached.rules
  let rules = NO_ROBOTS_RULES
  try {
    const res = await fetchText(fetcher, `${origin}/robots.txt`, {
      headers: { Accept: 'text/plain,*/*;q=0.5' },
      timeoutMs: 8000,
      maxBytes: 500_000
    })
    if (
      res.status >= 200 &&
      res.status < 300 &&
      !/<html/i.test(res.text.slice(0, 500))
    ) {
      rules = parseRobots(res.text)
    }
  } catch {
    // Unreadable robots.txt: no rules, as crawlers treat a missing one.
  }
  robotsCache.set(origin, { at: Date.now(), rules })
  if (robotsCache.size > 500) {
    for (const [key, value] of robotsCache)
      if (Date.now() - value.at > ROBOTS_TTL_MS) robotsCache.delete(key)
  }
  return rules
}

/** Whether robots.txt lets the crawler read this page. */
export function robotsAllow(rules: RobotsRules, url: string): boolean {
  try {
    const parsed = new URL(url)
    return isAllowedByRobots(rules, `${parsed.pathname}${parsed.search}`)
  } catch {
    return false
  }
}

async function readSitemaps(
  fetcher: Fetcher,
  roots: string[],
  deadline: number
): Promise<{ entries: SitemapEntry[]; found: string[] }> {
  const queue = [...new Set(roots)]
  const seen = new Set<string>()
  const found: string[] = []
  const entries: SitemapEntry[] = []
  while (
    queue.length > 0 &&
    seen.size < MAX_SITEMAP_FILES &&
    entries.length < MAX_SITEMAP_URLS
  ) {
    if (Date.now() > deadline) break
    const url = queue.shift()!
    if (seen.has(url) || /\.gz($|\?)/i.test(url)) continue
    seen.add(url)
    try {
      const res = await fetchText(fetcher, url, {
        headers: { Accept: 'application/xml,text/xml;q=0.9,*/*;q=0.5' },
        timeoutMs: 10_000,
        maxBytes: 10_000_000
      })
      if (
        res.status < 200 ||
        res.status >= 300 ||
        !/<(urlset|sitemapindex)\b/i.test(res.text)
      )
        continue
      found.push(url)
      const parsed = parseSitemapEntries(res.text)
      entries.push(...parsed.urls.slice(0, MAX_SITEMAP_URLS - entries.length))
      // Children that hold pages, products and posts first.
      const children = parsed.sitemaps
        .map(s => s.url)
        .sort(
          (a, b) =>
            Number(/page|product|post|service|solution/i.test(b)) -
            Number(/page|product|post|service|solution/i.test(a))
        )
      queue.push(...children)
    } catch {
      // A sitemap that cannot be read is skipped.
    }
  }
  return { entries, found }
}

export interface DiscoveryResult {
  /** Scheme and host the site serves its pages on (after the homepage's redirects). */
  origin: string
  pages: PageCandidate[]
  sitemaps: string[]
  lastmodTrusted: boolean
  /** Hashes of boilerplate lines, when asked for and learnable. */
  boilerplate: string[] | null
  robots: RobotsRules
  /** Why nothing could be discovered, when nothing could. */
  error: string | null
}

export async function discoverSite(
  source: { url: string; settings: KnowledgeSourceSettings },
  options: {
    fetcher?: Fetcher
    maxPages: number
    knownSitemaps?: string[]
    learnBoilerplate?: boolean
    deadline?: number
    now?: Date
  }
): Promise<DiscoveryResult> {
  const fetcher = options.fetcher ?? webFetcher
  const deadline = options.deadline ?? Date.now() + 30_000
  const now = options.now ?? new Date()
  let origin = originOf(source.url)

  // The homepage (or the source's start page): its links and menu.
  let rootHtml: string | null = null
  let rootUrl = source.url
  let rootError: string | null = null
  try {
    const res = await fetchText(fetcher, source.url)
    if (res.status >= 200 && res.status < 300) {
      rootHtml = res.text
      rootUrl = res.url || source.url
      origin = originOf(rootUrl)
    } else {
      rootError = `The site answered ${res.status}`
    }
  } catch (err) {
    rootError = err instanceof Error ? err.message.slice(0, 200) : String(err)
  }

  const robots = await robotsFor(origin, fetcher)
  const { entries, found } = await readSitemaps(
    fetcher,
    [
      ...robots.sitemaps,
      ...(options.knownSitemaps ?? []),
      `${origin}/sitemap.xml`,
      `${origin}/sitemap_index.xml`
    ],
    deadline
  )
  if (!rootHtml && entries.length === 0) {
    return {
      origin,
      pages: [],
      sitemaps: found,
      lastmodTrusted: false,
      boilerplate: null,
      robots,
      error: rootError ?? 'The site could not be read'
    }
  }

  const keep = (raw: string) => {
    const url = normalizePageUrl(raw, origin)
    return url &&
      isWantedPage(url, origin, source.settings) &&
      robotsAllow(robots, url)
      ? url
      : null
  }
  const root = rootHtml ? readMainContent(rootHtml, rootUrl) : null
  const navLinks = new Set(
    (root?.navLinks ?? []).map(keep).filter((u): u is string => u !== null)
  )
  const candidates: PageCandidate[] = []
  const startUrl = keep(rootUrl) ?? keep(source.url)
  if (startUrl)
    candidates.push({ url: startUrl, priority: 100, lastmod: null, depth: 0 })
  for (const entry of entries) {
    const url = keep(entry.url)
    if (url)
      candidates.push({
        url,
        priority: pagePriority(url, { inNav: navLinks.has(url) }),
        lastmod: entry.lastmod,
        depth: 1
      })
  }
  // The homepage's links: all of them without a sitemap, else those the
  // sitemap missed (menus often link pages a sitemap plugin leaves out).
  for (const link of root?.links ?? []) {
    const url = keep(link)
    if (url && url !== startUrl) {
      candidates.push({
        url,
        priority: pagePriority(url, { inNav: navLinks.has(url) }),
        lastmod: null,
        depth: 1
      })
    }
  }

  const pages = selectPages(candidates, source.settings, options.maxPages)

  let boilerplate: string[] | null = null
  if (options.learnBoilerplate) {
    const samples: string[] = root ? [root.markdown] : []
    for (const page of pages.filter(p => p.url !== startUrl).slice(0, 5)) {
      if (Date.now() > deadline || samples.length >= 6) break
      try {
        const res = await fetchText(fetcher, page.url, { timeoutMs: 10_000 })
        if (res.status >= 200 && res.status < 300)
          samples.push(readMainContent(res.text, res.url || page.url).markdown)
      } catch {
        // A sample that cannot be read is skipped.
      }
    }
    if (samples.length >= 4) boilerplate = findBoilerplate(samples, 0.5, 3)
  }

  return {
    origin,
    pages,
    sitemaps: found,
    lastmodTrusted: lastmodsLookReal(entries, now),
    boilerplate,
    robots,
    error: null
  }
}
