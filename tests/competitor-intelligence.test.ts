import assert from 'node:assert'
import { describe, it } from 'node:test'
import type { CompetitorBriefOutput } from '../src/lib/ai/skills/competitor-intelligence/schema'
import { buildInstructions } from '../src/lib/ai/skills/ideation/prompt'
import { buildPrompt as buildLinkedInIdeationPrompt } from '../src/lib/ai/skills/linkedin-ideation/prompt'
import {
  competitorResearchStatus,
  computeCompetitorsHash,
  manualRefreshAllowed,
  refreshDecision,
  retryDelayMs,
  type CompetitorRowState
} from '../src/lib/competitors/cache'
import {
  cleanCompetitorPayload,
  CompetitorInputError
} from '../src/lib/competitors/input'
import {
  cleanProfileLink,
  cleanPublicUrl,
  computeCoverage,
  planCompetitorSearches,
  platformOfUrl,
  profileHandle,
  resultBelongs
} from '../src/lib/competitors/plan'
import {
  renderCompetitorGapBlock,
  renderCompetitorIdeationBlock,
  type CompetitorIntel
} from '../src/lib/competitors/render'
import {
  COMPETITOR_MAX_RETRIES,
  COMPETITOR_REFRESH_STALE_MS,
  type CompetitorIntelligenceBrief,
  type CompetitorSource
} from '../src/lib/competitors/types'
import {
  figuresIn,
  stripUnsupportedSentences,
  unsupportedFigures,
  verifyCompetitorBrief
} from '../src/lib/competitors/verify'
import { account, context, goal } from './fixtures/generation'

const NOW = new Date('2026-12-01T12:00:00Z')
const minutes = (n: number) => new Date(NOW.getTime() - n * 60_000)
const days = (n: number) => new Date(NOW.getTime() - n * 86_400_000)

function row(overrides: Partial<CompetitorRowState> = {}): CompetitorRowState {
  return {
    status: 'ready',
    competitorsHash: 'h1',
    startedAt: days(2),
    fetchedAt: days(2),
    expiresAt: new Date(NOW.getTime() + 5 * 86_400_000),
    attempts: 0,
    updatedAt: days(2),
    requestedAt: null,
    hasBrief: true,
    ...overrides
  }
}

const decide = (
  r: CompetitorRowState | null,
  extra: Partial<Parameters<typeof refreshDecision>[0]> = {}
) =>
  refreshDecision({
    enabled: true,
    competitorCount: 2,
    currentHash: 'h1',
    row: r,
    refreshDays: 14,
    now: NOW,
    ...extra
  })

describe('competitor input', () => {
  it('cleans a competitor and checks each profile against its platform', () => {
    const clean = cleanCompetitorPayload({
      name: '  Acme   Analytics ',
      websiteUrl: 'acme.com/',
      profiles: [
        {
          platform: 'linkedin',
          url: 'https://www.linkedin.com/company/acme/#about'
        },
        { platform: 'x', url: '' }
      ],
      notes: ' Sells dashboards '
    })
    assert.deepStrictEqual(clean, {
      name: 'Acme Analytics',
      websiteUrl: 'https://acme.com',
      profiles: [
        { platform: 'linkedin', url: 'https://www.linkedin.com/company/acme' }
      ],
      notes: 'Sells dashboards'
    })
  })

  it('refuses what cannot be researched or is unsafe', () => {
    const bad: unknown[] = [
      { name: '', websiteUrl: 'acme.com', profiles: [] },
      { name: 'Acme', websiteUrl: null, profiles: [] },
      { name: 'Acme', websiteUrl: 'javascript:alert(1)', profiles: [] },
      { name: 'Acme', websiteUrl: 'https://user:pw@acme.com', profiles: [] },
      {
        name: 'Acme',
        profiles: [{ platform: 'linkedin', url: 'https://x.com/acme' }]
      },
      {
        name: 'Acme',
        profiles: [
          { platform: 'x', url: 'x.com/acme' },
          { platform: 'x', url: 'x.com/acme2' }
        ]
      },
      {
        name: 'Acme',
        profiles: [{ platform: 'myspace', url: 'https://myspace.com/a' }]
      }
    ]
    for (const raw of bad) {
      assert.throws(
        () => cleanCompetitorPayload(raw),
        CompetitorInputError,
        JSON.stringify(raw)
      )
    }
  })

  it('recognizes platform hosts, including subdomains, and rejects look-alikes', () => {
    assert.strictEqual(platformOfUrl('https://m.facebook.com/acme'), 'facebook')
    assert.strictEqual(platformOfUrl('https://twitter.com/acme'), 'x')
    assert.strictEqual(platformOfUrl('https://notlinkedin.com/in/a'), null)
    assert.strictEqual(platformOfUrl('https://linkedin.com.evil.io/in/a'), null)
    assert.throws(() => cleanProfileLink('youtube', 'https://vimeo.com/acme'))
    assert.throws(() => cleanPublicUrl('localhost'))
  })
})

