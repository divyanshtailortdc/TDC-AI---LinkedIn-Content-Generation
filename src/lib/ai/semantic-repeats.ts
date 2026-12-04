import { cosineSimilarity } from 'ai'

/**
 * Ideas that repeat an earlier one in other words. A model asked for fresh
 * ideas rewords an old one ("The delivery fee shows up like a plot twist",
 * then "…like an uninvited guest"): the word-overlap check (../novelty) scores
 * such a pair at 0.05, far under its 0.35 bar. Compared by meaning
 * (embeddings of title and thesis) the pair scores 0.88, while the closest
 * genuinely different ideas of the same account score 0.75 at most; the bar
 * sits between them. Measured on a real account's 28 ideas (2026-11-13).
 *
 * No `server-only` import, and the AI client is loaded only when used, so
 * tests can run the pure part.
 */

/** At or above this cosine similarity two ideas are the same idea. */
export const REPEAT_SIMILARITY = 0.82

const EMBED_TIMEOUT_MS = 30_000

/** What is compared: the idea's title and its thesis. */
export const ideaMeaningText = (idea: {
  title?: string | null
  thesis?: string | null
}) => [idea.title, idea.thesis].filter(Boolean).join('. ')

export type RepeatOf =
  | { kind: 'earlier'; index: number; similarity: number }
  | { kind: 'batch'; index: number; similarity: number }

/**
 * For each candidate (in order of priority, best first), what it repeats:
 * an earlier idea, or a better candidate already kept from this batch; null
 * when it is new. Pure.
 */
export function findRepeats(
  candidates: number[][],
  earlier: number[][],
  threshold = REPEAT_SIMILARITY
): Array<RepeatOf | null> {
  const kept: number[] = []
  return candidates.map((vector, i) => {
    let best: RepeatOf | null = null
    for (let index = 0; index < earlier.length; index++) {
      const similarity = cosineSimilarity(vector, earlier[index]!)
      if (
        similarity >= threshold &&
        (best === null || similarity > best.similarity)
      ) {
        best = { kind: 'earlier', index, similarity }
      }
    }
    for (const index of kept) {
      const similarity = cosineSimilarity(vector, candidates[index]!)
      if (
        similarity >= threshold &&
        (best === null || similarity > best.similarity)
      ) {
        best = { kind: 'batch', index, similarity }
      }
    }
    if (best === null) kept.push(i)
    return best
  })
}

/** For each candidate, its closest earlier idea by meaning; null when there are none. */
export function closestEarlier(
  candidates: number[][],
  earlier: number[][]
): Array<{ index: number; similarity: number } | null> {
  return candidates.map(vector => {
    let best: { index: number; similarity: number } | null = null
    for (let index = 0; index < earlier.length; index++) {
      const similarity = cosineSimilarity(vector, earlier[index]!)
      if (best === null || similarity > best.similarity) best = { index, similarity }
    }
    return best
  })
}

/**
 * Drops the ideas that repeat an earlier idea, or a better idea of the same
 * batch, in other words. Each idea kept comes with the earlier idea closest
 * to it in meaning, so its originality can say how close. `priority` orders the batch (higher kept first).
 * Without an embedding model, or when the call fails, nothing is dropped:
 * the check is a backstop and never costs a run its ideas.
 */
/** Meaning vectors by text, embedded ahead of the check (embedAhead). */
export type VectorsAhead = Promise<Map<string, number[]>>

/**
 * Embeds texts now, for a check made later (dropSemanticRepeats' `ahead`):
 * ideation embeds its ideas and the earlier ones while goal review runs,
 * rather than after it. Never rejects; what is missing is embedded then.
 */
export function embedAhead(
  texts: string[],
  abortSignal?: AbortSignal
): VectorsAhead {
  return (async () => {
    const unique = [...new Set(texts)]
    const { getEmbeddingModel } = await import('~/lib/ai')
    const handle = getEmbeddingModel()
    if (!handle || unique.length === 0) return new Map<string, number[]>()
    const { embedValues } = await import('./embed')
    const timeout = AbortSignal.timeout(EMBED_TIMEOUT_MS)
    const vectors = await embedValues(handle, unique, {
      abortSignal: abortSignal ? AbortSignal.any([timeout, abortSignal]) : timeout
    })
    return new Map(unique.map((text, i) => [text, vectors[i]!]))
  })().catch(() => new Map<string, number[]>())
}

