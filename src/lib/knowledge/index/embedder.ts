import 'server-only'

import { getEmbeddingModel } from '@/lib/ai'
import { embedValues } from '@/lib/ai/embed'

/**
 * What the knowledge base embeds with: the model's id (kept on each chunk,
 * so a model change re-embeds) and a function that embeds texts. The
 * default is the configured embedding model through embedValues, charged to
 * the caller's withAiSpend scope; tests pass their own so nothing is sent
 * to a provider.
 */
export interface KnowledgeEmbedder {
  modelId: string
  embed(
    values: string[],
    options?: { abortSignal?: AbortSignal; maxParallelCalls?: number }
  ): Promise<number[][]>
}

/** The configured model, or null when there is none (keyword search only). */
export function knowledgeEmbedder(
  embed: typeof embedValues = embedValues
): KnowledgeEmbedder | null {
  const handle = getEmbeddingModel()
  if (!handle) return null
  return {
    modelId: handle.modelId,
    embed: (values, options = {}) => embed(handle, values, options)
  }
}

/** An option's embedder: undefined means the configured one, null means none. */
export const resolveEmbedder = (given: KnowledgeEmbedder | null | undefined) =>
  given === undefined ? knowledgeEmbedder() : given
