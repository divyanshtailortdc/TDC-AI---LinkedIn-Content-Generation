import 'server-only'

import { db } from '@/db'
import { getEmbeddingModel, getRerankModel } from '@/lib/ai'
import { embedValues } from '@/lib/ai/embed'
import { rerankValues } from '@/lib/ai/rerank'
import { sql, type SQL } from 'drizzle-orm'
import type { KnowledgeEmbedder } from '../index/embedder'
import type { KnowledgeScope } from '../scope'
import {
  LOW_VALUE_PAGE_TYPES,
  type KnowledgeSourceKind,
  type PageType
} from '../types'
import {
  orderWithTieBreaks,
  pickDiverse,
  rankByRrf,
  type RankCandidate
} from './rank'
import { orTsquery } from './tsquery'

/**
 * Knowledge search: one function for ideation, drafting, blogs and the agent
 * (docs/KNOWLEDGE_BASE_RAG.md §8). Per query, two legs run side by side,
 * each scoped to the identity first:
 *
 * - vector: the identity's chunks, then exact cosine distance (no index:
 *   searches cover one identity, see §7);
 * - keyword: an OR of the query's words over the chunks' text, headings
 *   weighted higher.
 *
 * They are fused by Reciprocal Rank Fusion, optionally reranked
 * (KNOWLEDGE_RERANK_MODEL), and taken each query's best in turn with at
 * most two chunks per page. Each leg fails open: without an embedding model
 * the search is keyword-only. An identity with no chunks returns at once at
 * no AI cost. Query embeddings and reranks are charged to the caller's
 * withAiSpend scope.
 */

export type SearchPurpose = 'ideation' | 'drafting' | 'blog' | 'agent'

export interface SearchFilters {
  sourceIds?: string[]
  sourceKinds?: KnowledgeSourceKind[]
  pageTypes?: PageType[]
  /** Default: legal, careers and contact pages are left out. */
  excludePageTypes?: PageType[]
  /** Only pages whose text changed since then. */
  changedSince?: Date
  /** Only these documents (pinned pages, or the documents a run may read). */
  documentIds?: string[]
}

export interface SearchInput {
  queries: string[]
  purpose: SearchPurpose
  filters?: SearchFilters
  /** Hits returned in all; the purpose's default when absent. */
  limit?: number
  /** Below this cosine similarity a chunk is not relevant (0.35, calibrated on text-embedding-3-small). */
  minSimilarity?: number
  /** How queries are embedded; a run shares one (sharedEmbedder). */
  embed?: typeof embedValues
  /** Instead of the configured model (tests); null searches by keyword only. */
  embedder?: KnowledgeEmbedder | null
}

export interface KnowledgeHit {
  chunkId: string
  documentId: string
  sourceId: string | null
  sourceKind: KnowledgeSourceKind | null
  isOwn: boolean
  title: string
  url: string | null
  headingPath: string | null
  pageType: PageType | null
  kind: string
  content: string
  /** The chunks before and after it on the page (blogs). */
  neighbours?: { before?: string; after?: string }
  /** The reranker's score, or the fused (RRF) score without one. */
  score: number
  /** Cosine similarity to the closest query, when the chunk has a vector. */
  similarity: number | null
  /** When the page's text last changed, and when it was last read. */
  changedAt: string | null
  confirmedAt: string | null
  publishedAt: string | null
  /** Saved claims whose quote lies inside this chunk. */
  claims: Array<{ claim: string; quote: string }>
}

export interface SearchTrace {
  queries: string[]
  vector: boolean
  reranked: boolean
  candidates: number
  hits: Array<{ chunkId: string; documentId: string; score: number }>
}

const BUDGETS: Record<
  SearchPurpose,
  {
    perQuery: number
    limit: number
    neighbours: boolean
    maxChars: number | null
  }
> = {
  ideation: { perQuery: 30, limit: 12, neighbours: false, maxChars: null },
  drafting: { perQuery: 20, limit: 6, neighbours: false, maxChars: null },
  blog: { perQuery: 40, limit: 16, neighbours: true, maxChars: null },
  agent: { perQuery: 30, limit: 6, neighbours: false, maxChars: 1500 }
}

