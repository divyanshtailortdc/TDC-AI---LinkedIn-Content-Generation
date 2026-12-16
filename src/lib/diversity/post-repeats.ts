import { cosineSimilarity } from 'ai'

/**
 * A new post that says what an earlier post of another idea already said, in
 * other words. Ideas are checked for this when they are written
 * (~/lib/ai/semantic-repeats); posts can still meet: two ideas told through
 * the same example, a post from uploaded media retelling an earlier one. The
 * check compares meaning (embeddings of the opening and the start of the
 * body), so rewording does not hide a repeat.
 *
 * No `server-only` import, and the AI client is loaded only when used, so
 * tests can run the pure part. It fails open: without an embedding model, or
 * when the call fails, nothing is flagged.
 */

/**
 * At or above this similarity a post repeats an earlier one. Calibrated on
 * the local accounts' 18 posts (debug/learning/post-calibrate.mts and
 * post-pairs.mts, 2026-12-15): six posts of one account made from media, each
 * the same "a customer asks where their order is, a carrier site answers"
 * post in other words, scored 0.77 to 0.88 against each other; one idea's
 * LinkedIn and Instagram versions 0.77; genuinely different posts of one
 * account 0.53 at most (median 0.47). The bar sits between them.
 */
export const POST_REPEAT_SIMILARITY = 0.75

const EMBED_TIMEOUT_MS = 20_000
/** Enough of a body to say what it is about without its call to action. */
const BODY_CHARS = 700

/** What is compared: the opening and the start of the body. */
export function postMeaningText(post: { hook: string; body: string }): string {
  return `${post.hook.trim()}\n${post.body.trim().slice(0, BODY_CHARS)}`.trim()
}

/** Vectors by text, kept across drafts so a run embeds its history once. */
const cache = new Map<string, number[]>()
const CACHE_LIMIT = 600

function remember(text: string, vector: number[]) {
  if (cache.size >= CACHE_LIMIT) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  cache.set(text, vector)
}

/** The closest earlier text to `vector`, by meaning; pure. */
export function closestTo(
  vector: number[],
  earlier: number[][]
): { index: number; similarity: number } | null {
  let best: { index: number; similarity: number } | null = null
  earlier.forEach((other, index) => {
    const similarity = cosineSimilarity(vector, other)
    if (!best || similarity > best.similarity) best = { index, similarity }
  })
  return best
}

/**
 * The earlier post closest in meaning to this one, with how close; null when
 * there are none or meaning could not be measured.
 */
export async function closestEarlierPost(
  post: { hook: string; body: string },
  earlier: Array<{ hook: string; body: string }>,
  abortSignal?: AbortSignal
): Promise<{ hook: string; similarity: number } | null> {
  if (earlier.length === 0 || !post.hook.trim()) return null
  try {
    const { getEmbeddingModel } = await import('~/lib/ai')
    const handle = getEmbeddingModel()
    if (!handle) return null
    const texts = [postMeaningText(post), ...earlier.map(postMeaningText)]
    const missing = [...new Set(texts.filter(t => !cache.has(t)))]
    if (missing.length > 0) {
      const { embedValues } = await import('~/lib/ai/embed')
      const timeout = AbortSignal.timeout(EMBED_TIMEOUT_MS)
      const vectors = await embedValues(handle, missing, {
        abortSignal: abortSignal ? AbortSignal.any([timeout, abortSignal]) : timeout
      })
      missing.forEach((text, i) => remember(text, vectors[i]!))
    }
    const vectors = texts.map(t => cache.get(t)!)
    const best = closestTo(vectors[0]!, vectors.slice(1))
    return best ? { hook: earlier[best.index]!.hook, similarity: best.similarity } : null
  } catch (err) {
    if (abortSignal?.aborted) throw err
    console.warn('The post repeat check by meaning could not run; nothing was flagged:', err)
    return null
  }
}
