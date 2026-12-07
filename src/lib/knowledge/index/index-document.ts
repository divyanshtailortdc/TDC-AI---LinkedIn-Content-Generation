import 'server-only'

import { db } from '@/db'
import {
  documentChunksTable,
  EMBEDDING_DIMENSIONS,
  knowledgeDocumentsTable
} from '@/db/schema'
import { AiSpendLimitError } from '@/lib/ai/spend'
import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  sql
} from 'drizzle-orm'
import type { ChunkKind, PageType } from '../types'
import { chunkHash, chunkPage, embeddingInput, estimateTokens } from './chunk'
import { resolveEmbedder, type KnowledgeEmbedder } from './embedder'

/**
 * Turns a document into its chunks (docs/KNOWLEDGE_BASE_RAG.md §5.3 step 4,
 * §6.1): heading-aware chunks plus a summary chunk, each chunk's vector
 * reused when the identity already has a chunk with the same embedding
 * input, only the rest embedded. When embedding fails (no model, spend
 * limit, provider error) the chunks are written without vectors: keyword
 * search finds them at once, and the knowledge pass embeds them later
 * (embedMissingChunks). The old chunks are replaced in one transaction, so a
 * search never sees half of a page's update.
 */

const EMBED_TIMEOUT_MS = 60_000

export interface IndexableDocument {
  id: string
  accountId: string
  sourceId: string
  title: string
  content: string
  summary: string | null
  pageType: PageType | null
  /** The page's published or modified date, for freshness. */
  docDate: Date | null
}

export interface IndexResult {
  chunks: number
  embedded: number
  reused: number
  /** Chunks left without a vector, for the pass to embed later. */
  unembedded: number
  /** Why embedding was skipped, when it was. */
  embeddingError: string | null
  /** The chunks' hashes, in order: the next re-index compares against them. */
  hashes: string[]
}

interface ChunkRow {
  kind: ChunkKind
  headingPath: string | null
  content: string
  tokenCount: number
  input: string
  hash: string
}

const normalize = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase()

/** The rows a document is indexed as, before any vector is attached. */
export function chunkRowsFor(
  doc: Pick<IndexableDocument, 'title' | 'content' | 'summary'>
): ChunkRow[] {
  const rows: ChunkRow[] = chunkPage(doc.content, { title: doc.title }).map(
    chunk => {
      const input = embeddingInput(doc.title, chunk)
      return { ...chunk, input, hash: chunkHash(input) }
    }
  )
  // The summary as a chunk of its own, so broad questions ("what does the
  // company do") match the page; not when it is only the page's opening
  // sentences (the summary written without AI).
  const summary = doc.summary?.trim()
  if (
    summary &&
    rows.length > 1 &&
    !normalize(doc.content).includes(normalize(summary))
  ) {
    const chunk = { headingPath: 'Summary', content: summary }
    const input = embeddingInput(doc.title, chunk)
    rows.push({
      kind: 'summary',
      ...chunk,
      tokenCount: estimateTokens(summary),
      input,
      hash: chunkHash(input)
    })
  }
  return rows
}

/** The identity's saved vectors for these embedding inputs, by hash. */
async function savedVectors(
  accountId: string,
  modelId: string,
  hashes: string[]
) {
  const vectors = new Map<string, number[]>()
  if (hashes.length === 0) return vectors
  const rows = await db
    .select({
      hash: documentChunksTable.contentHash,
      embedding: documentChunksTable.embedding
    })
    .from(documentChunksTable)
    .where(
      and(
        eq(documentChunksTable.accountId, accountId),
        eq(documentChunksTable.embeddingModel, modelId),
        isNotNull(documentChunksTable.embedding),
        inArray(documentChunksTable.contentHash, [...new Set(hashes)])
      )
    )
  for (const row of rows) {
    if (row.hash && row.embedding) vectors.set(row.hash, row.embedding)
  }
  return vectors
}

function checkVectors(vectors: number[][], expected: number, modelId: string) {
  if (
    vectors.length !== expected ||
    vectors.some(v => v.length !== EMBEDDING_DIMENSIONS)
  ) {
    throw new Error(
      `Embedding model ${modelId} returned vectors that do not match ${expected} chunks of ${EMBEDDING_DIMENSIONS} dimensions`
    )
  }
}

/**
 * Indexes a document: run inside the withAiSpend scope its embeddings are
 * charged to. Never throws for an embedding failure; does throw when the
 * database write fails.
 */
