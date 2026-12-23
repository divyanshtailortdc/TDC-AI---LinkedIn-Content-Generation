import assert from 'node:assert'
import { describe, it } from 'node:test'
import {
  buildPostPrompt,
  POST_INSTRUCTIONS
} from '../src/lib/ai/skills/content-gaps/prompt'
import type {
  IdeaGapModelOutput,
  PostGapModelOutput
} from '../src/lib/ai/skills/content-gaps/schema'
import type { CompetitorIntelligenceBrief } from '../src/lib/competitors/types'
import {
  applyGapEdit,
  GapEditError,
  occurrences,
  type GapPostText
} from '../src/lib/content-gaps/apply'
import {
  editProblem,
  finalizeIdeaGaps,
  finalizePostGaps,
  hashPostText
} from '../src/lib/content-gaps/guard'
import {
  linkIdeaOpportunities,
  opportunitiesFor
} from '../src/lib/content-gaps/opportunities'
import { NO_GAPS_MESSAGE } from '../src/lib/content-gaps/types'
import { account, context, goal } from './fixtures/generation'

const POST: GapPostText = {
  hook: 'Most onboarding fails in week one.',
  body: 'We rebuilt ours.\n\nThe fix was simple: one checklist.\n\nTeams now finish setup in 9 days instead of 30.',
  firstComment: ''
}

type ModelGap = PostGapModelOutput['gaps'][number]

function gap(overrides: Partial<ModelGap> = {}): ModelGap {
  return {
    category: 'missing_example',
    severity: 'optional',
    title: 'Show the checklist',
    explanation: 'Readers cannot copy it.',
    evidence: 'one checklist',
    suggestion: 'Name its first items.',
    needsAuthorInput: false,
    edit: { op: 'none', field: 'body', target: '', text: '' },
    ...overrides
  }
}

function output(
  overrides: Partial<PostGapModelOutput> = {}
): PostGapModelOutput {
  return {
    verdict: 'gaps_found',
    score: 72,
    summary: 'Clear, but thin on the how.',
    gaps: [],
    competitorDifferentiation: [],
    recommendation: 'Add the example before publishing.',
    ...overrides
  }
}

const finalize = (o: PostGapModelOutput, competitorIntelUsed = false) =>
  finalizePostGaps(o, POST, { allowedCorpus: '', competitorIntelUsed })

describe('post gap finder: never forces gaps', () => {
  it('says exactly that when nothing significant is missing', () => {
    for (const o of [
      output({ verdict: 'no_significant_gaps', score: 88, summary: 'Ready.' }),
      // A model that padded a "no gaps" verdict with optional nits: they are dropped.
      output({ verdict: 'no_significant_gaps', score: 85, gaps: [gap()] }),
      // Gaps found but none survived the checks.
      output({ gaps: [gap({ title: ' ', suggestion: '' })] })
    ]) {
      const r = finalize(o)
      assert.strictEqual(r.status, 'no_significant_gaps')
      assert.deepStrictEqual(r.gaps, [])
      assert.strictEqual(r.recommendation, NO_GAPS_MESSAGE)
      assert.deepStrictEqual(r.competitorDifferentiation, [])
    }
    // The model's own score is kept, not inflated.
    assert.strictEqual(
      finalize(output({ verdict: 'no_significant_gaps', score: 61 })).score,
      61
    )
  })

  it('a critical gap overrides a "no gaps" verdict', () => {
    const r = finalize(
      output({
        verdict: 'no_significant_gaps',
        gaps: [gap({ severity: 'critical' })]
      })
    )
    assert.strictEqual(r.status, 'gaps_found')
  })

  it('puts critical gaps first and numbers them', () => {
    const r = finalize(
      output({
        gaps: [
          gap({ title: 'A', severity: 'optional' }),
          gap({ title: 'B', severity: 'critical' }),
          gap({ title: 'C', severity: 'optional' })
        ]
      })
    )
    assert.deepStrictEqual(
      r.gaps.map(g => [g.id, g.title, g.severity]),
      [
        ['g1', 'B', 'critical'],
        ['g2', 'A', 'optional'],
        ['g3', 'C', 'optional']
      ]
    )
  })

  it('shows competitor differentiation only when research was used', () => {
    const o = output({
      gaps: [gap()],
      competitorDifferentiation: ['Show real costs.']
    })
    assert.deepStrictEqual(finalize(o, false).competitorDifferentiation, [])
    assert.deepStrictEqual(finalize(o, true).competitorDifferentiation, [
      'Show real costs.'
    ])
  })
})

