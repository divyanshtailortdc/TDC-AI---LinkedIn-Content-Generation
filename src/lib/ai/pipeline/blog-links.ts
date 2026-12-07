import 'server-only'

import { db } from '@/db'
import { blogsTable, knowledgeDocumentsTable, knowledgeSourcesTable } from '@/db/schema'
import { buildLinkCandidates, parseSitemap } from '@/lib/blogs/link-candidates'
import type { LinkCandidate, RelatedDraft } from '@/lib/blogs/types'
import { BROWSER_HEADERS } from '@/lib/scraper'
import { extractSiteLinks } from '@/lib/site-links'
import { and, desc, eq } from 'drizzle-orm'
import type { GenerationContext } from '../context-blocks'

/**
 * The pages of the identity's site a blog could link to, gathered while the
 * research runs: the pages of its own website read into the knowledge base
 * (titles and summaries, nothing fetched), or when it has none, its
 * homepage's links and its sitemap (one child sitemap when it is an index)
 * read live; its offerings and knowledge pages; and its published blogs.
 * Never fails: whatever cannot be read in time adds nothing.
 */

/** How long reading the site may take, all of it. */
export const LINK_CANDIDATES_TIMEOUT_MS = 8_000
/** Sitemap entries read at most; a big shop's sitemap lists every product. */
const MAX_SITEMAP_URLS = 500
/** Pages are downloaded no further than this. */
const MAX_TEXT_CHARS = 3_000_000

export type LinkGatherDeps = {
  /** A page's text and the address it was served from, or null. */
  fetchText: (
    url: string,
    signal: AbortSignal
  ) => Promise<{ url: string; text: string } | null>
  loadBlogs: (
    accountId: string
  ) => Promise<
    Array<{ id: string; title: string; status: string; publishedUrl: string | null }>
  >
  /** The own website's pages in the knowledge base, most important first. */
  loadCrawledPages?: (
    accountId: string
  ) => Promise<Array<{ url: string; title: string; description: string | null }>>
}

const bareHostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./i, '').toLowerCase()
  } catch {
    return null
  }
}

const quietly = async <T>(work: () => Promise<T>, fallback: T): Promise<T> => {
  try {
    return await work()
  } catch (error) {
    console.warn('Reading the site for internal links failed:', error)
    return fallback
  }
}

/** The sitemap's pages; for an index, the pages sitemap (else the posts one, else the first). */
async function sitemapUrls(
  deps: LinkGatherDeps,
  origin: string,
  signal: AbortSignal
): Promise<string[]> {
  const top = await deps.fetchText(`${origin}/sitemap.xml`, signal)
  if (!top) return []
  const parsed = parseSitemap(top.text)
  if (parsed.urls.length > 0) return parsed.urls.slice(0, MAX_SITEMAP_URLS)
  const child =
    parsed.sitemaps.find(url => /page/i.test(url)) ??
    parsed.sitemaps.find(url => /post/i.test(url)) ??
    parsed.sitemaps[0]
  if (!child) return []
  const nested = await deps.fetchText(child, signal)
  return nested ? parseSitemap(nested.text).urls.slice(0, MAX_SITEMAP_URLS) : []
}

export async function gatherLinkCandidatesWith(
  deps: LinkGatherDeps,
  ctx: Pick<GenerationContext, 'account' | 'offerings' | 'knowledgeDocs'>,
  input: { blogId: string; timeoutMs?: number }
): Promise<{ candidates: LinkCandidate[]; related: RelatedDraft[] }> {
  const signal = AbortSignal.timeout(input.timeoutMs ?? LINK_CANDIDATES_TIMEOUT_MS)
  const website = ctx.account.websiteUrl?.trim() || null
  let origin: string | null = null
  if (website) {
    try {
      origin = new URL(/^https?:\/\//i.test(website) ? website : `https://${website}`)
        .origin
    } catch {
      origin = null
    }
  }
  // A crawled own website stands in for the live homepage and sitemap.
  const site = origin ? bareHostOf(origin) : null
  const crawled =
    site && deps.loadCrawledPages
      ? (await quietly(() => deps.loadCrawledPages!(ctx.account.id), [])).filter(
          page => bareHostOf(page.url) === site
        )
      : []
  const live = origin && crawled.length === 0 ? origin : null
  const [home, sitemap, blogs] = await Promise.all([
    live ? quietly(() => deps.fetchText(`${live}/`, signal), null) : null,
    live ? quietly(() => sitemapUrls(deps, live, signal), []) : [],
    quietly(() => deps.loadBlogs(ctx.account.id), [])
  ])
  return buildLinkCandidates({
    website: origin,
    homeLinks: home ? extractSiteLinks(home.text, home.url) : [],
    sitemapUrls: sitemap,
    crawledPages: crawled,
    offerings: ctx.offerings.map(o => ({
      name: o.name,
      url: o.url ?? null,
      description: o.description ?? null
    })),
    knowledgeDocs: ctx.knowledgeDocs.map(d => ({
      title: d.title,
      sourceUrl: d.sourceUrl ?? null
    })),
    blogs,
    currentBlogId: input.blogId
  })
}

const DEFAULT_DEPS: LinkGatherDeps = {
  fetchText: async (url, signal) => {
    const response = await fetch(url, {
      redirect: 'follow',
      signal,
      headers: BROWSER_HEADERS
    })
    if (!response.ok) return null
    const text = (await response.text()).slice(0, MAX_TEXT_CHARS)
    return { url: response.url || url, text }
  },
  loadBlogs: accountId =>
    db
      .select({
        id: blogsTable.id,
        title: blogsTable.title,
        status: blogsTable.status,
        publishedUrl: blogsTable.publishedUrl
      })
      .from(blogsTable)
      .where(eq(blogsTable.accountId, accountId))
      .limit(200),
  loadCrawledPages: async accountId => {
    const rows = await db
      .select({
        url: knowledgeDocumentsTable.canonicalUrl,
        title: knowledgeDocumentsTable.title,
        description: knowledgeDocumentsTable.summary
      })
      .from(knowledgeDocumentsTable)
      .innerJoin(knowledgeSourcesTable, eq(knowledgeSourcesTable.id, knowledgeDocumentsTable.sourceId))
      .where(
        and(
          eq(knowledgeDocumentsTable.accountId, accountId),
          eq(knowledgeDocumentsTable.status, 'active'),
          eq(knowledgeSourcesTable.kind, 'website'),
          eq(knowledgeSourcesTable.isOwn, true)
        )
      )
      .orderBy(desc(knowledgeDocumentsTable.priority), desc(knowledgeDocumentsTable.changedAt))
      .limit(150)
    return rows.flatMap(r => (r.url ? [{ url: r.url, title: r.title, description: r.description }] : []))
  }
}

export function gatherLinkCandidates(
  ctx: GenerationContext,
  input: { blogId: string; timeoutMs?: number }
): Promise<{ candidates: LinkCandidate[]; related: RelatedDraft[] }> {
  return gatherLinkCandidatesWith(DEFAULT_DEPS, ctx, input)
}
