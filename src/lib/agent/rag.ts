import 'server-only'

import { db } from '@/db'
import { documentChunksTable, knowledgeDocumentsTable } from '@/db/schema'
import { getEmbeddingModel } from '@/lib/ai'
import { embedValues } from '@/lib/ai/embed'
import { backfillMissingChunks } from '@/lib/ai/embeddings'
import { isOldNews } from '@/lib/intel/settings'
import { and, asc, cosineDistance, desc, eq, inArray, sql } from 'drizzle-orm'
import { fuseHybridRankings, type RankedChunkCandidate } from './rag-rank'

const EMBED_TIMEOUT_MS = 20_000
const MIN_VECTOR_SIMILARITY = 0.35
const CANDIDATE_LIMIT = 12
const DEFAULT_RESULT_LIMIT = 6
const CACHE_TTL_MS = 5 * 60_000
const CACHE_MAX_ENTRIES = 200

type CachedEmbedding = { vector: number[]; expiresAt: number }
const queryEmbeddingCache = new Map<string, CachedEmbedding>()

async function embedQueryCached(query: string): Promise<{
  modelId: string
  vector: number[]
} | null> {
  const handle = getEmbeddingModel()
  if (!handle) return null

  const normalized = query.trim().toLowerCase()
  const key = `${handle.modelId}\n${normalized}`
  const now = Date.now()
  const cached = queryEmbeddingCache.get(key)
  if (cached && cached.expiresAt > now) {
    return { modelId: handle.modelId, vector: cached.vector }
  }

  const [vector] = await embedValues(handle, [query.trim()], {
    abortSignal: AbortSignal.timeout(EMBED_TIMEOUT_MS)
  })
  if (!vector) return null

  if (queryEmbeddingCache.size >= CACHE_MAX_ENTRIES) {
    const oldestKey = queryEmbeddingCache.keys().next().value
    if (oldestKey) queryEmbeddingCache.delete(oldestKey)
  }
  queryEmbeddingCache.set(key, { vector, expiresAt: now + CACHE_TTL_MS })
  return { modelId: handle.modelId, vector }
}

export interface KnowledgeSearchPassage {
  documentId: string
  title: string
  sourceUrl: string | null
  content: string
  score: number
  matchingClaims: Array<{ claim: string; quote: string }>
}

export interface KnowledgeSearchResponse {
  mode: 'empty' | 'hybrid' | 'lexical' | 'vector'
  docCount: number
  passages: KnowledgeSearchPassage[]
}

/**
 * Identity-scoped hybrid retrieval over `document_chunks` combining pgvector
 * HNSW cosine search and PostgreSQL `tsvector` lexical search via Reciprocal
 * Rank Fusion. Short-circuits at 0 AI cost when the identity has no documents.
 */
