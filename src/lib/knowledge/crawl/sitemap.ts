/**
 * Sitemaps with each page's <lastmod> (src/lib/blogs/link-candidates.ts's
 * parseSitemap keeps addresses only), and whether a site's lastmod values
 * can be trusted to skip unchanged pages.
 */

export interface SitemapEntry {
  url: string
  lastmod: Date | null
}

const decodeEntities = (text: string) =>
  text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) =>
      String.fromCharCode(Number(code))
    )

const valueOf = (block: string, tag: string) => {
  const raw = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'i').exec(
    block
  )?.[1]
  if (raw === undefined) return null
  return decodeEntities(
    raw.replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, '$1')
  ).trim()
}

function entriesIn(xml: string, element: 'url' | 'sitemap'): SitemapEntry[] {
  const out: SitemapEntry[] = []
  for (const block of xml.matchAll(
    new RegExp(`<${element}\\b[^>]*>([\\s\\S]*?)</${element}>`, 'gi')
  )) {
    const url = valueOf(block[1]!, 'loc')
    if (!url || !/^https?:\/\//i.test(url)) continue
    const lastmodText = valueOf(block[1]!, 'lastmod')
    const lastmod = lastmodText ? new Date(lastmodText) : null
    out.push({
      url,
      lastmod: lastmod && !Number.isNaN(lastmod.getTime()) ? lastmod : null
    })
  }
  return out
}

/** A sitemap's pages, and the sitemaps a sitemap index points to. */
export function parseSitemapEntries(xml: string): {
  urls: SitemapEntry[]
  sitemaps: SitemapEntry[]
} {
  return { urls: entriesIn(xml, 'url'), sitemaps: entriesIn(xml, 'sitemap') }
}

/**
 * Whether lastmod values look like real edit dates: enough of them, not all
 * the same, and not nearly all within the day the sitemap was read (sites
 * that stamp every page with the time the sitemap was built). Untrusted
 * lastmods never skip a page.
 */
export function lastmodsLookReal(entries: SitemapEntry[], now: Date): boolean {
  const dates = entries.map(e => e.lastmod).filter((d): d is Date => d !== null)
  if (dates.length < 3 || dates.length < entries.length * 0.5) return false
  const distinct = new Set(dates.map(d => d.toISOString().slice(0, 10)))
  if (distinct.size < 2) return false
  const recent = dates.filter(
    d => now.getTime() - d.getTime() < 24 * 3_600_000
  ).length
  return recent / dates.length < 0.9
}
