/**
 * Pure hybrid-search ranking helpers (Reciprocal Rank Fusion + per-document
 * diversity cap) kept free of database and server-only imports for unit testing.
 */

export interface RankedChunkCandidate {
  id: string
  documentId: string
  content: string
  score: number
}

export interface FusedChunk {
  id: string
  documentId: string
  content: string
  rrfScore: number
  vectorSimilarity: number | null
  lexicalRank: number | null
}

const RRF_K = 60

/**
 * Merges dense vector similarity hits and PostgreSQL full-text hits using
 * Reciprocal Rank Fusion, capping how many chunks come from one document so a
 * single long source cannot crowd out the rest of the knowledge base.
 */
export function fuseHybridRankings(input: {
  vectorHits: RankedChunkCandidate[]
  lexicalHits: RankedChunkCandidate[]
  limit?: number
  maxPerDocument?: number
}): FusedChunk[] {
  const limit = Math.max(1, input.limit ?? 6)
  const maxPerDocument = Math.max(1, input.maxPerDocument ?? 2)

  const byId = new Map<string, FusedChunk>()

  input.vectorHits.forEach((hit, index) => {
    const rrf = 1 / (RRF_K + index + 1)
    const existing = byId.get(hit.id)
    if (existing) {
      existing.rrfScore += rrf
      existing.vectorSimilarity = hit.score
    } else {
      byId.set(hit.id, {
        id: hit.id,
        documentId: hit.documentId,
        content: hit.content,
        rrfScore: rrf,
        vectorSimilarity: hit.score,
        lexicalRank: null
      })
    }
  })

  input.lexicalHits.forEach((hit, index) => {
    const rrf = 1 / (RRF_K + index + 1)
    const existing = byId.get(hit.id)
    if (existing) {
      existing.rrfScore += rrf
      existing.lexicalRank = hit.score
    } else {
      byId.set(hit.id, {
        id: hit.id,
        documentId: hit.documentId,
        content: hit.content,
        rrfScore: rrf,
        vectorSimilarity: null,
        lexicalRank: hit.score
      })
    }
  })

  const sorted = [...byId.values()].sort((a, b) => b.rrfScore - a.rrfScore)
  const out: FusedChunk[] = []
  const perDoc = new Map<string, number>()

  for (const item of sorted) {
    const used = perDoc.get(item.documentId) ?? 0
    if (used >= maxPerDocument) continue
    perDoc.set(item.documentId, used + 1)
    out.push(item)
    if (out.length >= limit) break
  }

  return out
}