describe('competitor search plan', () => {
  it('searches the site and only the platforms that were given', () => {
    const plans = planCompetitorSearches({
      id: 'c1',
      name: 'Acme',
      websiteUrl: 'https://www.acme.com',
      profiles: [
        {
          platform: 'linkedin',
          url: 'https://www.linkedin.com/company/acme-inc'
        },
        { platform: 'youtube', url: 'https://www.youtube.com/channel/UC123' }
      ]
    })
    assert.deepStrictEqual(
      plans.map(p => p.channel),
      ['website', 'linkedin', 'youtube']
    )
    assert.match(plans[0]!.query, /^site:acme\.com /)
    assert.match(plans[1]!.query, /acme-inc/)
    // A channel id names no handle, so the name is searched instead.
    assert.match(plans[2]!.query, /"Acme"/)
  })

  it('reads handles from profile URLs', () => {
    assert.strictEqual(
      profileHandle({
        platform: 'linkedin',
        url: 'https://linkedin.com/company/acme-inc/posts'
      }),
      'acme-inc'
    )
    assert.strictEqual(
      profileHandle({
        platform: 'youtube',
        url: 'https://youtube.com/@acmeTV'
      }),
      'acmeTV'
    )
    assert.strictEqual(
      profileHandle({
        platform: 'youtube',
        url: 'https://youtube.com/channel/UC1'
      }),
      null
    )
  })

  it('keeps only results from where they were searched', () => {
    assert.ok(
      resultBelongs('https://blog.acme.com/post', 'website', 'https://acme.com')
    )
    assert.ok(
      !resultBelongs('https://other.com/acme', 'website', 'https://acme.com')
    )
    assert.ok(
      resultBelongs('https://www.linkedin.com/posts/acme_x', 'linkedin', null)
    )
    assert.ok(!resultBelongs('https://x.com/acme/status/1', 'linkedin', null))
  })

  it('says plainly when nothing public was found on a platform', () => {
    const [coverage] = computeCoverage(
      [
        {
          id: 'c1',
          name: 'Acme',
          websiteUrl: 'https://acme.com',
          profiles: [
            { platform: 'linkedin', url: 'https://linkedin.com/company/acme' },
            { platform: 'instagram', url: 'https://instagram.com/acme' }
          ]
        }
      ],
      [source('S1', 'c1', 'linkedin', 'https://linkedin.com/posts/acme_1')],
      new Set()
    )
    assert.strictEqual(coverage!.website.status, 'unreadable')
    const ig = coverage!.platforms.find(p => p.platform === 'instagram')!
    assert.strictEqual(ig.status, 'none_found')
    assert.match(ig.note!, /No public Instagram posts were found/)
    assert.strictEqual(
      coverage!.platforms.find(p => p.platform === 'linkedin')!.sources,
      1
    )
  })
})