export async function searchIdentityKnowledgeBase(
  accountId: string,
  query: string,
  options: { limit?: number } = {}
): Promise<KnowledgeSearchResponse> {
  const cleanQuery = query.trim()
  const docs = await db
    .select({
      id: knowledgeDocumentsTable.id,
      title: knowledgeDocumentsTable.title,
      sourceType: knowledgeDocumentsTable.sourceType,
      sourceUrl: knowledgeDocumentsTable.sourceUrl,
      summary: knowledgeDocumentsTable.summary,
      keyClaims: knowledgeDocumentsTable.keyClaims,
      publishedAt: knowledgeDocumentsTable.publishedAt,
      createdAt: knowledgeDocumentsTable.createdAt
    })
    .from(knowledgeDocumentsTable)
    .where(eq(knowledgeDocumentsTable.accountId, accountId))

  const activeDocs = docs.filter(doc => !isOldNews(doc))
  if (activeDocs.length === 0 || !cleanQuery) {
    return { mode: 'empty', docCount: activeDocs.length, passages: [] }
  }

  const docIds = activeDocs.map(d => d.id)
  const docMap = new Map(activeDocs.map(d => [d.id, d]))
  const limit = Math.min(Math.max(options.limit ?? DEFAULT_RESULT_LIMIT, 1), 10)

  const handle = getEmbeddingModel()
  if (handle) {
    await backfillMissingChunks(activeDocs, handle.modelId, 5).catch(err =>
      console.warn('Knowledge backfill skipped in agent RAG:', err)
    )
  }

  const lexicalPromise = (async (): Promise<RankedChunkCandidate[]> => {
    const tsQuery = sql`websearch_to_tsquery('simple', ${cleanQuery})`
    const rankExpr = sql<number>`ts_rank_cd(${documentChunksTable.searchVector}, ${tsQuery})`.mapWith(
      Number
    )
    const rows = await db
      .select({
        id: documentChunksTable.id,
        documentId: documentChunksTable.documentId,
        content: documentChunksTable.content,
        score: rankExpr
      })
      .from(documentChunksTable)
      .where(
        and(
          eq(documentChunksTable.accountId, accountId),
          inArray(documentChunksTable.documentId, docIds),
          sql`${documentChunksTable.searchVector} @@ ${tsQuery}`
        )
      )
      .orderBy(desc(rankExpr))
      .limit(CANDIDATE_LIMIT)
    return rows
  })().catch(err => {
    console.warn('Lexical knowledge search failed:', err)
    return [] as RankedChunkCandidate[]
  })

  const vectorPromise = (async (): Promise<RankedChunkCandidate[]> => {
    const embedded = await embedQueryCached(cleanQuery)
    if (!embedded) return []
    const distance = cosineDistance(
      documentChunksTable.embedding,
      embedded.vector
    )
    const similarity = sql<number>`1 - (${distance})`.mapWith(Number)
    const rows = await db
      .select({
        id: documentChunksTable.id,
        documentId: documentChunksTable.documentId,
        content: documentChunksTable.content,
        score: similarity
      })
      .from(documentChunksTable)
      .where(
        and(
          eq(documentChunksTable.accountId, accountId),
          inArray(documentChunksTable.documentId, docIds),
          eq(documentChunksTable.embeddingModel, embedded.modelId)
        )
      )
      .orderBy(asc(distance))
      .limit(CANDIDATE_LIMIT)
    return rows.filter(row => row.score >= MIN_VECTOR_SIMILARITY)
  })().catch(err => {
    console.warn('Vector knowledge search failed:', err)
    return [] as RankedChunkCandidate[]
  })

  const [lexicalHits, vectorHits] = await Promise.all([
    lexicalPromise,
    vectorPromise
  ])

  const fused = fuseHybridRankings({
    vectorHits,
    lexicalHits,
    limit,
    maxPerDocument: 2
  })

  const queryTerms = cleanQuery
    .toLowerCase()
    .split(/\s+/)
    .filter(w => w.length >= 3)

  const passages: KnowledgeSearchPassage[] = fused.map(item => {
    const doc = docMap.get(item.documentId)
    const claims = (doc?.keyClaims ?? [])
      .filter(c => {
        if (queryTerms.length === 0) return true
        const hay = `${c.claim} ${c.quote}`.toLowerCase()
        return queryTerms.some(t => hay.includes(t))
      })
      .slice(0, 3)
      .map(c => ({ claim: c.claim, quote: c.quote }))

    return {
      documentId: item.documentId,
      title: doc?.title ?? 'Knowledge document',
      sourceUrl: doc?.sourceUrl ?? null,
      content: item.content.slice(0, 1500),
      score: Number(item.rrfScore.toFixed(4)),
      matchingClaims: claims
    }
  })

  const mode =
    vectorHits.length > 0 && lexicalHits.length > 0
      ? 'hybrid'
      : vectorHits.length > 0
        ? 'vector'
        : 'lexical'

  return {
    mode,
    docCount: activeDocs.length,
    passages
  }
}
