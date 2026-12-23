import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { analyzeLinkedInContent } from '../src/lib/linkedin-analytics/analyze'
import {
  engagementRate,
  hasAnyEngagementMetric,
  sanitizeMetricValue,
  totalEngagement
} from '../src/lib/linkedin-analytics/metrics'
import {
  ALL_HOOK_FORMULAS,
  classifyLinkedInHook,
  measureHookDiversity,
  opensWithQuestionLine,
  selectHookFormulasForGoal
} from '../src/lib/linkedin-hooks/formulas'
import { runLinkedInHumanizerLint } from '../src/lib/linkedin-lint/humanizer'
import { guardLinkedInGoalSuggestions } from '../src/lib/ai/skills/linkedin-goals/guard'
import { guardLinkedInIdeas } from '../src/lib/ai/skills/linkedin-ideation/guard'
import {
  evaluateJudgeVerdict,
  isLinkedInJudgeEnabled
} from '../src/lib/ai/skills/linkedin-judge/severity'
import { JUDGE_CRITERIA } from '../src/lib/ai/skills/linkedin-judge/schema'
import { goldenCases } from './fixtures/generation'

const COMPANY = goldenCases().find(c => c.name === 'full-company')!.ctx

describe('Phase 2: LinkedIn analytics & manual metrics', () => {
  it('never fabricates missing metrics and validates user input', () => {
    assert.equal(hasAnyEngagementMetric({ impressions: null, reactions: null, comments: null, shares: null }), false)
    assert.equal(totalEngagement({ reactions: null, comments: null, shares: null }), null)
    assert.equal(engagementRate({ impressions: 1000, reactions: null, comments: null, shares: null }), null)
    assert.equal(engagementRate({ impressions: 0, reactions: 10, comments: 2, shares: 1 }), null)
    assert.equal(engagementRate({ impressions: 1000, reactions: 40, comments: 10, shares: 5 }), 0.055)
    assert.equal(sanitizeMetricValue(''), null)
    assert.equal(sanitizeMetricValue(null), null)
    assert.equal(sanitizeMetricValue(250), 250)
    assert.throws(() => sanitizeMetricValue(-5))
    assert.throws(() => sanitizeMetricValue(12.5))
  })

  it('labels insights as content-pattern analysis when no metrics exist', () => {
    const report = analyzeLinkedInContent({
      drafts: [
        {
          id: 'd1',
          status: 'approved',
          hook: 'We cut onboarding time by 42% after removing three approvals.',
          body: 'Here is what changed in Q3 across our implementation team.',
          topic: 'onboarding efficiency',
          wasEdited: false,
          isPublished: true
        },
        {
          id: 'd2',
          status: 'rejected',
          hook: 'Have you ever wondered why teams stall?',
          body: 'Generic thoughts without evidence.',
          topic: 'generic leadership',
          wasEdited: true,
          isPublished: false
        }
      ],
      samples: [{ content: 'Strong sample', performedWell: true }]
    })

    assert.equal(report.analysisMode, 'content_pattern_analysis')
    assert.match(report.analysisLabel, /content-pattern/i)
    assert.equal(report.engagement.totalImpressions, null)
    assert.equal(report.engagement.avgEngagementRate, null)
    assert.equal(report.reviewBehavior.approved, 1)
    assert.equal(report.reviewBehavior.rejected, 1)
    assert.ok(report.recommendations.writingImprovements.some(r => /manual impressions/i.test(r)))
  })

  it('switches to performance_analysis and tracks manual vs automatic sources', () => {
    const report = analyzeLinkedInContent({
      drafts: [
        {
          id: 'd1',
          status: 'published',
          hook: '$873.47 spent testing two outbound sequences last month.',
          body: 'Same offer. Same list size. Only variable was the first line.',
          topic: 'outbound tests',
          wasEdited: false,
          isPublished: true,
          metrics: {
            source: 'manual',
            impressions: 2000,
            reactions: 80,
            comments: 20,
            shares: 10,
            recordedAt: '2026-12-18T00:00:00.000Z'
          }
        },
        {
          id: 'd2',
          status: 'published',
          hook: 'R.I.P. bloated discovery decks.',
          body: 'Cause of death: buyers already read the docs before the call.',
          topic: 'sales decks',
          wasEdited: true,
          isPublished: true,
          metrics: {
            source: 'automatic',
            impressions: 4000,
            reactions: 200,
            comments: 40,
            shares: 20,
            recordedAt: '2026-12-18T00:00:00.000Z'
          }
        }
      ],
      samples: []
    })

    assert.equal(report.analysisMode, 'performance_analysis')
    assert.equal(report.metricsCoverage.withManualMetrics, 1)
    assert.equal(report.metricsCoverage.withAutomaticMetrics, 1)
    assert.equal(report.engagement.totalImpressions, 6000)
    assert.equal(report.strongTopics[0]?.topic, 'sales decks')
  })
})

