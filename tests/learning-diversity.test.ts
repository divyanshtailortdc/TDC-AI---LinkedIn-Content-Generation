import assert from 'node:assert'
import { describe, it } from 'node:test'
import { renderVarietyBrief, varietyBrief } from '../src/lib/diversity/brief'
import { hookStyleOf, hookVariety } from '../src/lib/diversity/hook-style'
import { openingKey, recurringPhrases, sameOpening, usesPhrase } from '../src/lib/diversity/phrases'
import { closestTo, postMeaningText } from '../src/lib/diversity/post-repeats'
import { dominantStructure, structureOf } from '../src/lib/diversity/structure'
import { changeRatio, diffHunks, editFeatures, surfaceOf } from '../src/lib/learning/edit-features'
import {
  cleanRule,
  GENERAL_CUE,
  mergePreferences,
  ruleSimilarity,
  type MergeSignal,
  type StoredPreference
} from '../src/lib/learning/merge'
import { findPatterns, type PatternEdit } from '../src/lib/learning/patterns'
import { phrasesToAvoid, renderLearnedBlock, rulesFor } from '../src/lib/learning/render'
import type { LearnedRule, LearningContext } from '../src/lib/learning/types'
import type { BlogDoc } from '../src/lib/blogs/doc'
import {
  blockingFindings,
  findLearnedWording,
  findRepeatedOpening,
  runBlogLinter
} from '../src/lib/lint/blog-linter'
import { runLinter } from '../src/lib/lint/run-linter'
import {
  draftGuidance,
  earlierPostsOf,
  renderMediaVariety,
  withRepeat,
  type RepeatCheck
} from '../src/lib/ai/variety'
import { account, context } from './fixtures/generation'

/**
 * Continuous learning and content variety, the parts decided in code: how an
 * edit is measured, which habits count as preferences, how preferences are
 * merged and shown to prompts, and how the next post is told to differ.
 */

describe('opening styles', () => {
  const cases: Array<[string, string]> = [
    ['Why do most invoices still get paid twice?', 'question'],
    ['73% of buyers pick a supplier before they ever call.', 'statistic'],
    ['Most teams think speed is the problem. It is not.', 'contrarian'],
    ['3 mistakes every new founder makes with pricing', 'promise'],
    ['Here’s how we cut onboarding time in half.', 'promise'],
    ['Last Tuesday a customer called us at midnight.', 'story'],
    ['I used to think cold email was dead.', 'personal'],
    ['"Just something light," said the person with biryani in their cart.', 'dialogue'],
    ['You open the dashboard and every number is green.', 'direct_address'],
    ['The invoice lands on Friday at 5 pm.', 'scene'],
    ['POV: your group chat sees your order history', 'pov'],
    ['Good onboarding is a product decision.', 'statement']
  ]
  for (const [hook, style] of cases) {
    it(`reads "${hook.slice(0, 40)}" as ${style}`, () => {
      assert.strictEqual(hookStyleOf(hook), style)
    })
  }

  it('scores variety from 0 (one style) to 1 (all different)', () => {
    assert.strictEqual(hookVariety(['Why?', 'What now?', 'How so?']), 0)
    assert.strictEqual(hookVariety(['Why is it late?', '3 ways to fix it', 'I used to think so.']), 1)
  })
})

describe('reused wording', () => {
  it('spots the same opening words, ignoring case and punctuation', () => {
    assert.ok(sameOpening("Here's the thing about pricing.", 'Heres the thing about churn'))
    assert.ok(!sameOpening('Pricing is hard.', 'Churn is hard.'))
    assert.strictEqual(openingKey('Hi.'), '')
  })

  it('counts a phrase once per idea, and never the account subject', () => {
    const pieces = [
      { group: 'a', text: "Here's the thing nobody tells you about Acme invoices." },
      { group: 'a', text: "Here's the thing nobody tells you, on X." },
      { group: 'b', text: "Here's the thing nobody tells you about payroll." },
      { group: 'c', text: "Here's the thing nobody tells you about Acme hiring." },
      { group: 'd', text: 'A different post entirely about Acme invoices and Acme pricing.' }
    ]
    const found = recurringPhrases(pieces, { exclude: 'Acme', minGroups: 3 })
    // The overlapping windows of a longer phrase are one.
    assert.deepStrictEqual(found, [{ phrase: 'heres the thing nobody tells you about', count: 3 }])
    assert.ok(!found.some(p => p.phrase.includes('acme')))
    assert.ok(usesPhrase("So here's the thing nobody tells you.", "here's the thing nobody tells you"))
  })
})

