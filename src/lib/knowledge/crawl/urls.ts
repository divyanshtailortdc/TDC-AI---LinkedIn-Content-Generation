import { isLinkablePage } from '../../blogs/link-candidates'
import type { KnowledgeSourceSettings, PageType } from '../types'
import { pageTypeFromUrl } from './page-type'

/**
 * Page addresses within a website source: one form per page, so a sitemap's
 * "http://example.com/about/" and a link's "https://www.example.com/about"
 * are the same row; which pages a source keeps; and in what order.
 */

/** Host without "www.", lower-cased: the source's site. */
export function bareHost(host: string): string {
  return host.toLowerCase().replace(/^www\./, '')
}

const TRACKING_PARAM =
  /^(?:utm_[a-z]+|srsltid|gclid|fbclid|msclkid|mc_cid|mc_eid|_hsenc|_hsmi|igshid|trk|ref)$/i

/**
 * The page's address in the source's form: on the source's origin (scheme
 * and host as the site serves its homepage), no fragment, credentials,
 * tracking parameters, default port or trailing slash. Null for an address
 * on another site or that is not http(s).
 */
export function normalizePageUrl(raw: string, origin: string): string | null {
  let url: URL
  let base: URL
  try {
    base = new URL(origin)
    url = new URL(raw, base)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  if (bareHost(url.hostname) !== bareHost(base.hostname)) return null
  url.protocol = base.protocol
  url.hostname = base.hostname
  url.port = base.port
  url.hash = ''
  url.username = ''
  url.password = ''
  for (const key of [...url.searchParams.keys()]) {
    if (TRACKING_PARAM.test(key)) url.searchParams.delete(key)
  }
  url.searchParams.sort()
  let path = url.pathname.replace(/\/{2,}/g, '/')
  if (path.length > 1) path = path.replace(/\/+$/, '')
  url.pathname = path
  return url.toString()
}

/** The source's origin: scheme and host of its root address. */
export function originOf(url: string): string {
  const parsed = new URL(url)
  return `${parsed.protocol}//${parsed.host}`
}

function pathOf(url: string): string {
  try {
    return new URL(url).pathname.toLowerCase()
  } catch {
    return '/'
  }
}

const startsWithPrefix = (path: string, prefix: string) =>
  prefix === '/' || path === prefix || path.startsWith(`${prefix}/`)

/**
 * Whether a source keeps this page: a page, not a file or a sign-in, cart,
 * search, legal or archive page (isLinkablePage), inside the include paths
 * when any are given and outside the exclude paths. The homepage is always
 * kept unless excluded outright.
 */
export function isWantedPage(
  url: string,
  origin: string,
  settings: Pick<KnowledgeSourceSettings, 'includePaths' | 'excludePaths'>
): boolean {
  const path = pathOf(url)
  if (settings.excludePaths.some(prefix => startsWithPrefix(path, prefix)))
    return false
  if (path === '/' || path === '') return true
  let host: string
  try {
    host = new URL(origin).hostname
  } catch {
    return false
  }
  if (!isLinkablePage(url, host)) return false
  if (settings.includePaths.length === 0) return true
  return settings.includePaths.some(prefix => startsWithPrefix(path, prefix))
}

/** Pages that say what the company offers and who it is. */
const KEY_PAGE_TYPES: readonly PageType[] = [
  'product',
  'pricing',
  'about',
  'case_study',
  'docs',
  'faq'
]

/**
 * The order pages are kept in when a site has more than the source's cap
 * (docs/KNOWLEDGE_BASE_RAG.md §5.1): the homepage, its menu, the key pages,
 * blog and news posts, then everything else.
 */
export function pagePriority(
  url: string,
  options: { inNav?: boolean } = {}
): number {
  const type = pageTypeFromUrl(url)
  if (type === 'home') return 100
  if (options.inNav) return 80
  if (KEY_PAGE_TYPES.includes(type)) return 60
  if (type === 'blog') return 40
  if (type === 'careers' || type === 'legal' || type === 'contact') return 10
  return 20
}

export interface PageCandidate {
  url: string
  priority: number
  lastmod: Date | null
  depth: number
}

/**
 * The pages a crawl keeps: by priority, with only the newest
 * `blogPostsKept` blog and news posts, up to `maxPages`.
 */
export function selectPages(
  candidates: PageCandidate[],
  settings: Pick<KnowledgeSourceSettings, 'blogPostsKept'>,
  maxPages: number
): PageCandidate[] {
  const byUrl = new Map<string, PageCandidate>()
  for (const c of candidates) {
    const known = byUrl.get(c.url)
    if (!known) byUrl.set(c.url, c)
    else {
      byUrl.set(c.url, {
        url: c.url,
        priority: Math.max(known.priority, c.priority),
        lastmod: known.lastmod ?? c.lastmod,
        depth: Math.min(known.depth, c.depth)
      })
    }
  }
  const all = [...byUrl.values()]
  const posts = all
    .filter(c => c.priority === 40)
    .sort((a, b) => (b.lastmod?.getTime() ?? 0) - (a.lastmod?.getTime() ?? 0))
  const keptPosts = new Set(
    posts.slice(0, settings.blogPostsKept).map(c => c.url)
  )
  return all
    .filter(c => c.priority !== 40 || keptPosts.has(c.url))
    .sort(
      (a, b) =>
        b.priority - a.priority ||
        a.depth - b.depth ||
        (b.lastmod?.getTime() ?? 0) - (a.lastmod?.getTime() ?? 0) ||
        a.url.length - b.url.length ||
        a.url.localeCompare(b.url)
    )
    .slice(0, Math.max(0, maxPages))
}
