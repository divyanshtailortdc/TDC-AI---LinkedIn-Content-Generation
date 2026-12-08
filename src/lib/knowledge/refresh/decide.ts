import { createHash } from 'node:crypto'
import { keepVerifiableClaims } from '../../ai/skills/knowledge-extraction/guard'
import { LOW_VALUE_PAGE_TYPES, type PageType } from '../types'

/**
 * The knowledge pass's pure decisions (docs/KNOWLEDGE_BASE_RAG.md §5.3–5.5):
 * when a page or source is next read, how long to wait after a failure, and
 * whether a changed page needs its summary and claims written again.
 */

const DAY_MS = 86_400_000

/**
 * When an unchanged page is next read: the source's interval, stretched by
 * the refreshes in a row that found no change, up to four times. Null when
 * the source refreshes only by hand.
 */
export function nextPageRefresh(
  now: Date,
  refreshDays: number,
  unchangedStreak: number
): Date | null {
  if (refreshDays <= 0) return null
  const factor = Math.min(4, 1 + Math.max(0, unchangedStreak) / 2)
  return new Date(now.getTime() + refreshDays * factor * DAY_MS)
}

/** Up to six hours, the same for a source every time, so sites do not all refresh at once. */
export function sourceJitterMs(sourceId: string): number {
  const n = parseInt(
    createHash('sha1').update(sourceId).digest('hex').slice(0, 8),
    16
  )
  return n % (6 * 3_600_000)
}

/** When a source is next discovered again, or null for manual-only sources. */
export function nextSourceRefresh(
  finishedAt: Date,
  refreshDays: number,
  sourceId: string
): Date | null {
  if (refreshDays <= 0) return null
  return new Date(
    finishedAt.getTime() + refreshDays * DAY_MS + sourceJitterMs(sourceId)
  )
}

/** Wait before reading a page again after its `attempts`-th failure in a row. */
export function pageRetryDelayMs(attempts: number): number {
  return attempts <= 1
    ? 10 * 60_000
    : attempts === 2
      ? 60 * 60_000
      : 6 * 60 * 60_000
}

/** Wait before discovering a source again after its `failures`-th failed crawl in a row. */
export function sourceRetryDelayMs(failures: number): number {
  return Math.min(24, 2 ** Math.max(0, failures - 1)) * 3_600_000
}

export type ExtractionDecision =
  | {
      action: 'keep'
      claims: Array<{ claim: string; quote: string; confidence?: number }>
    }
  | { action: 'heuristic' }
  | { action: 'extract' }

/**
 * Whether a changed page's summary and claims are written again:
 * - low-value pages (legal, careers, contact) get a summary written without
 *   AI;
 * - a page whose new chunks are under 15% of its chunks, and whose saved
 *   claims' quotes are all still in its text, keeps them (re-checked
 *   against the new text);
 * - otherwise the AI reads it again.
 */
export function decideExtraction(input: {
  pageType: PageType | null
  content: string
  previous: {
    summary: string | null
    claims: Array<{ claim: string; quote: string; confidence?: number }>
    chunkHashes: string[]
  } | null
  nextChunkHashes: string[]
}): ExtractionDecision {
  if (input.pageType && LOW_VALUE_PAGE_TYPES.includes(input.pageType)) {
    return { action: 'heuristic' }
  }
  const previous = input.previous
  if (!previous?.summary || input.nextChunkHashes.length === 0)
    return { action: 'extract' }
  const known = new Set(previous.chunkHashes)
  const fresh = input.nextChunkHashes.filter(h => !known.has(h)).length
  if (fresh / input.nextChunkHashes.length >= 0.15) return { action: 'extract' }
  const kept = keepVerifiableClaims(previous.claims, input.content)
  if (kept.length < previous.claims.length) return { action: 'extract' }
  return { action: 'keep', claims: kept }
}