describe('post gap finder: edits never invent or misplace', () => {
  it('keeps an edit whose passage is there exactly once', () => {
    const edit = {
      op: 'insert_after' as const,
      field: 'body' as const,
      target: 'one checklist.',
      text: 'It has three steps: invite, import, review.'
    }
    const r = finalize(output({ gaps: [gap({ edit })] }))
    assert.deepStrictEqual(r.gaps[0]!.edit, edit)
    assert.strictEqual(r.gaps[0]!.needsAuthorInput, false)
  })

  it('drops edits that cannot be applied safely', () => {
    const cases: Array<[ModelGap['edit'], ReturnType<typeof editProblem>]> = [
      [
        {
          op: 'replace',
          field: 'body',
          target: 'not in the post',
          text: 'x y'
        },
        'no_target'
      ],
      [
        { op: 'replace', field: 'hook', target: 'one checklist', text: 'x y' },
        'no_target'
      ],
      [
        {
          op: 'replace',
          field: 'body',
          target: 'We rebuilt ours.',
          text: 'We rebuilt ours.'
        },
        'no_change'
      ]
    ]
    for (const [edit, problem] of cases) {
      assert.strictEqual(editProblem(edit as never, POST, ''), problem)
      const r = finalize(output({ gaps: [gap({ edit })] }))
      assert.strictEqual(r.gaps[0]!.edit, null)
      assert.strictEqual(r.gaps[0]!.needsAuthorInput, false)
    }
    const twice: GapPostText = { ...POST, body: 'Do it. Do it.' }
    assert.strictEqual(
      editProblem(
        { op: 'replace', field: 'body', target: 'Do it.', text: 'Go.' },
        twice,
        ''
      ),
      'ambiguous'
    )
  })

  it('hands placeholders and new figures to the author instead of writing them', () => {
    const placeholder = finalize(
      output({
        gaps: [
          gap({
            edit: {
              op: 'insert_after',
              field: 'body',
              target: 'one checklist.',
              text: 'It saved [X hours] a week.'
            }
          })
        ]
      })
    )
    assert.strictEqual(placeholder.gaps[0]!.edit, null)
    assert.strictEqual(placeholder.gaps[0]!.needsAuthorInput, true)

    const figure = finalize(
      output({
        gaps: [
          gap({
            edit: {
              op: 'insert_after',
              field: 'body',
              target: 'one checklist.',
              text: 'Churn fell 42% after it.'
            }
          })
        ]
      })
    )
    assert.strictEqual(figure.gaps[0]!.edit, null)
    assert.strictEqual(figure.gaps[0]!.needsAuthorInput, true)

    // A figure already in the post is not new.
    const known = finalize(
      output({
        gaps: [
          gap({
            edit: {
              op: 'replace',
              field: 'hook',
              target: 'Most onboarding fails in week one.',
              text: 'Setup took us 30 days. Now it takes 9.'
            }
          })
        ]
      })
    )
    assert.notStrictEqual(known.gaps[0]!.edit, null)
  })

  it('a gap the model marked for the author never carries an edit', () => {
    const r = finalize(
      output({
        gaps: [
          gap({
            needsAuthorInput: true,
            edit: {
              op: 'insert_after',
              field: 'body',
              target: 'one checklist.',
              text: 'More words here.'
            }
          })
        ]
      })
    )
    assert.strictEqual(r.gaps[0]!.edit, null)
    assert.strictEqual(r.gaps[0]!.needsAuthorInput, true)
  })
})

describe('applying a suggestion', () => {
  it('replaces or inserts at the one place it names, leaving the rest alone', () => {
    const replaced = applyGapEdit(POST, {
      op: 'replace',
      field: 'hook',
      target: 'week one',
      text: 'the first week'
    })
    assert.strictEqual(
      replaced.hook,
      'Most onboarding fails in the first week.'
    )
    assert.strictEqual(replaced.body, POST.body)
    const inserted = applyGapEdit(POST, {
      op: 'insert_after',
      field: 'body',
      target: 'one checklist.',
      text: 'Three steps.'
    })
    assert.ok(inserted.body.includes('one checklist. Three steps.'))
    const paragraph = applyGapEdit(POST, {
      op: 'insert_after',
      field: 'body',
      target: 'We rebuilt ours.',
      text: '\n\nIt took a week.'
    })
    assert.ok(
      paragraph.body.startsWith(
        'We rebuilt ours.\n\nIt took a week.\n\nThe fix'
      )
    )
  })

  it('refuses when the passage changed since the analysis', () => {
    assert.throws(
      () =>
        applyGapEdit(
          { ...POST, body: 'Rewritten.' },
          { op: 'replace', field: 'body', target: 'one checklist', text: 'x' }
        ),
      GapEditError
    )
    assert.throws(
      () =>
        applyGapEdit(
          { ...POST, body: 'a a' },
          { op: 'replace', field: 'body', target: 'a', text: 'b' }
        ),
      GapEditError
    )
    assert.strictEqual(occurrences('aaaa', 'aa'), 2)
  })

  it('hashes the text so a changed post marks the analysis out of date', () => {
    assert.strictEqual(hashPostText(POST), hashPostText({ ...POST }))
    assert.notStrictEqual(
      hashPostText(POST),
      hashPostText({ ...POST, body: POST.body + '!' })
    )
    assert.notStrictEqual(
      hashPostText({ ...POST, cta: 'Book a demo' }),
      hashPostText(POST)
    )
  })
})

