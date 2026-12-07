import { db } from '@/db'
import {
  documentChunksTable,
  knowledgeDocumentsTable,
  type KnowledgeDocument
} from '@/db/schema'
import { indexDocument } from '@/lib/knowledge/index/index-document'
import { scopeForRow } from '@/lib/knowledge/scope'
import { searchKnowledge, type KnowledgeHit, type SearchPurpose } from '@/lib/knowledge/search/search'
import { and, eq, inArray } from 'drizzle-orm'
import type { GenerationContext } from './context'
import type { embedValues } from './embed'
import { buildRetrievalQueries } from './pipeline/grounding-corpus'

/**
 * The generation pipeline's way into the knowledge base. Thin wrappers over
 * src/lib/knowledge (docs/KNOWLEDGE_BASE_RAG.md §8): retrieval is
 * searchKnowledge (hybrid keyword and vector search), indexing is
 * indexDocument (heading-aware chunks, vectors reused by chunk hash).
 */

const MAX_BACKFILL_PER_RUN = 10

export interface KnowledgePassage {
  documentId: string
  content: string
  /** Cosine similarity to the closest query, or the fused score for a keyword-only hit. */
  similarity: number
  title?: string
  url?: string | null
  headingPath?: string | null
  /** Saved claims whose quote lies inside the passage. */
  claims?: Array<{ claim: string; quote: string }>
  changedAt?: string | null
}

type IndexableDocument = Pick<KnowledgeDocument, 'id' | 'accountId' | 'title' | 'content'> &
  Partial<Pick<KnowledgeDocument, 'sourceId' | 'summary' | 'pageType' | 'publishedAt' | 'modifiedAt'>>

/** A document to retrieve from: its text is loaded only if it must be indexed. */
type RetrievableDocument = Pick<KnowledgeDocument, 'id'>

/** Indexes a document (chunks and vectors); returns its chunk count. */
export async function indexKnowledgeDocument(doc: IndexableDocument): Promise<number> {
  let sourceId = doc.sourceId
  if (!sourceId) {
    const [row] = await db
      .select({ sourceId: knowledgeDocumentsTable.sourceId })
      .from(knowledgeDocumentsTable)
      .where(eq(knowledgeDocumentsTable.id, doc.id))
      .limit(1)
    sourceId = row?.sourceId
  }
  if (!sourceId) return 0
  const result = await indexDocument({
    id: doc.id,
    accountId: doc.accountId,
    sourceId,
    title: doc.title,
    content: doc.content,
    summary: doc.summary ?? null,
    pageType: doc.pageType ?? null,
    docDate: doc.modifiedAt ?? doc.publishedAt ?? null
  })
  return result.chunks
}

/** Indexes active documents that have no chunks at all yet, a few per run. */
export async function backfillMissingChunks(
  docs: RetrievableDocument[],
  maxBackfill = MAX_BACKFILL_PER_RUN
): Promise<void> {
  if (docs.length === 0) return
  const indexed = await db
    .selectDistinct({ documentId: documentChunksTable.documentId })
    .from(documentChunksTable)
    .where(inArray(documentChunksTable.documentId, docs.map(d => d.id)))
  const indexedIds = new Set(indexed.map(row => row.documentId))
  const missingIds = docs
    .filter(d => !indexedIds.has(d.id))
    .slice(0, maxBackfill)
    .map(d => d.id)
  if (missingIds.length === 0) return

  const missing = await db
    .select({
      id: knowledgeDocumentsTable.id,
      accountId: knowledgeDocumentsTable.accountId,
      sourceId: knowledgeDocumentsTable.sourceId,
      title: knowledgeDocumentsTable.title,
      content: knowledgeDocumentsTable.content,
      summary: knowledgeDocumentsTable.summary,
      pageType: knowledgeDocumentsTable.pageType,
      publishedAt: knowledgeDocumentsTable.publishedAt,
      modifiedAt: knowledgeDocumentsTable.modifiedAt
    })
    .from(knowledgeDocumentsTable)
    .where(
      and(
        inArray(knowledgeDocumentsTable.id, missingIds),
        eq(knowledgeDocumentsTable.status, 'active')
      )
    )

  for (const doc of missing) {
    if (!doc.content.trim()) continue
    try {
      await indexKnowledgeDocument(doc)
    } catch (err) {
      console.warn(`Could not index knowledge document ${doc.id}:`, err)
    }
  }
}

function toPassage(hit: KnowledgeHit): KnowledgePassage {
  return {
    documentId: hit.documentId,
    content: hit.content,
    similarity: hit.similarity ?? hit.score,
    title: hit.title,
    url: hit.url,
    headingPath: hit.headingPath,
    claims: hit.claims,
    changedAt: hit.changedAt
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
    purpose?: SearchPurpose
  } = {}
): Promise<KnowledgePassage[]> {
  const queries =
    options.queries?.map(q => q.trim()).filter(Boolean) ?? buildRetrievalQueries(ctx)
  if (docs.length === 0 || queries.length === 0) return []

  // Two passages for each goal, between 6 and 12 in all.
  const limit = options.limit ?? Math.min(12, Math.max(6, queries.length * 2))
  try {
    await backfillMissingChunks(docs)
    const hits = await searchKnowledge(scopeForRow({ accountId: ctx.account.id }), {
      queries,
      purpose: options.purpose ?? 'ideation',
      filters: { documentIds: docs.map(d => d.id) },
      limit,
      minSimilarity: options.minSimilarity,
      embed: options.embed
    })
    return hits.map(toPassage)
  } catch (err) {
    console.warn('Knowledge retrieval failed, continuing without passages:', err)
    return []
  }
}