describe('competitor refresh scheduling', () => {
  it('never researches when the capability is off or there are no competitors', () => {
    assert.deepStrictEqual(decide(null, { enabled: false }), {
      due: false,
      reason: 'disabled'
    })
    assert.deepStrictEqual(
      decide(row({ expiresAt: days(1) }), { enabled: false }),
      {
        due: false,
        reason: 'disabled'
      }
    )
    assert.deepStrictEqual(decide(null, { competitorCount: 0 }), {
      due: false,
      reason: 'no_competitors'
    })
  })

  it('researches a new identity, an expired brief and a changed competitor list', () => {
    assert.strictEqual(decide(null).reason, 'never')
    assert.strictEqual(decide(row({ expiresAt: days(1) })).reason, 'expired')
    assert.strictEqual(decide(row(), { currentHash: 'h2' }).reason, 'changed')
    assert.deepStrictEqual(decide(row()), { due: false, reason: 'fresh' })
  })

  it('does not start a duplicate while one runs, but recovers a stale lock', () => {
    assert.deepStrictEqual(
      decide(row({ status: 'refreshing', startedAt: minutes(2) })),
      {
        due: false,
        reason: 'running'
      }
    )
    const staleMinutes = COMPETITOR_REFRESH_STALE_MS / 60_000 + 1
    assert.strictEqual(
      decide(row({ status: 'refreshing', startedAt: minutes(staleMinutes) }))
        .reason,
      'stale_lock'
    )
    // Killed every time (each takeover counts as an attempt): it waits for
    // the next period instead of being retried on every pass.
    assert.strictEqual(
      decide(
        row({
          status: 'refreshing',
          startedAt: minutes(staleMinutes),
          attempts: COMPETITOR_MAX_RETRIES
        })
      ).reason,
      'retries_exhausted'
    )
    assert.strictEqual(
      decide(
        row({
          status: 'refreshing',
          startedAt: days(15),
          attempts: COMPETITOR_MAX_RETRIES
        })
      ).reason,
      'stale_lock'
    )
  })

  it('honours a request made after the last run started, including one made during it', () => {
    assert.strictEqual(
      decide(row({ requestedAt: minutes(1) })).reason,
      'requested'
    )
    // Requested before the last run started: already served.
    assert.strictEqual(decide(row({ requestedAt: days(3) })).reason, 'fresh')
    // Requested while a run was going: served by the next pass once it ends.
    assert.strictEqual(
      decide(
        row({
          startedAt: minutes(10),
          updatedAt: minutes(5),
          requestedAt: minutes(7)
        })
      ).reason,
      'requested'
    )
  })

  it('retries failures with backoff, then waits for the next period', () => {
    assert.strictEqual(retryDelayMs(1), 30 * 60_000)
    assert.strictEqual(retryDelayMs(2), 60 * 60_000)
    assert.strictEqual(retryDelayMs(3), 120 * 60_000)
    assert.strictEqual(
      decide(row({ status: 'failed', attempts: 1, updatedAt: minutes(10) }))
        .reason,
      'backoff'
    )
    assert.strictEqual(
      decide(row({ status: 'failed', attempts: 1, updatedAt: minutes(31) }))
        .reason,
      'retry'
    )
    assert.strictEqual(
      decide(row({ status: 'failed', attempts: 2, updatedAt: minutes(45) }))
        .reason,
      'backoff'
    )
    assert.strictEqual(
      decide(
        row({
          status: 'failed',
          attempts: COMPETITOR_MAX_RETRIES,
          updatedAt: days(1)
        })
      ).reason,
      'retries_exhausted'
    )
    assert.strictEqual(
      decide(
        row({
          status: 'failed',
          attempts: COMPETITOR_MAX_RETRIES,
          updatedAt: days(15)
        })
      ).reason,
      'retry'
    )
  })

  it('limits manual refreshes', () => {
    assert.strictEqual(
      manualRefreshAllowed(
        row({ status: 'refreshing', startedAt: minutes(1) }),
        NOW
      ).allowed,
      false
    )
    assert.strictEqual(
      manualRefreshAllowed(row({ fetchedAt: minutes(3) }), NOW).allowed,
      false
    )
    assert.strictEqual(
      manualRefreshAllowed(row({ fetchedAt: minutes(30) }), NOW).allowed,
      true
    )
    assert.strictEqual(manualRefreshAllowed(null, NOW).allowed, true)
  })

  it('hashes the configured competitors independent of order and case', () => {
    const a = {
      id: 'a',
      name: 'Acme',
      websiteUrl: 'https://acme.com',
      profiles: [],
      notes: ''
    }
    const b = {
      id: 'b',
      name: 'Beta',
      websiteUrl: null,
      profiles: [{ platform: 'x' as const, url: 'https://x.com/beta' }]
    }
    assert.strictEqual(
      computeCompetitorsHash([a, b]),
      computeCompetitorsHash([b, { ...a, name: ' ACME ' }])
    )
    assert.notStrictEqual(
      computeCompetitorsHash([a, b]),
      computeCompetitorsHash([a])
    )
  })

  it('marks competitors added or edited after the research as pending', () => {
    const brief = { competitorIds: ['a'], fetchedAt: days(1) }
    assert.strictEqual(
      competitorResearchStatus({ id: 'a', updatedAt: days(2) }, brief),
      'researched'
    )
    assert.strictEqual(
      competitorResearchStatus({ id: 'a', updatedAt: minutes(1) }, brief),
      'pending'
    )
    assert.strictEqual(
      competitorResearchStatus({ id: 'b', updatedAt: days(2) }, brief),
      'pending'
    )
    assert.strictEqual(
      competitorResearchStatus({ id: 'a', updatedAt: days(2) }, null),
      'never'
    )
  })
})