export async function indexDocument(
  doc: IndexableDocument,
  options: {
    /** More writes for the same transaction as the chunks (the document's own update). */
    alsoWrite?: (
      tx: Parameters<Parameters<typeof db.transaction>[0]>[0]
    ) => Promise<void>
    /** The configured model when absent; null writes the chunks without vectors. */
    embedder?: KnowledgeEmbedder | null
  } = {}
): Promise<IndexResult> {
  const rows = chunkRowsFor(doc)
  const handle = resolveEmbedder(options.embedder)
  const vectors = handle
    ? await savedVectors(
        doc.accountId,
        handle.modelId,
        rows.map(r => r.hash)
      )
    : new Map<string, number[]>()
  const reused = rows.filter(r => vectors.has(r.hash)).length

  let embedded = 0
  let embeddingError: string | null = handle
    ? null
    : 'No embedding model is configured'
  const missing = [
    ...new Map(
      rows.filter(r => !vectors.has(r.hash)).map(r => [r.hash, r])
    ).values()
  ]
  if (handle && missing.length > 0) {
    try {
      const made = await handle.embed(
        missing.map(r => r.input),
        {
          maxParallelCalls: 2,
          abortSignal: AbortSignal.timeout(EMBED_TIMEOUT_MS)
        }
      )
      checkVectors(made, missing.length, handle.modelId)
      missing.forEach((row, i) => vectors.set(row.hash, made[i]!))
      embedded = missing.length
    } catch (err) {
      embeddingError = err instanceof Error ? err.message : String(err)
      if (!(err instanceof AiSpendLimitError)) {
        console.warn(
          `Could not embed knowledge document ${doc.id}; keyword search only until the pass embeds it:`,
          err
        )
      }
    }
  }

  await db.transaction(async tx => {
    if (options.alsoWrite) await options.alsoWrite(tx)
    await tx
      .delete(documentChunksTable)
      .where(eq(documentChunksTable.documentId, doc.id))
    if (rows.length === 0) return
    await tx.insert(documentChunksTable).values(
      rows.map((row, chunkIndex) => {
        const embedding = vectors.get(row.hash) ?? null
        return {
          documentId: doc.id,
          accountId: doc.accountId,
          sourceId: doc.sourceId,
          pageType: doc.pageType,
          kind: row.kind,
          headingPath: row.headingPath,
          chunkIndex,
          content: row.content,
          contentHash: row.hash,
          tokenCount: row.tokenCount,
          docDate: doc.docDate,
          embedding,
          embeddingModel: embedding && handle ? handle.modelId : null
        }
      })
    )
  })

  return {
    chunks: rows.length,
    embedded,
    reused,
    unembedded: rows.filter(r => !vectors.has(r.hash)).length,
    embeddingError,
    hashes: rows.map(r => r.hash)
  }
}

/** The saved chunk hashes of a document, in order: what a re-index compares against. */
export async function savedChunkHashes(documentId: string): Promise<string[]> {
  const rows = await db
    .select({
      hash: documentChunksTable.contentHash,
      kind: documentChunksTable.kind
    })
    .from(documentChunksTable)
    .where(eq(documentChunksTable.documentId, documentId))
    .orderBy(asc(documentChunksTable.chunkIndex))
  return rows.filter(r => r.kind !== 'summary').map(r => r.hash ?? '')
}

/**
 * Embeds chunks still without a vector (or embedded by another model), a
 * batch at a time, one identity per call so the spend is charged to it.
 * Returns how many were embedded. The caller wraps it in withAiSpend for
 * `accountId`.
 */
export async function embedMissingChunks(
  accountId: string,
  limit = 64,
  embedder?: KnowledgeEmbedder | null
): Promise<number> {
  const handle = resolveEmbedder(embedder)
  if (!handle) return 0
  const rows = await db
    .select({
      id: documentChunksTable.id,
      headingPath: documentChunksTable.headingPath,
      content: documentChunksTable.content,
      title: knowledgeDocumentsTable.title
    })
    .from(documentChunksTable)
    .innerJoin(
      knowledgeDocumentsTable,
      eq(knowledgeDocumentsTable.id, documentChunksTable.documentId)
    )
    .where(
      and(
        eq(documentChunksTable.accountId, accountId),
        or(
          isNull(documentChunksTable.embedding),
          isNull(documentChunksTable.embeddingModel),
          ne(documentChunksTable.embeddingModel, handle.modelId)
        )
      )
    )
    .limit(limit)
  if (rows.length === 0) return 0
  const inputs = rows.map(r => embeddingInput(r.title, r))
  const made = await handle.embed(inputs, {
    maxParallelCalls: 2,
    abortSignal: AbortSignal.timeout(EMBED_TIMEOUT_MS)
  })
  checkVectors(made, rows.length, handle.modelId)
  await db.transaction(async tx => {
    for (const [i, row] of rows.entries()) {
      await tx
        .update(documentChunksTable)
        .set({
          embedding: made[i]!,
          embeddingModel: handle.modelId,
          contentHash: sql`coalesce(${documentChunksTable.contentHash}, encode(sha256(convert_to(${inputs[i]!}, 'UTF8')), 'hex'))`
        })
        .where(eq(documentChunksTable.id, row.id))
    }
  })
  return rows.length
}

/** Identities with chunks still to embed, oldest first. */
export async function accountsWithUnembeddedChunks(
  limit = 5,
  embedder?: KnowledgeEmbedder | null,
  /** Only among these identities (tests). */
  accountIds?: string[]
): Promise<string[]> {
  const handle = resolveEmbedder(embedder)
  if (!handle || accountIds?.length === 0) return []
  const rows = await db
    .selectDistinct({ accountId: documentChunksTable.accountId })
    .from(documentChunksTable)
    .where(
      and(
        or(
          isNull(documentChunksTable.embedding),
          isNull(documentChunksTable.embeddingModel),
          ne(documentChunksTable.embeddingModel, handle.modelId)
        ),
        accountIds
          ? inArray(documentChunksTable.accountId, accountIds)
          : undefined
      )
    )
    .limit(limit)
  return rows.map(r => r.accountId)
}