describe('Phase 3: LinkedIn goals & ideation guards', () => {
  it('deduplicates LinkedIn goal suggestions and drops invalid URLs', () => {
    const result = guardLinkedInGoalSuggestions(
      [
        {
          title: 'Build enterprise ops authority on LinkedIn',
          objectiveType: 'authority',
          keyMessage: 'Simple message.',
          desiredAction: 'Save the checklist.',
          targetUrl: 'https://invented.example/fake',
          measurementHint: 'Saves per post',
          basedOn: 'Research trend-1',
          evidenceSource: 'research'
        },
        {
          title: 'Grow enterprise ops authority on LinkedIn',
          objectiveType: 'awareness',
          keyMessage: 'Duplicate paraphrase.',
          desiredAction: '',
          targetUrl: '',
          measurementHint: 'Impressions',
          basedOn: 'Profile',
          evidenceSource: 'profile'
        },
        {
          title: 'Existing Goal Title',
          objectiveType: 'lead_gen',
          keyMessage: 'Already exists.',
          desiredAction: '',
          targetUrl: '',
          measurementHint: 'Comments',
          basedOn: 'Profile',
          evidenceSource: 'profile'
        }
      ],
      {
        existingGoals: ['Existing Goal Title'],
        allowedUrls: new Set(['https://acme.example']),
        objectives: ['authority', 'awareness', 'lead_gen']
      }
    )

    assert.equal(result.kept.length, 1)
    assert.equal(result.kept[0]?.targetUrl, '')
    assert.equal(result.droppedDuplicates, 2)
    assert.equal(result.droppedInvalidUrls, 1)
  })

  it('guards LinkedIn ideas against repeats, generic titles, unverified stats, and fake stories', () => {
    const result = guardLinkedInIdeas(
      [
        {
          topic: 'Why AI matters',
          targetAudience: 'CTOs',
          contentObjective: 'saves',
          angle: 'Broad overview',
          contentStyle: 'educational',
          hookDirection: 'Lead with bold line',
          suggestedHookFormula: 'F8',
          storySpine: { moment: 'm', tension: 't', turn: 'u', evidence: 'e', takeaway: 'k' },
          whyNow: 'Now',
          supportingEvidence: [],
          suggestedCta: 'Ask question',
          relatedGoal: 'Goal A',
          needsPersonalInput: false
        },
        {
          topic: 'Three Q4 monitoring tool consolidations that cut alert noise',
          targetAudience: 'VP Engineering',
          contentObjective: 'comments',
          angle: 'Specific operational change',
          contentStyle: 'industry_insight',
          hookDirection: 'Odd-precision figure',
          suggestedHookFormula: 'F7',
          storySpine: {
            moment: 'Last week a client cried during our call',
            tension: 'Alerts tripled',
            turn: 'Consolidated tools',
            evidence: 'Grounded report',
            takeaway: 'Keep one source of truth'
          },
          whyNow: 'Budget planning season',
          supportingEvidence: [
            {
              claim: '99% of enterprises quit Slack overnight',
              classification: 'verified_fact',
              sourceUrl: 'https://invented.example/stats'
            }
          ],
          suggestedCta: 'Which tool overlapped most for your team?',
          relatedGoal: 'Goal A',
          needsPersonalInput: false
        },
        {
          topic: 'Three Q4 monitoring tool consolidations cut alert noise',
          targetAudience: 'VP Engineering',
          contentObjective: 'comments',
          angle: 'Duplicate',
          contentStyle: 'business_lesson',
          hookDirection: 'Duplicate',
          suggestedHookFormula: 'F7',
          storySpine: { moment: 'm', tension: 't', turn: 'u', evidence: 'e', takeaway: 'k' },
          whyNow: 'Now',
          supportingEvidence: [],
          suggestedCta: 'CTA',
          relatedGoal: 'Goal A',
          needsPersonalInput: false
        }
      ],
      {
        recentTopics: [],
        allowedSourceUrls: new Set(['https://reuters.com/verified']),
        verifiedSourceUrls: new Set(['https://reuters.com/verified']),
        allowedGoalTitles: new Set(['Goal A'])
      }
    )

    assert.equal(result.droppedGeneric, 1)
    assert.equal(result.droppedRepeated, 1)
    assert.equal(result.droppedInvalidUrls, 1)
    assert.equal(result.downgradedEvidence, 1)
    assert.equal(result.flaggedForPersonalInput, 1)
    assert.equal(result.ideas.length, 1)
    assert.equal(result.ideas[0]?.needsPersonalInput, true)
    assert.equal(result.ideas[0]?.supportingEvidence[0]?.classification, 'assumption')
  })
})

