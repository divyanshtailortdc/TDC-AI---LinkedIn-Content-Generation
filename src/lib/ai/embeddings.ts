import { db } from '@/db'
import {
  documentChunksTable,
  EMBEDDING_DIMENSIONS,
  knowledgeDocumentsTable,
  type KnowledgeDocument
} from '@/db/schema'
import { and, asc, cosineDistance, eq, inArray, sql } from 'drizzle-orm'
import { getEmbeddingModel } from '~/lib/ai'
import { chunkText } from './chunking'
import type { GenerationContext } from './context'
import { embedValues } from './embed'
import { buildRetrievalQueries, interleave } from './pipeline/grounding-corpus'

const EMBED_TIMEOUT_MS = 60_000
const MAX_BACKFILL_PER_RUN = 10

export interface KnowledgePassage {
  documentId: string
  content: string
  similarity: number
}

type IndexableDocument = Pick<
  KnowledgeDocument,
  'id' | 'accountId' | 'title' | 'content'
>

/** A document to retrieve from: its text is loaded only if it must be embedded. */
type RetrievableDocument = Pick<KnowledgeDocument, 'id'>
export async function indexKnowledgeDocument(
  doc: IndexableDocument
): Promise<number> {
  const handle = getEmbeddingModel()
  if (!handle) return 0

  const chunks = chunkText(doc.content)
  if (chunks.length === 0) return 0

  const embeddings = await embedValues(
    handle,
    chunks.map(chunk => `${doc.title}\n\n${chunk}`),
    { maxParallelCalls: 2, abortSignal: AbortSignal.timeout(EMBED_TIMEOUT_MS) }
  )

  if (
    embeddings.length !== chunks.length ||
    embeddings.some(e => e.length !== EMBEDDING_DIMENSIONS)
  ) {
    throw new Error(
      `Embedding model ${handle.modelId} returned vectors that do not match ${chunks.length} chunks of ${EMBEDDING_DIMENSIONS} dimensions`
    )
  }

  await db.transaction(async tx => {
    await tx
      .delete(documentChunksTable)
      .where(eq(documentChunksTable.documentId, doc.id))
    await tx.insert(documentChunksTable).values(
      chunks.map((content, chunkIndex) => ({
        documentId: doc.id,
        accountId: doc.accountId,
        chunkIndex,
        content,
        embedding: embeddings[chunkIndex]!,
        embeddingModel: handle.modelId
      }))
    )
  })

  return chunks.length
}

export async function backfillMissingChunks(
  docs: RetrievableDocument[],
  modelId: string,
  maxBackfill = MAX_BACKFILL_PER_RUN
): Promise<void> {
  if (docs.length === 0) return
  const indexed = await db
    .selectDistinct({ documentId: documentChunksTable.documentId })
    .from(documentChunksTable)
    .where(
      and(
        inArray(
          documentChunksTable.documentId,
          docs.map(d => d.id)
        ),
        eq(documentChunksTable.embeddingModel, modelId)
      )
    )
  const indexedIds = new Set(indexed.map(row => row.documentId))
  const missingIds = docs
    .filter(d => !indexedIds.has(d.id))
    .slice(0, maxBackfill)
    .map(d => d.id)
  if (missingIds.length === 0) return

  // The text only for the documents being embedded.
  const missing = await db
    .select({
      id: knowledgeDocumentsTable.id,
      accountId: knowledgeDocumentsTable.accountId,
      title: knowledgeDocumentsTable.title,
      content: knowledgeDocumentsTable.content
    })
    .from(knowledgeDocumentsTable)
    .where(inArray(knowledgeDocumentsTable.id, missingIds))

  for (const doc of missing) {
    try {
      await indexKnowledgeDocument(doc)
    } catch (err) {
      console.warn(`Could not embed knowledge document ${doc.id}:`, err)
    }
  }
}

export async function retrieveKnowledgePassages(
  ctx: GenerationContext,
  docs: RetrievableDocument[],
  options: {
    limit?: number
    minSimilarity?: number
    /** What to look for; the goals' texts (buildRetrievalQueries) when absent. */
    queries?: string[]
    /** How the queries are embedded; a run shares one (sharedEmbedder). */
    embed?: typeof embedValues
  } = {}
): Promise<KnowledgePassage[]> {
  const handle = getEmbeddingModel()
  const queries =
    options.queries?.map(q => q.trim()).filter(Boolean) ?? buildRetrievalQueries(ctx)
  if (!handle || docs.length === 0 || queries.length === 0) return []

  // Two passages for each goal, between 6 and 12 in all.
  const limit = options.limit ?? Math.min(12, Math.max(6, queries.length * 2))
  const minSimilarity = options.minSimilarity ?? 0.35

  try {
    await backfillMissingChunks(docs, handle.modelId)

    const embeddings = await (options.embed ?? embedValues)(handle, queries, {
      abortSignal: AbortSignal.timeout(EMBED_TIMEOUT_MS)
    })

    const perGoal = await Promise.all(
      embeddings.map(embedding => {
        const distance = cosineDistance(documentChunksTable.embedding, embedding)
        return db
          .select({
            id: documentChunksTable.id,
            documentId: documentChunksTable.documentId,
            content: documentChunksTable.content,
            similarity: sql<number>`1 - (${distance})`.mapWith(Number)
          })
          .from(documentChunksTable)
          .where(
            and(
              eq(documentChunksTable.accountId, ctx.account.id),
              inArray(
                documentChunksTable.documentId,
                docs.map(d => d.id)
              ),
              eq(documentChunksTable.embeddingModel, handle.modelId)
            )
          )
          .orderBy(asc(distance))
          .limit(limit)
      })
    )

    // Each goal's best passages in turn, so one goal cannot crowd out another;
    // a passage two goals found is kept once.
    const seen = new Set<string>()
    const passages: KnowledgePassage[] = []
    for (const row of interleave(perGoal)) {
      if (row.similarity < minSimilarity || seen.has(row.id)) continue
      seen.add(row.id)
      passages.push({ 
        documentId: row.documentId,
        content: row.content,
        similarity: row.similarity
      })
    }
    return passages.slice(0, limit)
  } catch (err) {
    console.warn(
      'Knowledge retrieval failed, continuing without passages:',
      err
    )
    return []
  }
}
