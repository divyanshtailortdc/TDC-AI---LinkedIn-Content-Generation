import { createHash } from 'node:crypto'

/**
 * Lines repeated across a site's pages (menus the main-content reader did
 * not catch, footers, newsletter boxes, banners). A line on at least 40% of
 * a sample of the site's pages is boilerplate and is removed from every
 * page before chunking; the source keeps the lines' hashes
 * (crawl_state.boilerplate). Headings are never removed, only body lines:
 * a section left empty is dropped by the chunker anyway.
 */

const normalize = (line: string) =>
  line.replace(/\s+/g, ' ').trim().toLowerCase()

/** A short hash of a line, ignoring case and spacing. */
export function lineHash(line: string): string {
  return createHash('sha1').update(normalize(line)).digest('hex').slice(0, 16)
}

const isHeading = (line: string) => /^#{1,6}\s/.test(line.trim())

/**
 * Hashes of body lines found on at least `minShare` of the pages, and on
 * at least `minPages` of them. Fewer than three pages tell nothing.
 */
export function findBoilerplate(
  pages: string[],
  minShare = 0.4,
  minPages = 3
): string[] {
  if (pages.length < 3) return []
  const counts = new Map<string, number>()
  for (const page of pages) {
    const seen = new Set<string>()
    for (const line of page.split('\n')) {
      if (!normalize(line) || isHeading(line)) continue
      const hash = lineHash(line)
      if (seen.has(hash)) continue
      seen.add(hash)
      counts.set(hash, (counts.get(hash) ?? 0) + 1)
    }
  }
  const needed = Math.max(minPages, Math.ceil(pages.length * minShare))
  return [...counts.entries()]
    .filter(([, n]) => n >= needed)
    .map(([hash]) => hash)
    .slice(0, 500)
}

/** The page without its boilerplate lines; blank lines collapsed. */
export function removeBoilerplate(
  markdown: string,
  hashes: readonly string[] | Set<string>
): string {
  const set = hashes instanceof Set ? hashes : new Set(hashes)
  if (set.size === 0) return markdown
  return markdown
    .split('\n')
    .filter(
      line => isHeading(line) || !normalize(line) || !set.has(lineHash(line))
    )
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
