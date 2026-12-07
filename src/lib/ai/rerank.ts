import 'server-only'

import type { RerankModelHandle } from '@/lib/ai'
import { rerank } from 'ai'
import { assertWithinAiSpendLimit, recordAiSpend } from './spend'
import { readRerankUsage } from './usage'

/**
 * The one way to rerank, built like embedValues: checks the spending limit
 * first (throwing AiSpendLimitError), then records what the request cost in
 * the usage ledger under stage 'rerank'. Returns the documents' indexes,
 * best first, with the model's relevance scores.
 */
export async function rerankValues(
  handle: RerankModelHandle,
  query: string,
  documents: string[],
  options: { topN?: number; abortSignal?: AbortSignal } = {}
): Promise<Array<{ index: number; score: number }>> {
  if (documents.length === 0) return []
  await assertWithinAiSpendLimit()
  const result = await rerank({
    model: handle.model,
    query,
    documents,
    ...(options.topN ? { topN: options.topN } : {}),
    ...(options.abortSignal ? { abortSignal: options.abortSignal } : {}),
    maxRetries: 1
  })
  await recordAiSpend({
    stage: 'rerank',
    modelId: handle.modelId,
    usage: readRerankUsage(result, handle.modelId, { query, documents })
  })
  return result.ranking.map(r => ({ index: r.originalIndex, score: r.score }))
}
