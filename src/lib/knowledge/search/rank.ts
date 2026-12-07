import type { PageType } from '../types'

/**
 * Pure ranking for knowledge search (docs/KNOWLEDGE_BASE_RAG.md §8.4):
 * Reciprocal Rank Fusion of the vector and keyword legs, then each query's
 * best in turn, at most two chunks per page, the same paragraph once, and
 * authority and freshness deciding only between near-equal scores.
 * No database or server-only imports, so it can be unit tested.
 */

export const RRF_K = 60

export interface LegHit {
  chunkId: string
}

/** Fused score per chunk: the sum of 1 / (k + rank) over the legs that found it. */
export function fuseRrf(legs: LegHit[][], k = RRF_K): Map<string, number> {
  const scores = new Map<string, number>()
  for (const leg of legs) {
    leg.forEach((hit, index) => {
      scores.set(
        hit.chunkId,
        (scores.get(hit.chunkId) ?? 0) + 1 / (k + index + 1)
      )
    })
  }
  return scores
}

/** Chunk ids by fused score, best first. */
export function rankByRrf(
  legs: LegHit[][],
  k = RRF_K
): Array<{ chunkId: string; score: number }> {
  return [...fuseRrf(legs, k).entries()]
    .map(([chunkId, score]) => ({ chunkId, score }))
    .sort((a, b) => b.score - a.score || a.chunkId.localeCompare(b.chunkId))
}

export interface RankCandidate {
  chunkId: string
  documentId: string
  contentHash: string | null
  score: number
  pageType: PageType | null
  isOwn: boolean
  /** When the page was last read and found as it was (ms since epoch), or null. */
  confirmedAt: number | null
}

/** Own pricing and product pages, then other own pages, then everyone else's. */
export function authority(
  c: Pick<RankCandidate, 'isOwn' | 'pageType'>
): number {
  if (!c.isOwn) return 0
  return c.pageType === 'pricing' || c.pageType === 'product' ? 2 : 1
}

/**
 * Orders one query's candidates: by score, and between scores within
 * `band` (5%) of each other, by authority, then by the most recently
 * confirmed page. Sorting by score first then reordering only inside runs of
 * near-equal scores keeps the order a valid ranking.
 */
export function orderWithTieBreaks<T extends RankCandidate>(
  candidates: T[],
  band = 0.05
): T[] {
  const sorted = [...candidates].sort((a, b) => b.score - a.score)
  const out: T[] = []
  let i = 0
  while (i < sorted.length) {
    const top = sorted[i]!.score
    let j = i + 1
    while (j < sorted.length && top - sorted[j]!.score <= Math.abs(top) * band)
      j++
    const run = sorted
      .slice(i, j)
      .sort(
        (a, b) =>
          authority(b) - authority(a) ||
          (b.confirmedAt ?? 0) - (a.confirmedAt ?? 0) ||
          b.score - a.score
      )
    out.push(...run)
    i = j
  }
  return out
}

/**
 * Each query's best in turn (so one query cannot crowd out another), keeping
 * at most `maxPerDocument` chunks of a page and a repeated paragraph (the
 * same content hash on several pages) once, up to `limit`.
 */
export function pickDiverse<T extends RankCandidate>(
  perQuery: T[][],
  options: { limit: number; maxPerDocument?: number; minScore?: number }
): T[] {
  const maxPerDocument = Math.max(1, options.maxPerDocument ?? 2)
  const minScore = options.minScore ?? Number.NEGATIVE_INFINITY
  const seenChunks = new Set<string>()
  const seenHashes = new Set<string>()
  const perDocument = new Map<string, number>()
  const out: T[] = []
  const queues = perQuery.map(list => list.filter(c => c.score >= minScore))
  const longest = Math.max(0, ...queues.map(q => q.length))
  for (let rank = 0; rank < longest && out.length < options.limit; rank++) {
    for (const queue of queues) {
      const c = queue[rank]
      if (!c || seenChunks.has(c.chunkId)) continue
      if (c.contentHash && seenHashes.has(c.contentHash)) continue
      const used = perDocument.get(c.documentId) ?? 0
      if (used >= maxPerDocument) continue
      seenChunks.add(c.chunkId)
      if (c.contentHash) seenHashes.add(c.contentHash)
      perDocument.set(c.documentId, used + 1)
      out.push(c)
      if (out.length >= options.limit) break
    }
  }
  return out
}
