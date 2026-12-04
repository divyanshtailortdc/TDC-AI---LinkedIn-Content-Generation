import assert from 'node:assert'
import { describe, it } from 'node:test'
import { staggerAfterFirst } from '../src/lib/ai/cache-breakpoints'
import {
  anglesFor,
  planIdeationGroups,
  seedFrom
} from '../src/lib/ai/skills/ideation/groups'
import {
  buildGroupPrompt,
  buildPrompt
} from '../src/lib/ai/skills/ideation/prompt'
import type { GroundingCorpus } from '../src/lib/ai/skills/ideation/guard'
import { spreadGoals } from '../src/lib/ai/idea-selection'

const goals9 = spreadGoals(['G1', 'G2'], 9)

describe('planIdeationGroups', () => {
  it('keeps one call when parts are off or the run is small', () => {
    for (const [count, maxParts] of [
      [9, 1],
      [5, 3],
      [3, 4]
    ] as const) {
      const goals = spreadGoals(['G1'], count)
      const groups = planIdeationGroups({
        candidateCount: count,
        assignedGoals: goals,
        style: 'professional',
        maxParts
      })
      assert.strictEqual(groups.length, 1)
      assert.strictEqual(groups[0]!.count, count)
      assert.deepStrictEqual(groups[0]!.assignedGoals, goals)
      assert.deepStrictEqual(groups[0]!.angles, anglesFor('professional'))
    }
  })

  it('splits nine ideas into three parts of three, goals in order', () => {
    const groups = planIdeationGroups({
      candidateCount: 9,
      assignedGoals: goals9,
      style: 'professional',
      maxParts: 3,
      seed: seedFrom('run-1')
    })
    assert.deepStrictEqual(
      groups.map(g => g.count),
      [3, 3, 3]
    )
    assert.deepStrictEqual(
      groups.flatMap(g => g.assignedGoals),
      goals9
    )
    for (const g of groups) {
      assert.strictEqual(g.parts, 3)
      assert.strictEqual(g.total, 9)
      assert.ok(g.angles.length >= g.count, 'a different lens for each idea')
    }
  })

  it('gives each part lenses no other part may use', () => {
    const groups = planIdeationGroups({
      candidateCount: 9,
      assignedGoals: goals9,
      style: 'professional',
      maxParts: 3,
      seed: 7
    })
    const dealt = groups.flatMap(g => g.angles)
    assert.strictEqual(new Set(dealt).size, dealt.length)
    assert.deepStrictEqual(
      [...dealt].sort(),
      [...anglesFor('professional')].sort()
    )
  })

  it('deals both lenses and casual formats to every part of a mixed run', () => {
    const casual = new Set<string>(anglesFor('casual'))
    const groups = planIdeationGroups({
      candidateCount: 9,
      assignedGoals: goals9,
      style: 'mixed',
      maxParts: 3,
      seed: 0
    })
    for (const g of groups) {
      assert.ok(g.angles.some(a => casual.has(a)))
      assert.ok(g.angles.some(a => !casual.has(a)))
    }
  })

  it('puts the larger parts first and gives a part with more ideas than lenses the whole list', () => {
    const goals = spreadGoals(['G1'], 16)
    const groups = planIdeationGroups({
      candidateCount: 16,
      assignedGoals: goals,
      style: 'professional',
      maxParts: 3
    })
    assert.deepStrictEqual(
      groups.map(g => g.count),
      [6, 5, 5]
    )
    for (const g of groups) {
      assert.deepStrictEqual(g.angles, anglesFor('professional'))
    }
  })

  it('varies the deal with the seed', () => {
    const plan = (seed: number) =>
      planIdeationGroups({
        candidateCount: 9,
        assignedGoals: goals9,
        style: 'professional',
        maxParts: 3,
        seed
      })[0]!.angles
    assert.notDeepStrictEqual(plan(0), plan(1))
    assert.deepStrictEqual(plan(5), plan(5))
  })
})

describe('buildGroupPrompt', () => {
  const corpus: GroundingCorpus = {
    verifiedClaims: [
      {
        claim: 'Roughly one in twenty invoices contained a duplicate charge',
        quote: 'roughly one in twenty invoices contained a duplicate charge',
        sourceUrl: 'https://research.example/report',
        sourceTitle: 'Freight Billing Report 2026',
        publishedAt: '2026-09-20',
        isFresh: true,
        origin: 'web',
        kind: 'news'
      }
    ]
  } as GroundingCorpus
  const base = {
    corpus,
    history: 'ALREADY COVERED\n- Duplicate charges',
    hookMaxChars: 210,
    today: new Date('2026-10-01T00:00:00Z')
  }
  const groups = planIdeationGroups({
    candidateCount: 9,
    assignedGoals: goals9,
    style: 'professional',
    maxParts: 3,
    seed: 3
  })
  const prompts = groups.map(g =>
    buildGroupPrompt(
      { ...base, candidateCount: g.count, assignedGoals: g.assignedGoals },
      g
    )
  )

  it('sends every part the same first block, for the cache', () => {
    assert.strictEqual(new Set(prompts.map(p => p[0])).size, 1)
  })

  it('uses the single prompt’s words, with the count and goals after the fields', () => {
    const single = buildPrompt({
      ...base,
      candidateCount: 3,
      assignedGoals: groups[0]!.assignedGoals
    })
    const [shared, own] = prompts[0]!
    const ask = `Produce exactly 3 distinct post ideas.\n\nAssign goals in this distribution (one per idea, in order): ${groups[0]!.assignedGoals.join(' | ')}`
    assert.ok(single.includes(ask))
    assert.strictEqual(`${shared}`, single.replace(`${ask}\n\n`, ''))
    assert.ok(own.includes(ask))
  })

  it('names the part, its lenses, and leaves the trend idea to the first part', () => {
    groups.forEach((g, i) => {
      const own = prompts[i]![1]
      assert.ok(own.includes(`You write part ${i + 1}`))
      assert.ok(own.includes(g.angles.join(', ')))
      assert.strictEqual(own.includes('Another part writes the idea that rides a recent item'), i > 0)
    })
  })
})

describe('staggerAfterFirst', () => {
  it('starts the first call at once and the rest after the head start', async () => {
    const stagger = staggerAfterFirst(40)
    const started: number[] = []
    const t0 = Date.now()
    const call = (ms: number) => () =>
      new Promise<number>(resolve => {
        started.push(Date.now() - t0)
        setTimeout(() => resolve(ms), ms)
      })
    const results = await Promise.all([
      stagger(call(200)),
      stagger(call(10)),
      stagger(call(10))
    ])
    assert.deepStrictEqual(results, [200, 10, 10])
    assert.ok(started[0]! < 20)
    assert.ok(started[1]! >= 35 && started[2]! >= 35)
    assert.ok(started[1]! < 150, 'not held until the first finished')
  })

  it('lets the rest go as soon as the first settles, even when it fails', async () => {
    const stagger = staggerAfterFirst(10_000)
    const t0 = Date.now()
    const first = stagger(() => Promise.reject(new Error('boom')))
    const second = stagger(async () => Date.now() - t0)
    await assert.rejects(first, /boom/)
    assert.ok((await second) < 1000)
  })
})