function source(
  ref: string,
  competitorId: string,
  channel: CompetitorSource['channel'],
  url: string,
  snippet = ''
): CompetitorSource {
  return {
    ref,
    competitorId,
    url,
    title: `${ref} title`,
    snippet,
    channel,
    retrievedAt: NOW.toISOString(),
    pageRead: false
  }
}

function modelOutput(
  overrides: Partial<CompetitorBriefOutput> = {}
): CompetitorBriefOutput {
  return {
    summary: 'Acme posts product tutorials. Acme grew 300% last year.',
    competitors: [
      {
        competitorRef: 'C1',
        overview: 'A dashboard vendor.',
        positioning: 'Speed first.',
        messaging: 'Ship faster.',
        themes: [
          {
            title: 'Tutorials',
            detail: 'Weekly how-to posts.',
            evidence: 'observation',
            sourceRefs: ['S1']
          },
          {
            title: 'Made-up',
            detail: 'Cites a source that does not exist.',
            evidence: 'observation',
            sourceRefs: ['S99']
          }
        ],
        formats: [],
        audienceProblems: [],
        engagementNote: 'Their posts get 5,000 likes each.',
        limitations: []
      }
    ],
    topThemes: [
      {
        title: 'Onboarding',
        detail: 'Acme has 12,500 customers.',
        evidence: 'observation',
        sourceRefs: ['S1']
      }
    ],
    emergingTopics: [],
    contentPatterns: [],
    audienceInsights: [],
    overlookedTopics: [
      {
        title: 'Pricing',
        detail: 'Nobody explains total cost.',
        evidence: 'assumption',
        sourceRefs: []
      }
    ],
    opportunities: [
      {
        opportunity: 'Explain total cost of ownership',
        whyItMatters: 'Buyers ask about it.',
        competitorDifferentiation: 'Competitors avoid pricing.',
        uniqueAngle: 'Open numbers from our own work.',
        audienceRelevance: 'Finance leads.',
        evidence: 'observation',
        sourceRefs: []
      },
      {
        opportunity: 'Claim 40% savings',
        whyItMatters: 'Big number.',
        competitorDifferentiation: 'None.',
        uniqueAngle: 'Bold.',
        audienceRelevance: 'All.',
        evidence: 'assumption',
        sourceRefs: []
      }
    ],
    recommendedAngles: [],
    ...overrides
  }
}

