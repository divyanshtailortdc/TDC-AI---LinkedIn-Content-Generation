import type { MediaHashtagInUse } from './schema'

/**
 * What people tag a topic with now, counted from web search results for
 * recent posts on it (their titles and snippets carry the posts' hashtags)
 * and from articles listing a field's popular hashtags. Pure.
 */

/** Most kept: more than a post can use, so the writer can pick the fitting ones. */
export const HASHTAGS_IN_USE_MAX = 15

const TAG = /(?:^|[^\p{L}\p{N}_&/])#([\p{L}][\p{L}\p{N}_]{1,39})/gu

/** Tags that say nothing about a topic, wherever they are seen. */
const NOISE = new Set([
  'video',
  'videos',
  'post',
  'linkedin',
  'instagram',
  'facebook',
  'reels',
  'reel',
  'fyp',
  'foryou',
  'foryoupage',
  'viral',
  'trending',
  'explore',
  'explorepage',
  'like',
  'follow',
  'hiring',
  'success',
  'motivation',
  'inspiration'
])

/** A tag's casing as most results write it, CamelCase preferred on a tie. */
function bestSpelling(spellings: Map<string, number>): string {
  return [...spellings.entries()].sort(
    (a, b) =>
      b[1] - a[1] ||
      Number(/\p{Lu}/u.test(b[0])) - Number(/\p{Lu}/u.test(a[0]))
  )[0]![0]
}

/**
 * The hashtags in these results, by how many results use each, most used
 * first. A tag counts once per result; tags seen in only one result are
 * kept only when too few are seen in two or more.
 */
export function hashtagsInResults(
  results: ReadonlyArray<{ title: string; snippet: string }>
): MediaHashtagInUse[] {
  const uses = new Map<string, number>()
  const spellings = new Map<string, Map<string, number>>()
  for (const result of results) {
    const seen = new Set<string>()
    for (const match of `${result.title} ${result.snippet}`.matchAll(TAG)) {
      const tag = match[1]!.replace(/_+$/, '')
      const key = tag.toLowerCase()
      if (tag.length < 3 || NOISE.has(key) || /^\p{N}+$/u.test(tag)) continue
      const spelled = spellings.get(key) ?? new Map<string, number>()
      spelled.set(tag, (spelled.get(tag) ?? 0) + 1)
      spellings.set(key, spelled)
      if (seen.has(key)) continue
      seen.add(key)
      uses.set(key, (uses.get(key) ?? 0) + 1)
    }
  }
  const ranked = [...uses.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([key, count]) => ({ tag: bestSpelling(spellings.get(key)!), uses: count }))
  const repeated = ranked.filter(t => t.uses >= 2)
  return (repeated.length >= 5 ? repeated : ranked).slice(0, HASHTAGS_IN_USE_MAX)
}