const RERANK_POOL = 30
const RERANK_MIN_CANDIDATES = 8
const EMBED_TIMEOUT_MS = 30_000

// Agent questions repeat within a conversation: their vectors are kept for
// five minutes. Keyed by model and text only, which is safe across
// identities: it returns a vector for text the caller already has.
const QUERY_CACHE_TTL_MS = 5 * 60_000
const queryCache = new Map<string, { at: number; vector: number[] }>()

async function embedQueries(
  queries: string[],
  embed: typeof embedValues | undefined,
  embedder: KnowledgeEmbedder | null | undefined
): Promise<{ modelId: string; vectors: number[][] } | null> {
  if (embedder !== undefined) {
    if (!embedder) return null
    return {
      modelId: embedder.modelId,
      vectors: await embedder.embed(queries, {
        abortSignal: AbortSignal.timeout(EMBED_TIMEOUT_MS)
      })
    }
  }
  const handle = getEmbeddingModel()
  if (!handle) return null
  const signal = AbortSignal.timeout(EMBED_TIMEOUT_MS)
  if (embed) {
    return {
      modelId: handle.modelId,
      vectors: await embed(handle, queries, { abortSignal: signal })
    }
  }
  const now = Date.now()
  const key = (q: string) => `${handle.modelId}\n${q}`
  const missing = queries.filter(q => {
    const hit = queryCache.get(key(q))
    return !hit || now - hit.at > QUERY_CACHE_TTL_MS
  })
  if (missing.length > 0) {
    const made = await embedValues(handle, missing, { abortSignal: signal })
    missing.forEach((q, i) =>
      queryCache.set(key(q), { at: now, vector: made[i]! })
    )
    if (queryCache.size > 500) {
      for (const [k, v] of queryCache)
        if (now - v.at > QUERY_CACHE_TTL_MS) queryCache.delete(k)
    }
  }
  return {
    modelId: handle.modelId,
    vectors: queries.map(q => queryCache.get(key(q))!.vector)
  }
}

const uuidList = (ids: string[]) =>
  sql.join(
    ids.map(id => sql`${id}::uuid`),
    sql`, `
  )
const textList = (values: string[]) =>
  sql.join(
    values.map(v => sql`${v}`),
    sql`, `
  )

/** The filters as SQL on document_chunks `c` (and its source `s` / document `d` when needed). */
function chunkFilters(scope: KnowledgeScope, filters: SearchFilters): SQL {
  const parts: SQL[] = [sql`c.account_id = ${scope.accountId}::uuid`]
  if (filters.documentIds) {
    parts.push(
      filters.documentIds.length > 0
        ? sql`c.document_id in (${uuidList(filters.documentIds)})`
        : sql`false`
    )
  }
  if (filters.sourceIds) {
    parts.push(
      filters.sourceIds.length > 0
        ? sql`c.source_id in (${uuidList(filters.sourceIds)})`
        : sql`false`
    )
  }
  if (filters.pageTypes && filters.pageTypes.length > 0) {
    parts.push(sql`c.page_type in (${textList(filters.pageTypes)})`)
  }
  const exclude = filters.excludePageTypes ?? [...LOW_VALUE_PAGE_TYPES]
  if (exclude.length > 0) {
    parts.push(
      sql`(c.page_type is null or c.page_type not in (${textList(exclude)}))`
    )
  }
  if (filters.sourceKinds && filters.sourceKinds.length > 0) {
    parts.push(
      sql`exists (select 1 from knowledge_sources s where s.id = c.source_id and s.account_id = c.account_id and s.kind in (${textList(filters.sourceKinds)}))`
    )
  }
  if (filters.changedSince) {
    parts.push(
      sql`exists (select 1 from knowledge_documents d where d.id = c.document_id and d.changed_at >= ${filters.changedSince.toISOString()}::timestamptz)`
    )
  }
  return sql.join(parts, sql` and `)
}

interface LegRow {
  chunkId: string
  similarity: number | null
}