describe('post gap prompt', () => {
  it('tells the model not to manufacture gaps and is platform-aware', () => {
    assert.match(POST_INSTRUCTIONS, /Do not look for gaps/i)
    const ctx = context({ account: account(), goal: goal() })
    const input = {
      ctx,
      formatId: 'x.post' as const,
      post: { ...POST, cta: null },
      earlierPosts: [],
      competitorBlock: '',
      today: '2026-12-01'
    }
    const x = buildPostPrompt(input)
    const li = buildPostPrompt({ ...input, formatId: 'linkedin.post' })
    assert.notStrictEqual(x, li, 'each platform gets its own rules')
    assert.match(x, /do not guess what competitors post/)
    assert.match(
      buildPostPrompt({ ...input, competitorBlock: 'Acme: tutorials' }),
      /<competitor_research>/
    )
  })
})

function ideaOutput(
  overrides: Partial<IdeaGapModelOutput> = {}
): IdeaGapModelOutput {
  return {
    score: 80,
    weaknesses: [],
    missingPerspectives: [],
    competitorOpportunities: ['Show real costs.'],
    improvements: [],
    betterOpportunity: null,
    recommendation: 'proceed',
    recommendationReason: 'Strong and specific.',
    ...overrides
  }
}

describe('idea gap analysis', () => {
  it('never auto-rejects: it only advises', () => {
    const r = finalizeIdeaGaps(ideaOutput({ recommendation: 'reconsider' }), {
      closestEarlier: null,
      competitorIntelUsed: false
    })
    assert.strictEqual(r.recommendation, 'reconsider')
    assert.deepStrictEqual(
      r.competitorOpportunities,
      [],
      'no competitor claims without research'
    )
  })

  it('states a measured repeat even when the model missed it', () => {
    const r = finalizeIdeaGaps(ideaOutput(), {
      closestEarlier: { title: 'Onboarding in week one', similarity: 0.9 },
      competitorIntelUsed: true
    })
    assert.strictEqual(r.coveredBefore, true)
    assert.strictEqual(r.weaknesses[0]!.title, 'Already covered')
    assert.strictEqual(r.recommendation, 'strengthen')
    assert.deepStrictEqual(r.competitorOpportunities, ['Show real costs.'])
  })

  it('does not call a loosely related idea a repeat', () => {
    const r = finalizeIdeaGaps(ideaOutput(), {
      closestEarlier: { title: 'Something else', similarity: 0.5 },
      competitorIntelUsed: false
    })
    assert.strictEqual(r.coveredBefore, false)
    assert.strictEqual(r.recommendation, 'proceed')
    assert.deepStrictEqual(r.weaknesses, [])
  })
})

describe('idea opportunities', () => {
  const brief = {
    opportunities: [
      {
        id: 'O1',
        opportunity: 'Explain total cost',
        whyItMatters: 'Buyers ask.',
        competitorDifferentiation: 'They avoid pricing.',
        uniqueAngle: 'Open numbers.',
        audienceRelevance: 'Finance leads.',
        classification: 'assumption',
        sourceUrls: ['https://acme.com/pricing']
      }
    ]
  } as unknown as CompetitorIntelligenceBrief
  const ideas = [
    { ref: 'I1', title: 'Cost', thesis: 't' },
    { ref: 'I2', title: 'Other', thesis: 't' }
  ]

  it('copies the opportunity from the verified brief, not the model', () => {
    const map = linkIdeaOpportunities(
      [
        {
          ideaRef: 'i1',
          opportunityRef: 'o1',
          differentiation: ' Uses our own invoices. '
        },
        { ideaRef: 'I2', opportunityRef: 'none', differentiation: '' },
        {
          ideaRef: 'I9',
          opportunityRef: 'O1',
          differentiation: 'unknown idea'
        },
        { ideaRef: 'I1', opportunityRef: 'O1', differentiation: 'duplicate' }
      ],
      ideas,
      brief,
      '2026-12-01T00:00:00.000Z'
    )
    assert.deepStrictEqual([...map.keys()], ['I1'])
    const o = map.get('I1')!
    assert.strictEqual(o.opportunity, 'Explain total cost')
    assert.strictEqual(o.ideaDifferentiation, 'Uses our own invoices.')
    assert.deepStrictEqual(o.sourceUrls, ['https://acme.com/pricing'])
  })

  it('never fails the run when tagging fails', async () => {
    const original = console.warn
    console.warn = () => {}
    try {
      const result = await opportunitiesFor(
        ['a', 'b'],
        (_, ref) => ({ ref, title: 'x', thesis: 'y' }),
        async () => {
          throw new Error('model down')
        }
      )
      assert.deepStrictEqual(result, [null, null])
    } finally {
      console.warn = original
    }
  })
})
