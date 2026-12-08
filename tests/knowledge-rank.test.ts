import assert from 'node:assert'
import { describe, it } from 'node:test'
import {
  orderWithTieBreaks,
  pickDiverse,
  rankByRrf,
  type RankCandidate
} from '../src/lib/knowledge/search/rank'
import { keywordTerms, orTsquery } from '../src/lib/knowledge/search/tsquery'

const c = (
  chunkId: string,
  score: number,
  extra: Partial<RankCandidate> = {}
): RankCandidate => ({
  chunkId,
  documentId: extra.documentId ?? `doc-${chunkId}`,
  contentHash: extra.contentHash ?? null,
  score,
  pageType: extra.pageType ?? null,
  isOwn: extra.isOwn ?? false,
  confirmedAt: extra.confirmedAt ?? null
})

describe('reciprocal rank fusion', () => {
  it('ranks a chunk both legs found above chunks only one found', () => {
    const ranked = rankByRrf([
      [{ chunkId: 'a' }, { chunkId: 'b' }],
      [{ chunkId: 'c' }, { chunkId: 'b' }]
    ])
    assert.strictEqual(ranked[0]!.chunkId, 'b')
    assert.ok(Math.abs(ranked[0]!.score - (1 / 62 + 1 / 62)) < 1e-12)
    assert.deepStrictEqual(
      ranked
        .slice(1)
        .map(r => r.chunkId)
        .sort(),
      ['a', 'c']
    )
  })

  it('works with one leg missing', () => {
    assert.deepStrictEqual(
      rankByRrf([[], [{ chunkId: 'x' }]]).map(r => r.chunkId),
      ['x']
    )
  })
})

describe('tie-breaks', () => {
  it('prefers own pricing and product pages, then fresher pages, only between near-equal scores', () => {
    const ordered = orderWithTieBreaks([
      c('third-party', 1.0),
      c('own-blog', 0.99, { isOwn: true, pageType: 'blog' }),
      c('own-pricing', 0.98, { isOwn: true, pageType: 'pricing' }),
      c('much-lower', 0.5, { isOwn: true, pageType: 'pricing' })
    ])
    assert.deepStrictEqual(
      ordered.map(o => o.chunkId),
      ['own-pricing', 'own-blog', 'third-party', 'much-lower']
    )
    const fresh = orderWithTieBreaks([
      c('old', 1, { confirmedAt: 1 }),
      c('new', 1, { confirmedAt: 2 })
    ])
    assert.deepStrictEqual(
      fresh.map(o => o.chunkId),
      ['new', 'old']
    )
  })
})

describe('picking diverse hits', () => {
  it('takes each query’s best in turn', () => {
    const picked = pickDiverse(
      [
        [c('a1', 0.9), c('a2', 0.8)],
        [c('b1', 0.7), c('b2', 0.6)]
      ],
      { limit: 3 }
    )
    assert.deepStrictEqual(
      picked.map(p => p.chunkId),
      ['a1', 'b1', 'a2']
    )
  })

  it('keeps at most two chunks of a page, a chunk once, and a repeated paragraph once', () => {
    const picked = pickDiverse(
      [
        [
          c('p1', 0.9, { documentId: 'page' }),
          c('p2', 0.8, { documentId: 'page' }),
          c('p3', 0.7, { documentId: 'page' }),
          c('dup-a', 0.6, { contentHash: 'same' }),
          c('dup-b', 0.5, { contentHash: 'same' })
        ],
        [c('p1', 0.9, { documentId: 'page' })]
      ],
      { limit: 10 }
    )
    assert.deepStrictEqual(
      picked.map(p => p.chunkId),
      ['p1', 'p2', 'dup-a']
    )
  })

  it('drops hits under the minimum score', () => {
    assert.deepStrictEqual(
      pickDiverse([[c('a', 0.9), c('b', 0.1)]], {
        limit: 5,
        minScore: 0.3
      }).map(p => p.chunkId),
      ['a']
    )
  })
})

describe('the keyword query', () => {
  it('ORs the words that carry meaning', () => {
    assert.strictEqual(
      orTsquery('What does the Enterprise plan cost per seat?'),
      'enterprise | plan | cost | per | seat'
    )
  })

  it('keeps numbers and splits tokens the way the parser does', () => {
    assert.deepStrictEqual(keywordTerms('GPT-4 pricing in 2026 for B2B'), [
      'gpt',
      '4',
      'pricing',
      '2026',
      'b2b'
    ])
  })

  it('never passes tsquery operators through', () => {
    const q = orTsquery("a & b | !c (d) 'e' <-> f:*")
    assert.ok(
      q === null || /^[\p{L}\p{N}]+( \| [\p{L}\p{N}]+)*$/u.test(q),
      q ?? ''
    )
  })

  it('is null when nothing is left', () => {
    assert.strictEqual(orTsquery('what is the'), null)
  })
})