async function vectorLeg(
  where: SQL,
  modelId: string,
  vector: number[],
  k: number
): Promise<LegRow[]> {
  const literal = `[${vector.join(',')}]`
  const rows = await db.execute<{ id: string; similarity: number }>(sql`
    with mine as materialized (
      select c.id, c.embedding
      from document_chunks c
      where ${where} and c.embedding is not null and c.embedding_model = ${modelId}
    )
    select id, 1 - (embedding <=> ${literal}::vector) as similarity
    from mine
    order by embedding <=> ${literal}::vector
    limit ${k}
  `)
  return [...rows].map(r => ({
    chunkId: r.id,
    similarity: Number(r.similarity)
  }))
}

async function keywordLeg(
  where: SQL,
  tsquery: string,
  k: number,
  query: { modelId: string; vector: number[] } | null
): Promise<LegRow[]> {
  const similarity = query
    ? sql`case when c.embedding is not null and c.embedding_model = ${query.modelId}
        then 1 - (c.embedding <=> ${`[${query.vector.join(',')}]`}::vector) end`
    : sql`null::float8`
  const rows = await db.execute<{ id: string; similarity: number | null }>(sql`
    select c.id, ${similarity} as similarity
    from document_chunks c, to_tsquery('simple', ${tsquery}) q
    where ${where} and c.search_vector @@ q
    order by ts_rank_cd(c.search_vector, q, 32) desc, c.id
    limit ${k}
  `)
  return [...rows].map(r => ({
    chunkId: r.id,
    similarity:
      r.similarity === null || r.similarity === undefined
        ? null
        : Number(r.similarity)
  }))
}

interface ChunkDetail {
  id: string
  documentId: string
  sourceId: string | null
  sourceKind: KnowledgeSourceKind | null
  isOwn: boolean
  title: string
  url: string | null
  headingPath: string | null
  pageType: PageType | null
  kind: string
  chunkIndex: number
  content: string
  contentHash: string | null
  changedAt: Date | null
  fetchedAt: Date | null
  publishedAt: Date | null
  keyClaims: Array<{ claim: string; quote: string }> | null
}

async function loadDetails(
  scope: KnowledgeScope,
  ids: string[]
): Promise<Map<string, ChunkDetail>> {
  const out = new Map<string, ChunkDetail>()
  if (ids.length === 0) return out
  const rows = await db.execute<Record<string, unknown>>(sql`
    select c.id, c.document_id, c.source_id, s.kind as source_kind, coalesce(s.is_own, false) as is_own,
      d.title, coalesce(d.canonical_url, d.source_url) as url, c.heading_path, c.page_type, c.kind,
      c.chunk_index, c.content, c.content_hash, d.changed_at, d.fetched_at, d.published_at, d.key_claims
    from document_chunks c
    join knowledge_documents d on d.id = c.document_id and d.account_id = c.account_id
    left join knowledge_sources s on s.id = d.source_id
    where c.account_id = ${scope.accountId}::uuid and c.id in (${uuidList(ids)})
  `)
  const date = (v: unknown) => (v ? new Date(v as string) : null)
  for (const r of rows) {
    out.set(r.id as string, {
      id: r.id as string,
      documentId: r.document_id as string,
      sourceId: (r.source_id as string | null) ?? null,
      sourceKind: (r.source_kind as KnowledgeSourceKind | null) ?? null,
      isOwn: Boolean(r.is_own),
      title: r.title as string,
      url: (r.url as string | null) ?? null,
      headingPath: (r.heading_path as string | null) ?? null,
      pageType: (r.page_type as PageType | null) ?? null,
      kind: r.kind as string,
      chunkIndex: Number(r.chunk_index),
      content: r.content as string,
      contentHash: (r.content_hash as string | null) ?? null,
      changedAt: date(r.changed_at),
      fetchedAt: date(r.fetched_at),
      publishedAt: date(r.published_at),
      keyClaims: (r.key_claims as ChunkDetail['keyClaims']) ?? null
    })
  }
  return out
}

const squash = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase()

/** The saved claims whose quote lies inside the chunk's text. */
export function claimsInside(
  content: string,
  claims: Array<{ claim: string; quote: string }> | null | undefined
): Array<{ claim: string; quote: string }> {
  const text = squash(content)
  return (claims ?? [])
    .filter(
      c =>
        c.claim &&
        c.quote &&
        squash(c.quote).length >= 15 &&
        text.includes(squash(c.quote))
    )
    .map(c => ({ claim: c.claim, quote: c.quote }))
}