export async function dropSemanticRepeats<
  T extends { title: string; thesis?: string | null; goalId?: string | null }
>(
  ideas: T[],
  earlier: Array<{ title: string; thesis?: string | null }>,
  options: {
    priority?: (idea: T) => number
    abortSignal?: AbortSignal
    /** Vectors embedded earlier (embedAhead); only the others are embedded. */
    ahead?: VectorsAhead
  } = {}
): Promise<{
  kept: T[]
  dropped: Array<{ title: string; reason: string; goalId?: string }>
  /** Per kept idea, in the same order: the closest earlier idea; null when unknown. */
  closest: Array<{ title: string; similarity: number } | null>
}> {
  const none = () => ideas.map(() => null)
  if (ideas.length === 0) return { kept: ideas, dropped: [], closest: [] }
  const { getEmbeddingModel } = await import('~/lib/ai')
  const handle = getEmbeddingModel()
  if (!handle) return { kept: ideas, dropped: [], closest: none() }

  const priority = options.priority ?? (() => 0)
  const order = ideas
    .map((_, i) => i)
    .sort((a, b) => priority(ideas[b]!) - priority(ideas[a]!))
  try {
    const timeout = AbortSignal.timeout(EMBED_TIMEOUT_MS)
    const { embedValues } = await import('./embed')
    const texts = [
      ...order.map(i => ideaMeaningText(ideas[i]!)),
      ...earlier.map(ideaMeaningText)
    ]
    // The same text has the same vector, so what was embedded ahead is used
    // and only the rest is sent.
    const known = options.ahead ? await options.ahead : new Map<string, number[]>()
    const missing = [...new Set(texts.filter(text => !known.has(text)))]
    const fresh = missing.length
      ? await embedValues(handle, missing, {
          abortSignal: options.abortSignal
            ? AbortSignal.any([timeout, options.abortSignal])
            : timeout
        })
      : []
    const byText = new Map(known)
    missing.forEach((text, i) => byText.set(text, fresh[i]!))
    const embeddings = texts.map(text => byText.get(text)!)
    const repeats = findRepeats(
      embeddings.slice(0, order.length),
      embeddings.slice(order.length)
    )
    const nearest = closestEarlier(
      embeddings.slice(0, order.length),
      embeddings.slice(order.length)
    )
    // By the idea's own index, not its rank.
    const closestOf = new Map<number, { title: string; similarity: number }>()
    nearest.forEach((near, rank) => {
      if (near) {
        closestOf.set(order[rank]!, {
          title: earlier[near.index]!.title,
          similarity: near.similarity
        })
      }
    })

    const dropped = new Map<number, string>()
    repeats.forEach((repeat, rank) => {
      if (!repeat) return
      const of =
        repeat.kind === 'earlier'
          ? `"${earlier[repeat.index]!.title}" from an earlier run`
          : `"${ideas[order[repeat.index]!]!.title}" in this batch`
      dropped.set(
        order[rank]!,
        `Repeats ${of} in other words (${Math.round(repeat.similarity * 100)}% alike in meaning).`
      )
    })
    const keptIndexes = ideas.map((_, i) => i).filter(i => !dropped.has(i))
    return {
      kept: keptIndexes.map(i => ideas[i]!),
      closest: keptIndexes.map(i => closestOf.get(i) ?? null),
      dropped: [...dropped.entries()].map(([i, reason]) => ({
        title: ideas[i]!.title,
        reason,
        ...(ideas[i]!.goalId ? { goalId: ideas[i]!.goalId! } : {})
      }))
    }
  } catch (err) {
    if (options.abortSignal?.aborted) throw err
    console.warn(
      'The repeat check by meaning could not run; no idea was dropped by it:',
      err
    )
    return { kept: ideas, dropped: [], closest: none() }
  }
}