describe('post shapes', () => {
  it('reads lists, one-liners, questions and paragraphs', () => {
    assert.strictEqual(structureOf('Intro\n- one\n- two\n- three'), 'list')
    assert.strictEqual(structureOf('A.\nB.\nC.\nD.\nE.\nF.'), 'one_liners')
    assert.strictEqual(structureOf('Why?\nBecause.\nHow?\nLike this.\nWhen?\nNow.'), 'questions')
    assert.strictEqual(structureOf('One full paragraph. With two sentences.\n\nAnother one. Also two.'), 'paragraphs')
  })

  it('names a shape only when it has taken over', () => {
    const list = 'x\n- a\n- b\n- c'
    assert.deepStrictEqual(dominantStructure([list, list, list, 'Para. Two.']), { structure: 'list', count: 3, of: 4 })
    assert.strictEqual(dominantStructure([list, 'Para. Two.', list]), null)
  })
})

describe('variety brief', () => {
  const questions = Array.from({ length: 5 }, (_, i) => ({
    hook: `Why does step ${i} keep failing?`,
    body: 'x\n- a\n- b\n- c',
    ideaId: `idea-${i}`
  }))

  it('asks for an opening style the recent posts have not used, and steps away from a dominant shape', () => {
    const brief = varietyBrief({ recent: questions, casual: false, hasFigure: false, seed: 's' })
    assert.ok(brief.hookStyle && brief.hookStyle !== 'question')
    assert.notStrictEqual(brief.hookStyle, 'statistic', 'no figure, so no figure opening')
    assert.strictEqual(brief.avoidStructure?.structure, 'list')
    const text = renderVarietyBrief(brief)
    assert.match(text, /OPENING STYLE FOR THIS POST/)
    assert.match(text, /question ×5/)
    assert.match(text, /SHAPE: 5 of the author's last 5 posts/)
  })

  it('never asks for a style the preferences rule out, and leans to a favoured one', () => {
    for (const seed of ['a', 'b', 'c', 'd', 'e']) {
      const brief = varietyBrief({
        recent: questions,
        casual: false,
        hasFigure: true,
        seed,
        avoidStyles: ['contrarian', 'scene'],
        preferStyles: ['statistic']
      })
      assert.ok(!['contrarian', 'scene', 'question'].includes(brief.hookStyle!))
    }
  })

  it('leaves the post alone without history, and ignores the same idea\'s other formats', () => {
    assert.strictEqual(varietyBrief({ recent: questions.slice(0, 2), casual: false, hasFigure: false, seed: 's' }).hookStyle, null)
    const same = questions.map(q => ({ ...q, ideaId: 'one' }))
    assert.strictEqual(varietyBrief({ recent: same, ideaId: 'one', casual: false, hasFigure: false, seed: 's' }).hookStyle, null)
    assert.strictEqual(renderVarietyBrief(varietyBrief({ recent: [], casual: false, hasFigure: false, seed: 's' })), '')
  })
})

describe('post repeats by meaning', () => {
  it('compares the opening and the start of the body', () => {
    assert.strictEqual(postMeaningText({ hook: 'Hook', body: 'b'.repeat(2000) }).length, 'Hook\n'.length + 700)
    assert.deepStrictEqual(closestTo([1, 0], [[0, 1], [1, 0.1]])?.index, 1)
    assert.strictEqual(closestTo([1, 0], []), null)
  })
})

describe('measuring an edit', () => {
  const model = {
    hook: "Here's the thing about late invoices.",
    body: "Here's the thing: most teams chase payments by email! 🚀\n\nThat is slow. We built a better way.\n\n#finance #invoices #cashflow"
  }

  it('finds the change ratio and the changed passages', () => {
    assert.strictEqual(changeRatio('a b c d', 'a b c d'), 0)
    assert.ok(changeRatio('a b c d', 'w x y z') === 1)
    const hunks = diffHunks('One. Two. Three.', 'One. Second. Three.')
    assert.deepStrictEqual(hunks, [{ before: 'Two.', after: 'Second.' }])
  })

  it('recognises a cut phrase, fewer emoji, hashtags and exclamation marks', () => {
    const f = editFeatures(model, {
      hook: 'Late invoices cost more than you think.',
      body: 'Most teams chase payments by email.\n\nThat is slow. We built a better way.'
    })
    assert.ok(!f.trivial && !f.factual)
    assert.ok(f.removed.some(p => p.startsWith("here's the thing")), f.removed.join(' | '))
    assert.strictEqual(f.emojiAfter, 0)
    assert.ok(f.emojiBefore > 0 && f.hashtagsBefore === 3 && f.hashtagsAfter === 0)
    assert.ok(f.exclaimBefore === 1 && f.exclaimAfter === 0)
    assert.strictEqual(f.hookChanged, true)
  })

  it('calls punctuation fixes trivial and a changed figure or name factual', () => {
    assert.ok(editFeatures({ hook: 'Hello world', body: 'Fine text here.' }, { hook: 'Hello, world', body: 'Fine text here' }).trivial)
    const f = editFeatures(
      { hook: 'We grew 20% in 2024.', body: 'Ask Priya about it at Acme today.' },
      { hook: 'We grew 25% in 2025.', body: 'Ask Rahul about it at Globex today.' }
    )
    assert.ok(f.factual && !f.trivial)
  })

  it('keeps a phrase as the author wrote it', () => {
    assert.strictEqual(surfaceOf('heres the thing', "So — Here's the thing, really"), "here's the thing")
  })
})

describe('habits counted in code', () => {
  const edit = (id: string, subject: string, over: Partial<PatternEdit['features']>, platform = 'linkedin'): PatternEdit => ({
    signalId: id,
    subjectId: subject,
    platform,
    features: {
      changeRatio: 0.3,
      hookChanged: false,
      charsBefore: 1000,
      charsAfter: 1000,
      emojiBefore: 0,
      emojiAfter: 0,
      hashtagsBefore: 0,
      hashtagsAfter: 0,
      exclaimBefore: 0,
      exclaimAfter: 0,
      bulletsBefore: 0,
      bulletsAfter: 0,
      singularBefore: 0,
      singularAfter: 0,
      pluralBefore: 0,
      pluralAfter: 0,
      hookStyleBefore: 'statement',
      hookStyleAfter: 'statement',
      removed: [],
      added: [],
      hunks: [],
      trivial: false,
      factual: false,
      ...over
    }
  })

  it('learns a phrase cut from two posts, never from one, and never the account subject', () => {
    const one = findPatterns([edit('s1', 'p1', { removed: ["here's the thing"] })])
    assert.strictEqual(one.length, 0)
    const two = findPatterns([
      edit('s1', 'p1', { removed: ["here's the thing", 'acme cloud'] }),
      edit('s2', 'p2', { removed: ["Here's the thing", 'acme cloud'] })
    ], { exclude: 'Acme Cloud' })
    assert.deepStrictEqual(two.map(p => p.key), ['phrase:heres the thing'])
    assert.strictEqual(two[0]!.data.phrase, "here's the thing")
  })

  it('does not learn a phrase the author also wrote in elsewhere', () => {
    const found = findPatterns([
      edit('s1', 'p1', { removed: ['game changer'] }),
      edit('s2', 'p2', { removed: ['game changer'] }),
      edit('s3', 'p3', { added: ['game changer'] })
    ])
    assert.strictEqual(found.length, 0)
  })

  it('counts two edits of one post as one piece', () => {
    assert.strictEqual(
      findPatterns([edit('s1', 'p1', { removed: ['game changer'] }), edit('s2', 'p1', { removed: ['game changer'] })]).length,
      0
    )
  })

  it('learns shorter posts per platform from three edits that agree', () => {
    const found = findPatterns([
      edit('s1', 'p1', { charsAfter: 700 }),
      edit('s2', 'p2', { charsAfter: 800 }),
      edit('s3', 'p3', { charsAfter: 750 }),
      edit('s4', 'p4', { charsAfter: 700 }, 'x')
    ])
    const length = found.find(p => p.key === 'length:linkedin')
    assert.ok(length, JSON.stringify(found))
    assert.match(length!.rule, /25% shorter/)
    assert.deepStrictEqual(length!.platforms, ['linkedin'])
    assert.ok(!found.some(p => p.key === 'length:x'))
  })

  it('learns an opening style the author keeps rewriting, and ignores trivial edits', () => {
    const found = findPatterns([
      edit('s1', 'p1', { hookChanged: true, hookStyleBefore: 'question', hookStyleAfter: 'statement' }),
      edit('s2', 'p2', { hookChanged: true, hookStyleBefore: 'question', hookStyleAfter: 'scene' }),
      edit('s3', 'p3', { hookChanged: true, hookStyleBefore: 'question', hookStyleAfter: 'scene', trivial: true })
    ])
    const avoid = found.find(p => p.key === 'hook-avoid:question')
    assert.ok(avoid)
    assert.deepStrictEqual(avoid!.data.avoidHookStyles, ['question'])
    assert.strictEqual(avoid!.rule, 'Do not open on LinkedIn with a question.')
  })

  it('sees the same phrase cut from differently worded sentences', () => {
    const one = editFeatures(
      { hook: 'Routes that adapt.', body: 'Live traffic data has been a game-changer for our dispatch team. Drivers reroute early.' },
      { hook: 'Routes that adapt.', body: 'Live traffic data changed how our dispatch team works. Drivers reroute early.' }
    )
    const two = editFeatures(
      { hook: 'Cross-docking cut costs.', body: 'Cross-docking is a game-changer for fast-moving stock. Goods move within the hour.' },
      { hook: 'Cross-docking cut costs.', body: 'Cross-docking works for fast-moving stock. Goods move within the hour.' }
    )
    // Words the author kept are never counted as cut.
    assert.ok(!one.cut!.includes('dispatch team') && !one.cut!.includes('traffic data'))
    const found = findPatterns([
      { signalId: 's1', subjectId: 'p1', platform: 'linkedin', features: one },
      { signalId: 's2', subjectId: 'p2', platform: 'linkedin', features: two }
    ])
    const phrase = found.find(p => p.key.startsWith('phrase:'))
    assert.ok(phrase, found.map(p => p.key).join(', '))
    assert.strictEqual(phrase!.key, 'phrase:game changer')
    assert.strictEqual(phrase!.data.phrase, 'game-changer')
  })

  it('learns from edits that only take out emoji', () => {
    const f = editFeatures(
      { hook: 'Peak season is coming 📦', body: 'Start hiring in September 🙌 The people you train early stay.' },
      { hook: 'Peak season is coming.', body: 'Start hiring in September. The people you train early stay.' }
    )
    assert.ok(!f.trivial && !f.factual)
    const found = findPatterns([
      { signalId: 's1', subjectId: 'p1', platform: 'linkedin', features: f },
      { signalId: 's2', subjectId: 'p2', platform: 'linkedin', features: f }
    ])
    assert.ok(found.some(p => p.key === 'emoji:linkedin'))
  })

  it('never learns to avoid an opening style the author approved as written twice', () => {
    const found = findPatterns(
      [
        edit('s1', 'p1', { hookChanged: true, hookStyleBefore: 'question', hookStyleAfter: 'statement' }),
        edit('s2', 'p2', { hookChanged: true, hookStyleBefore: 'question', hookStyleAfter: 'scene' })
      ],
      {
        confirmedHooks: [
          { subjectId: 'p8', platform: 'linkedin', hook: 'Why do invoices bounce?' },
          { subjectId: 'p9', platform: 'linkedin', hook: 'What makes a buyer call back?' }
        ]
      }
    )
    assert.ok(!found.some(p => p.key === 'hook-avoid:question'))
  })

  it('learns no emoji, and nothing when the author goes both ways', () => {
    assert.ok(
      findPatterns([edit('s1', 'p1', { emojiBefore: 2 }), edit('s2', 'p2', { emojiBefore: 1 })]).some(
        p => p.key === 'emoji:linkedin' && /no emoji/.test(p.rule)
      )
    )
    assert.strictEqual(
      findPatterns([
        edit('s1', 'p1', { emojiBefore: 2 }),
        edit('s2', 'p2', { emojiBefore: 1 }),
        edit('s3', 'p3', { emojiAfter: 2 })
      ]).filter(p => p.key.startsWith('emoji')).length,
      0
    )
  })
})

describe('merging what was learned', () => {
  const now = new Date('2026-12-15T00:00:00Z')
  const signal = (id: string, subjectId: string | null, note: string | null = null): MergeSignal => ({
    id,
    kind: note ? 'post_instruction' : 'post_edit',
    subjectId,
    note
  })
  const stored = (over: Partial<StoredPreference>): StoredPreference => ({
    id: 'p1',
    key: null,
    category: 'tone',
    rule: 'Keep the tone warm and plain.',
    origin: 'learned',
    status: 'candidate',
    surfaces: [],
    platforms: [],
    data: {},
    evidence: { signals: ['old'], subjects: ['post-a'], examples: [] },
    support: 1,
    contradictions: 0,
    fromWords: false,
    userEdited: false,
    lastEvidenceAt: now,
    createdAt: now,
    ...over
  })
  const proposal = (over: Partial<Parameters<typeof mergePreferences>[0]['proposals'][number]>) => ({
    existingId: null,
    category: 'tone' as const,
    rule: 'Keep the tone warm and plain.',
    signalIds: ['s1'],
    explicit: false,
    surfaces: [],
    platforms: [],
    contradicts: [],
    ...over
  })

  it('keeps a preference seen once as a candidate, and follows it once a second piece agrees', () => {
    const first = mergePreferences({ existing: [], proposals: [proposal({})], patterns: null, signals: [signal('s1', 'post-a')], now })
    assert.strictEqual(first.upserts[0]!.status, 'candidate')
    const second = mergePreferences({
      existing: [stored({})],
      proposals: [proposal({ existingId: 'p1', signalIds: ['s2'] })],
      patterns: null,
      signals: [signal('s2', 'post-b')],
      now
    })
    assert.strictEqual(second.upserts[0]!.status, 'active')
    assert.strictEqual(second.upserts[0]!.support, 2)
  })

  it('follows a general rule the author stated in words at once', () => {
    const out = mergePreferences({
      existing: [],
      proposals: [proposal({ explicit: true, rule: 'Never open with a question.', category: 'hook' })],
      patterns: null,
      signals: [signal('s1', 'post-a', 'Never start with a question, ever')],
      now
    })
    assert.strictEqual(out.upserts[0]!.status, 'active')
    assert.ok(out.upserts[0]!.fromWords)
    assert.ok(GENERAL_CUE.test('too salesy'))
    assert.ok(!GENERAL_CUE.test('mention our Pune office'))
  })

  it('does not trust "explicit" without words that say so', () => {
    const out = mergePreferences({
      existing: [],
      proposals: [proposal({ explicit: true })],
      patterns: null,
      signals: [signal('s1', 'post-a', 'mention the Pune office')],
      now
    })
    assert.strictEqual(out.upserts[0]!.status, 'candidate')
  })

  it('never proposes what the author turned off, and never rewrites what they edited', () => {
    const off = stored({ id: 'off', status: 'off', rule: 'Keep the tone warm and plain.' })
    assert.strictEqual(
      mergePreferences({ existing: [off], proposals: [proposal({})], patterns: null, signals: [signal('s1', 'x')], now }).upserts.length,
      0
    )
    const mine = stored({ id: 'mine', userEdited: true, status: 'active', rule: 'My own words.' })
    const out = mergePreferences({
      existing: [mine],
      proposals: [proposal({ existingId: 'mine', rule: 'Something else entirely, new words.', signalIds: ['s1'], contradicts: ['mine'] })],
      patterns: null,
      signals: [signal('s1', 'x'), signal('s2', 'y')],
      now
    })
    const row = out.upserts.find(u => u.id === 'mine')!
    assert.strictEqual(row.rule, 'My own words.')
    assert.strictEqual(row.status, 'active')
  })

  it('retires a learned preference that feedback goes against as often as it supported it', () => {
    const p = stored({ status: 'active', support: 2, evidence: { signals: ['a', 'b'], subjects: ['x', 'y'], examples: [] } })
    const out = mergePreferences({
      existing: [p],
      proposals: [
        proposal({ rule: 'Use a lively, playful tone with jokes.', signalIds: ['s1', 's2'], contradicts: ['p1'] })
      ],
      patterns: null,
      signals: [signal('s1', 'post-c'), signal('s2', 'post-d')],
      now
    })
    assert.strictEqual(out.upserts.find(u => u.id === 'p1')?.status, 'retired')
  })

  it('updates a counted habit in place, and retires it when the edits stop showing it', () => {
    const pattern = {
      key: 'exclaim',
      category: 'formatting' as const,
      rule: 'Use no exclamation marks.',
      platforms: [],
      data: {},
      signals: ['s1', 's2'],
      subjects: ['a', 'b']
    }
    const created = mergePreferences({ existing: [], proposals: [], patterns: [pattern], signals: [], now })
    assert.strictEqual(created.upserts[0]!.origin, 'pattern')
    assert.strictEqual(created.upserts[0]!.status, 'active')
    const existing = stored({ id: 'e', key: 'exclaim', origin: 'pattern', status: 'active', category: 'formatting', rule: pattern.rule })
    const gone = mergePreferences({ existing: [existing], proposals: [], patterns: [], signals: [], now })
    assert.strictEqual(gone.upserts[0]!.status, 'retired')
    const notCounted = mergePreferences({ existing: [existing], proposals: [], patterns: null, signals: [], now })
    assert.strictEqual(notCounted.upserts.length, 0)
  })

  it('lets stale candidates go', () => {
    const old = stored({ lastEvidenceAt: new Date('2026-01-01T00:00:00Z') })
    assert.deepStrictEqual(mergePreferences({ existing: [old], proposals: [], patterns: null, signals: [], now }).deleteIds, ['p1'])
  })

  it('cleans rules and compares them by words', () => {
    assert.strictEqual(cleanRule('  "keep it short"  '), 'keep it short.')
    assert.strictEqual(cleanRule('See https://x.y for more'), null)
    assert.ok(ruleSimilarity('Never open with a question.', 'Do not open with a question') >= 0.5)
  })
})

describe('learned preferences in prompts', () => {
  const rule = (over: Partial<LearnedRule>): LearnedRule => ({
    id: 'r',
    category: 'hook',
    rule: 'Never open with a question.',
    origin: 'learned',
    status: 'active',
    surfaces: [],
    platforms: [],
    support: 2,
    fromWords: false,
    data: {},
    ...over
  })
  const learning: LearningContext = {
    enabled: true,
    version: 3,
    rules: [
      rule({}),
      rule({ id: 'x', category: 'formatting', rule: 'Use no hashtags on X.', platforms: ['x'] }),
      rule({ id: 'p', category: 'wording', rule: 'Never write "game changer".', data: { phrase: 'game changer' } }),
      rule({ id: 'c', category: 'tone', rule: 'Sound less salesy.', status: 'candidate', fromWords: true }),
      rule({ id: 'e', category: 'tone', rule: 'Shorter sentences.', status: 'candidate', fromWords: false })
    ],
    recent: [{ kind: 'post_instruction', note: 'make it punchier', surface: 'posts', platform: 'linkedin' }]
  }

  it('gives each surface and platform its own rules', () => {
    assert.deepStrictEqual(rulesFor(learning, 'posts', 'linkedin').map(r => r.id), ['r', 'p'])
    assert.deepStrictEqual(rulesFor(learning, 'posts', 'x').map(r => r.id), ['r', 'x', 'p'])
    assert.deepStrictEqual(rulesFor(learning, 'ideas', null).map(r => r.id), ['r'])
    assert.deepStrictEqual(rulesFor(learning, 'blogs', 'blog').map(r => r.id), ['p'])
    assert.deepStrictEqual(phrasesToAvoid(learning, 'posts', 'linkedin'), ['game changer'])
  })

  it('shows firm rules by category and said-once notes softly, never a candidate from edits alone', () => {
    const text = renderLearnedBlock(learning, 'posts', 'linkedin')
    assert.match(text, /WHAT THIS AUTHOR HAS TAUGHT US/)
    assert.match(text, /Openings:\n- Never open with a question\./)
    assert.match(text, /SAID ONCE[^\n]*\n- "make it punchier"\n- Sound less salesy\./)
    assert.ok(!text.includes('Shorter sentences'))
  })

  it('shows nothing when learning is off or empty', () => {
    assert.strictEqual(renderLearnedBlock({ ...learning, enabled: false }, 'posts', 'linkedin'), '')
    assert.strictEqual(renderLearnedBlock(undefined, 'posts', 'linkedin'), '')
    assert.strictEqual(renderLearnedBlock({ ...learning, rules: [], recent: [] }, 'posts', 'linkedin'), '')
  })
})

describe('drafting-time checks for variety and learned wording', () => {
  const base = { hook: '', body: 'A body that says something specific about invoices.', cta: null, ctaRequired: false, minCitations: 0 }

  it('blocks a post that opens the way a recent one did', () => {
    const findings = runLinter({
      ...base,
      hook: 'Most finance teams still pay invoices twice.',
      recentOpenings: ['Most finance teams still chase approvals by email.']
    })
    const found = findings.find(f => f.rule === 'repeated_opening')
    assert.ok(found)
    assert.strictEqual(found.severity, 'error')
    assert.match(found.message, /Most finance teams still chase/)
  })

  it('lets a different opening through, and a short one never counts', () => {
    const rules = (hook: string, earlier: string) =>
      runLinter({ ...base, hook, recentOpenings: [earlier] }).map(f => f.rule)
    assert.ok(!rules('Duplicate invoices cost more than you think.', 'Most finance teams still chase approvals.').includes('repeated_opening'))
    assert.ok(!rules('Here is why.', 'Here is why it works.').includes('repeated_opening'))
  })

  it('blocks wording the author took out of earlier posts, however it is cased', () => {
    const findings = runLinter({
      ...base,
      hook: 'Approvals are slow.',
      body: 'This is a Game-Changer for finance teams.',
      avoidPhrases: ['game changer', 'synergy']
    })
    const found = findings.find(f => f.rule === 'learned_phrase')
    assert.ok(found)
    assert.match(found.message, /"game changer"/)
    assert.ok(!found.message.includes('synergy'))
  })

  it('reports nothing new without the drafting-time options', () => {
    const rules = runLinter({ ...base, hook: 'Most finance teams still pay invoices twice.' }).map(f => f.rule)
    assert.ok(!rules.includes('repeated_opening') && !rules.includes('learned_phrase'))
  })

  it('keeps one repeat finding, the latest', () => {
    const first: RepeatCheck = {
      similarity: 0.8,
      finding: { rule: 'repeats_earlier_post', severity: 'error', message: 'first', passed: false }
    }
    const other = { rule: 'hook_fold', severity: 'warning' as const, message: 'x', passed: false }
    assert.deepStrictEqual(withRepeat([other], first).map(f => f.message), ['x', 'first'])
    assert.deepStrictEqual(withRepeat([other, first.finding!], { similarity: 0.5, finding: null }), [other])
    assert.deepStrictEqual(withRepeat([other], null), [other])
  })
})

describe('earlier posts a new one is held apart from', () => {
  const draft = (hook: string, ideaId: string | null) => ({
    hook,
    originalHook: hook,
    body: `${hook} body`,
    status: 'awaiting_review',
    ideaId
  })
  const ctx = context({
    account: account(),
    history: {
      drafts: [
        draft('Own idea, earlier version', 'idea-1'),
        draft('Another idea entirely', 'idea-2'),
        draft('Made from a photo', null),
        draft('   ', 'idea-3')
      ],
      ideas: [],
      rejectionReasons: []
    }
  })

  it("leaves out the idea's own posts and the post being rewritten", () => {
    assert.deepStrictEqual(earlierPostsOf(ctx, { ideaId: 'idea-1' }).map(p => p.hook), [
      'Another idea entirely',
      'Made from a photo'
    ])
    assert.deepStrictEqual(earlierPostsOf(ctx, { own: 'Made from a photo' }).map(p => p.hook), [
      'Own idea, earlier version',
      'Another idea entirely'
    ])
  })

  it('shows a media post the earlier openings, minus its own', () => {
    const text = renderMediaVariety(ctx, 'Made from a photo')
    assert.match(text, /^Earlier posts here opened like this\./)
    assert.match(text, /- "Own idea, earlier version"\n- "Another idea entirely"$/)
    assert.ok(!text.includes('Made from a photo'))
    assert.strictEqual(renderMediaVariety(context({ account: account() })), '')
  })

  it('records what the post was asked and how it opened', () => {
    const learning: LearningContext = { enabled: true, version: 4, rules: [], recent: [] }
    const guidance = draftGuidance(
      { ...ctx, learning },
      'linkedin',
      null,
      'Why do invoices get paid twice?',
      { similarity: 0.42, finding: null }
    )
    assert.deepStrictEqual(guidance, {
      hookStyleWritten: 'question',
      learnedRules: 0,
      learningVersion: 4,
      closestEarlier: 0.42
    })
  })
})

describe('learned wording and earlier openings in blogs', () => {
  const docOf = (...paragraphs: string[]): BlogDoc => ({
    type: 'doc',
    content: paragraphs.map(text => ({
      type: 'paragraph' as const,
      content: [{ type: 'text' as const, text }]
    }))
  })
  const earlier = ['Most distributors still count stock by hand at month end, and it shows.']
  const content = docOf(
    'Most distributors still count stock twice. It costs them a week.',
    'Live counts are a game-changer for buyers. Synergy follows.'
  )

  it('warns about wording the author took out, and a start an earlier piece used', () => {
    const findings = runBlogLinter({
      title: 'Stock counts',
      content,
      faq: [],
      avoidPhrases: ['game changer', 'circle back'],
      earlierOpenings: earlier
    })
    const phrase = findings.find(f => f.rule === 'learned_phrase')!
    assert.strictEqual(phrase.severity, 'warning')
    assert.match(phrase.message, /^"game changer": the author has taken this wording out of earlier pieces\./)
    const opening = findings.find(f => f.rule === 'repeated_opening')!
    assert.strictEqual(opening.severity, 'warning')
    assert.match(opening.message, /^It opens the way an earlier piece did \("Most distributors still count stock by hand/)
    // The author may keep either: neither stops the piece.
    assert.ok(!blockingFindings(findings).some(f => f.rule === 'learned_phrase' || f.rule === 'repeated_opening'))
  })

  it('says nothing without preferences or earlier pieces, or when the start differs', () => {
    const quiet = runBlogLinter({ title: 'Stock counts', content, faq: [] })
    assert.ok(!quiet.some(f => f.rule === 'learned_phrase' || f.rule === 'repeated_opening'))
    assert.strictEqual(findRepeatedOpening(docOf('Stock counts drift every month.'), earlier), null)
    assert.strictEqual(findRepeatedOpening(content, []), null)
  })

  it('finds the sentences to rewrite, and the first sentence when the start repeats', () => {
    assert.deepStrictEqual(
      findLearnedWording(
        ['Live counts are a game-changer for buyers.', 'Synergy follows.', 'Nothing here.'],
        ['game changer', 'synergy']
      ),
      [
        { sentence: 'Live counts are a game-changer for buyers.', phrases: ['game changer'] },
        { sentence: 'Synergy follows.', phrases: ['synergy'] }
      ]
    )
    assert.deepStrictEqual(findRepeatedOpening(content, earlier), {
      sentence: 'Most distributors still count stock twice.',
      earlier: earlier[0]
    })
  })

  it('hands both to the fix pass, FAQ answers included, after the truth fixes', async () => {
    const { fixesFor, qualityForFixes } = await import('../src/lib/ai/pipeline/blog-run')
    const quality = qualityForFixes({
      doc: content,
      faq: [{ question: 'Is it worth it?', answer: 'Yes. It is a game changer for small teams.' }],
      sources: [],
      authorText: '',
      authorPosts: '',
      primaryKeyword: 'stock counts',
      keywords: [],
      avoidPhrases: ['game changer'],
      earlierOpenings: earlier
    })
    assert.deepStrictEqual(quality.learned?.map(f => f.sentence), [
      'Live counts are a game-changer for buyers.',
      'It is a game changer for small teams.'
    ])
    assert.strictEqual(quality.opening?.sentence, 'Most distributors still count stock twice.')

    const fixes = fixesFor({
      judged: null,
      problems: [],
      invented: [{ sentence: 'Counts drift 40% a year.', figures: ['40%'] }],
      copied: [],
      quality: {
        attributions: [],
        quotes: [],
        weak: [],
        generic: [],
        stuffed: [],
        learned: quality.learned,
        opening: quality.opening
      }
    })
    assert.deepStrictEqual(fixes.map(f => f.sentence), [
      'Counts drift 40% a year.',
      'Live counts are a game-changer for buyers.',
      'It is a game changer for small teams.',
      'Most distributors still count stock twice.'
    ])
    assert.match(fixes[1]!.problem, /^"game changer" is wording the author has taken out of earlier pieces\./)
    assert.match(fixes[3]!.problem, /^An earlier piece on this site opened with the same words/)
  })
})