async function loadNeighbours(
  scope: KnowledgeScope,
  hits: Array<{ documentId: string; chunkIndex: number }>
): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  if (hits.length === 0) return out
  const pairs = sql.join(
    hits.flatMap(h => [
      sql`(c.document_id = ${h.documentId}::uuid and c.chunk_index = ${h.chunkIndex - 1})`,
      sql`(c.document_id = ${h.documentId}::uuid and c.chunk_index = ${h.chunkIndex + 1})`
    ]),
    sql` or `
  )
  const rows = await db.execute<{
    document_id: string
    chunk_index: number
    content: string
    kind: string
  }>(sql`
    select c.document_id, c.chunk_index, c.content, c.kind from document_chunks c
    where c.account_id = ${scope.accountId}::uuid and (${pairs})
  `)
  for (const r of rows) {
    if (r.kind === 'summary') continue
    out.set(`${r.document_id}:${r.chunk_index}`, r.content)
  }
  return out
}

/** Whether the identity has anything to search: a search of nothing costs nothing. */
async function hasChunks(scope: KnowledgeScope): Promise<boolean> {
  const rows = await db.execute<{ found: boolean }>(
    sql`select exists (select 1 from document_chunks where account_id = ${scope.accountId}::uuid) as found`
  )
  return Boolean([...rows][0]?.found)
}

interface Candidate extends RankCandidate {
  similarity: number | null
}