describe('Phase 4: Hook formulas F1-F20, Humanizer lint & opt-in Judge', () => {
  it('defines all 20 formulas and rotates them without comment-gate or question openers by default', () => {
    assert.equal(ALL_HOOK_FORMULAS.length, 20)
    const selected = selectHookFormulasForGoal('educate', ['F7'], { count: 5 })
    assert.equal(selected.length, 5)
    assert.ok(!selected.some(f => f.id === 'F6'))
    assert.ok(!selected.some(f => f.isQuestionOpener))
    assert.notEqual(selected[0]?.id, 'F7')

    const classified = classifyLinkedInHook('R.I.P. bloated onboarding decks.\nCause of death: buyers test self-serve first.')
    assert.equal(classified.formulaId, 'F2')
    assert.equal(opensWithQuestionLine('Why do teams stall?'), true)
    assert.equal(measureHookDiversity(['F2', 'F7', 'F2']).diversityRatio, 0.67)
  })

  it('catches AI-tells, negative parallelism, [MY TAKE], sincerity markers, and excess em dashes deterministically', () => {
    const badDraft = `Let me be honest — this is a game-changer — wait no — it's crucial — really!

In today's fast-paced world, leveraging robust holistic frameworks empowers seamless transformation of the landscape.

It's not just software, it's a mindset. Stop guessing, start scaling.

[MY TAKE: add real opinion here]

Faster, cheaper, better. Stronger, smarter, quicker. Clearer, leaner, sharper.

What do you think? Comment YES if you agree!`

    const result = runLinkedInHumanizerLint(badDraft, { hasSuppliedPersonalStory: false })
    assert.equal(result.passesTarget, false)
    assert.ok(result.severe.some(i => i.code === 'forbidden_my_take_placeholder'))
    assert.ok(result.severe.some(i => i.code === 'vocab_density_severe'))
    assert.ok(result.all.some(i => i.category === 'negative_parallelism'))
    assert.ok(result.all.some(i => i.category === 'announced_sincerity'))
    assert.ok(result.all.some(i => i.category === 'hollow_triad'))
    assert.ok(result.all.some(i => i.category === 'em_dash_density'))
    assert.ok(result.all.some(i => i.code === 'close_engagement_bait'))
  })

  it('allows natural human prose with 1-2 em dashes and concrete specifics (no over-correction)', () => {
    const cleanDraft = `On 14 March we removed two approval steps from our client onboarding flow.

Our setup time dropped from 11 days to 4 days — without adding headcount.

The team still ran the same security check, and finance reviewed invoices every Friday. We just stopped waiting for three calendar slots before sending the kickoff checklist.

Which single approval step in your workflow takes the longest to schedule?`

    const result = runLinkedInHumanizerLint(cleanDraft, {
      hasSuppliedPersonalStory: true,
      suppliedFigures: ['14', '11', '4']
    })
    assert.equal(result.severe.length, 0)
    assert.equal(result.passesTarget, true)
    assert.ok(result.score >= 90)
  })

  it('keeps the judge opt-in and computes severity deterministically in code', () => {
    assert.equal(isLinkedInJudgeEnabled(COMPANY.prefs), false)
    assert.equal(
      isLinkedInJudgeEnabled({ constraints: { linkedin_judge_enabled: true } }),
      true
    )

    const cleanHumanizer = runLinkedInHumanizerLint(
      'In Q3 2026 our team cut deployment waits by 30% by batching releases once a day.\n\nReaders saved the checklist because it took 10 minutes to run.',
      { hasSuppliedPersonalStory: true, suppliedFigures: ['30%'] }
    )
    const verdict = evaluateJudgeVerdict(
      {
        criteria: JUDGE_CRITERIA.map(c => ({
          criterion: c,
          score: c === 'evidence_accuracy' ? 3 : 4,
          note: 'Checked.'
        })),
        overallSummary: 'Solid except one unverified detail.',
        needsHumanPerspective: true,
        humanReviewReason: 'Add owner view on release cadence.'
      },
      cleanHumanizer
    )

    // Evidence accuracy === 3 MUST be deterministically severe.
    assert.equal(verdict.severe.length, 1)
    assert.equal(verdict.severe[0]?.criterion, 'evidence_accuracy')
    assert.equal(verdict.passesTarget, false)
    assert.ok(verdict.needsHumanReview.includes('Add owner view on release cadence.'))
  })
})