describe('competitor brief verification', () => {
  it('finds figures but not years or single digits', () => {
    assert.deepStrictEqual(
      figuresIn('In 2025 they posted 3 tips, 40% more, 12,500 users'),
      ['40%', '12,500']
    )
    assert.deepStrictEqual(
      unsupportedFigures(
        '12,500 users and 40 percent',
        'They have 12500 users; up 40%'
      ),
      []
    )
    assert.deepStrictEqual(
      unsupportedFigures('25 posts', 'They wrote 2500 posts'),
      ['25']
    )
    assert.deepStrictEqual(
      stripUnsupportedSentences('Good. They grew 300%. Fine.', 'nothing'),
      {
        text: 'Good. Fine.',
        removed: 1
      }
    )
  })

  it('never lets an unsupported finding, figure or engagement claim through', () => {
    const { brief, counts } = verifyCompetitorBrief({
      output: modelOutput(),
      competitors: [
        { ref: 'C1', id: 'id-1', name: 'Acme' },
        { ref: 'C2', id: 'id-2', name: 'Beta' }
      ],
      sources: [
        source(
          'S1',
          'id-1',
          'linkedin',
          'https://linkedin.com/posts/acme_1',
          'Acme weekly tutorial'
        )
      ],
      websiteText: {},
      identityText: '',
      generatedAt: NOW.toISOString()
    })
    // The summary keeps its supported sentence only.
    assert.strictEqual(brief.summary, 'Acme posts product tutorials.')
    const acme = brief.competitors.find(c => c.competitorId === 'id-1')!
    assert.strictEqual(acme.themes[0]!.classification, 'observation')
    assert.deepStrictEqual(acme.themes[0]!.sourceUrls, [
      'https://linkedin.com/posts/acme_1'
    ])
    // A finding citing a made-up source is downgraded, not presented as observed.
    assert.strictEqual(acme.themes[1]!.classification, 'assumption')
    assert.deepStrictEqual(acme.themes[1]!.sourceUrls, [])
    assert.strictEqual(
      acme.engagementNote,
      null,
      'engagement figures need a source'
    )
    // A figure no source shows removes its finding.
    assert.deepStrictEqual(brief.topThemes, [])
    // Opportunities: the unsupported figure goes; the observation without sources becomes an assumption.
    assert.deepStrictEqual(
      brief.opportunities.map(o => [o.id, o.opportunity, o.classification]),
      [['O1', 'Explain total cost of ownership', 'assumption']]
    )
    // A competitor the model skipped still appears, saying nothing was found.
    const beta = brief.competitors.find(c => c.competitorId === 'id-2')!
    assert.match(beta.overview, /Not enough public content/)
    assert.deepStrictEqual(beta.themes, [])
    assert.ok((counts.droppedSourceRefs ?? 0) >= 1)
    assert.ok((counts.downgradedToAssumption ?? 0) >= 2)
    assert.ok((counts.droppedUnsupportedFigures ?? 0) >= 3)
  })

  it('keeps figures and engagement notes the sources do show', () => {
    const { brief } = verifyCompetitorBrief({
      output: modelOutput({
        competitors: [
          {
            competitorRef: 'C1',
            overview: 'A dashboard vendor.',
            positioning: '',
            messaging: '',
            themes: [],
            formats: [],
            audienceProblems: [],
            engagementNote: 'S1 shows 5,000 reactions on one tutorial.',
            limitations: []
          }
        ]
      }),
      competitors: [{ ref: 'C1', id: 'id-1', name: 'Acme' }],
      sources: [
        source(
          'S1',
          'id-1',
          'linkedin',
          'https://linkedin.com/posts/acme_1',
          '5,000 reactions · 12,500 customers'
        )
      ],
      websiteText: {},
      identityText: '',
      generatedAt: NOW.toISOString()
    })
    assert.strictEqual(
      brief.competitors[0]!.engagementNote,
      'S1 shows 5,000 reactions on one tutorial.'
    )
    assert.strictEqual(brief.topThemes.length, 1)
  })
})