export async function searchKnowledgeTraced(
  scope: KnowledgeScope,
  input: SearchInput
): Promise<{ hits: KnowledgeHit[]; trace: SearchTrace }> {
  const budget = BUDGETS[input.purpose]
  const queries = [
    ...new Set(
      input.queries.map(q => q.replace(/\s+/g, ' ').trim()).filter(Boolean)
    )
  ].slice(0, 12)
  const limit = Math.max(1, input.limit ?? budget.limit)
  const minSimilarity = input.minSimilarity ?? 0.35
  const trace: SearchTrace = {
    queries,
    vector: false,
    reranked: false,
    candidates: 0,
    hits: []
  }
  if (queries.length === 0 || !(await hasChunks(scope)))
    return { hits: [], trace }

  const where = chunkFilters(scope, input.filters ?? {})
  let embedded: { modelId: string; vectors: number[][] } | null = null
  try {
    embedded = await embedQueries(queries, input.embed, input.embedder)
    trace.vector = embedded !== null
  } catch (err) {
    console.warn(
      'Knowledge search: could not embed the queries, searching by keyword only:',
      err
    )
  }

  // Per query: both legs, fused, gated for relevance.
  const perQuery = await Promise.all(
    queries.map(async (query, qi) => {
      const vector = embedded
        ? { modelId: embedded.modelId, vector: embedded.vectors[qi]! }
        : null
      const tsquery = orTsquery(query)
      const [vectorRows, keywordRows] = await Promise.all([
        vector
          ? vectorLeg(
              where,
              vector.modelId,
              vector.vector,
              budget.perQuery
            ).catch(err => {
              console.warn('Knowledge search: vector leg failed:', err)
              return [] as LegRow[]
            })
          : Promise.resolve([] as LegRow[]),
        tsquery
          ? keywordLeg(where, tsquery, budget.perQuery, vector).catch(err => {
              console.warn('Knowledge search: keyword leg failed:', err)
              return [] as LegRow[]
            })
          : Promise.resolve([] as LegRow[])
      ])
      const similarity = new Map<string, number | null>()
      for (const r of [...vectorRows, ...keywordRows]) {
        if (r.similarity !== null || !similarity.has(r.chunkId))
          similarity.set(r.chunkId, r.similarity)
      }
      const keywordRank = new Map(keywordRows.map((r, i) => [r.chunkId, i]))
      // Relevant: close enough in meaning, or a top keyword match not far
      // off in meaning; keyword matches alone when there are no vectors.
      const relevant = (chunkId: string) => {
        const s = similarity.get(chunkId)
        const kw = keywordRank.get(chunkId)
        if (s === null || s === undefined) return kw !== undefined
        return (
          s >= minSimilarity ||
          (kw !== undefined && kw < 5 && s >= minSimilarity - 0.1)
        )
      }
      const fused = rankByRrf([vectorRows, keywordRows])
        .filter(r => relevant(r.chunkId))
        .slice(0, RERANK_POOL)
      return { query, fused, similarity }
    })
  )

  const allIds = [
    ...new Set(perQuery.flatMap(q => q.fused.map(f => f.chunkId)))
  ]
  trace.candidates = allIds.length
  const details = await loadDetails(scope, allIds)

  // Rerank each query's pool when there is a choice to make.
  const reranker = getRerankModel()
  const ranked: Candidate[][] = await Promise.all(
    perQuery.map(async ({ query, fused, similarity }) => {
      let scored = fused
        .filter(f => details.has(f.chunkId))
        .map(f => ({ chunkId: f.chunkId, score: f.score }))
      if (reranker && scored.length > RERANK_MIN_CANDIDATES) {
        try {
          const docs = scored.map(s => {
            const d = details.get(s.chunkId)!
            return `${d.title}${d.headingPath ? ` › ${d.headingPath}` : ''}\n\n${d.content}`
          })
          const order = await rerankValues(reranker, query, docs, {
            abortSignal: AbortSignal.timeout(EMBED_TIMEOUT_MS)
          })
          scored = order.map(o => ({
            chunkId: scored[o.index]!.chunkId,
            score: o.score
          }))
          trace.reranked = true
        } catch (err) {
          console.warn(
            'Knowledge search: rerank failed, keeping the hybrid order:',
            err
          )
        }
      }
      return orderWithTieBreaks(
        scored.map(s => {
          const d = details.get(s.chunkId)!
          return {
            chunkId: s.chunkId,
            documentId: d.documentId,
            contentHash: d.contentHash,
            score: s.score,
            pageType: d.pageType,
            isOwn: d.isOwn,
            confirmedAt: d.fetchedAt?.getTime() ?? null,
            similarity: similarity.get(s.chunkId) ?? null
          }
        })
      )
    })
  )

  const picked = pickDiverse(ranked, { limit, maxPerDocument: 2 })
  const neighbours = budget.neighbours
    ? await loadNeighbours(
        scope,
        picked.map(p => ({
          documentId: p.documentId,
          chunkIndex: details.get(p.chunkId)!.chunkIndex
        }))
      )
    : new Map<string, string>()

  const iso = (d: Date | null) => d?.toISOString() ?? null
  const hits: KnowledgeHit[] = picked.map(p => {
    const d = details.get(p.chunkId)!
    const content =
      budget.maxChars && d.content.length > budget.maxChars
        ? `${d.content.slice(0, budget.maxChars).trimEnd()}…`
        : d.content
    const before = neighbours.get(`${d.documentId}:${d.chunkIndex - 1}`)
    const after = neighbours.get(`${d.documentId}:${d.chunkIndex + 1}`)
    return {
      chunkId: d.id,
      documentId: d.documentId,
      sourceId: d.sourceId,
      sourceKind: d.sourceKind,
      isOwn: d.isOwn,
      title: d.title,
      url: d.url,
      headingPath: d.headingPath,
      pageType: d.pageType,
      kind: d.kind,
      content,
      ...(before || after
        ? {
            neighbours: {
              ...(before ? { before } : {}),
              ...(after ? { after } : {})
            }
          }
        : {}),
      score: p.score,
      similarity: p.similarity,
      changedAt: iso(d.changedAt),
      confirmedAt: iso(d.fetchedAt),
      publishedAt: iso(d.publishedAt),
      claims: claimsInside(d.content, d.keyClaims)
    }
  })
  trace.hits = hits.map(h => ({
    chunkId: h.chunkId,
    documentId: h.documentId,
    score: h.score
  }))
  return { hits, trace }
}

export async function searchKnowledge(
  scope: KnowledgeScope,
  input: SearchInput
): Promise<KnowledgeHit[]> {
  return (await searchKnowledgeTraced(scope, input)).hits
}