function intel(): CompetitorIntel {
  const brief: CompetitorIntelligenceBrief = {
    summary: 'Competitors post tutorials.',
    competitors: [
      {
        competitorId: 'id-1',
        name: 'Acme',
        overview: '',
        positioning: '',
        messaging: '',
        themes: [
          {
            title: 'Tutorials',
            detail: 'Weekly how-tos.',
            classification: 'observation',
            sourceUrls: []
          }
        ],
        formats: [],
        audienceProblems: [],
        engagementNote: null,
        limitations: []
      }
    ],
    topThemes: [],
    emergingTopics: [],
    contentPatterns: [],
    audienceInsights: [],
    overlookedTopics: [
      {
        title: 'Pricing',
        detail: 'Nobody explains cost.',
        classification: 'assumption',
        sourceUrls: []
      }
    ],
    opportunities: [
      {
        id: 'O1',
        opportunity: 'Explain total cost',
        whyItMatters: 'Buyers ask.',
        competitorDifferentiation: 'They avoid pricing.',
        uniqueAngle: 'Open numbers.',
        audienceRelevance: 'Finance leads.',
        classification: 'assumption',
        sourceUrls: []
      }
    ],
    recommendedAngles: [],
    generatedAt: NOW.toISOString()
  }
  return {
    brief,
    coverage: [
      {
        competitorId: 'id-1',
        name: 'Acme',
        website: { status: 'not_given' },
        platforms: [{ platform: 'linkedin', status: 'none_found', sources: 0 }],
        webSources: 0
      }
    ],
    fetchedAt: NOW.toISOString()
  }
}

describe('competitor prompt blocks', () => {
  it('render nothing without research', () => {
    assert.strictEqual(renderCompetitorIdeationBlock(null, ['linkedin']), '')
    assert.strictEqual(renderCompetitorGapBlock(undefined), '')
  })

  it('summarize the research as background, never evidence', () => {
    const block = renderCompetitorIdeationBlock(intel(), ['linkedin'])
    assert.match(block, /COMPETITOR LANDSCAPE/)
    assert.match(block, /never evidence/)
    assert.match(block, /never name a competitor/)
    assert.match(block, /Tutorials: Weekly how-tos\./)
    assert.match(block, /Pricing: Nobody explains cost\. \(inferred\)/)
    assert.match(block, /LinkedIn: no public competitor posts found/)
    assert.ok(block.length <= 3200)
    assert.match(renderCompetitorGapBlock(intel()), /Acme: Tutorials/)
  })

  it('leave the ideation prompts unchanged when competitor intelligence is off', () => {
    const ctx = context({ account: account(), goal: goal() })
    const withIntel = { ...ctx, competitorIntel: intel() }
    // The generic ideation instructions.
    const plain = buildInstructions(ctx)
    assert.ok(!plain.includes('COMPETITOR LANDSCAPE'))
    assert.strictEqual(
      buildInstructions({ ...ctx, competitorIntel: undefined }),
      plain
    )
    assert.ok(buildInstructions(withIntel).includes('COMPETITOR LANDSCAPE'))
    // The LinkedIn-only ideation prompt.
    const input = { ctx, targetCount: 5 }
    const li = buildLinkedInIdeationPrompt(input)
    assert.ok(!li.includes('<competitor_landscape>'))
    const liWith = buildLinkedInIdeationPrompt({ ...input, ctx: withIntel })
    assert.ok(liWith.includes('<competitor_landscape>'))
    assert.strictEqual(
      liWith.replace(
        /\n<competitor_landscape>[\s\S]*?<\/competitor_landscape>\n/,
        ''
      ),
      li
    )
  })
})
