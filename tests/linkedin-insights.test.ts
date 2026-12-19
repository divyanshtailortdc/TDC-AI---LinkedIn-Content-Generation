import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  computeExpiresAt,
  computeLinkedInContextHash,
  evaluateLinkedInInsightsStaleness,
  isLinkedInOnlyRun
} from '../src/lib/linkedin-insights/cache'
import { planLinkedInResearchQueries } from '../src/lib/linkedin-insights/queries'
import {
  LINKEDIN_INSIGHTS_TTL_MS,
  LINKEDIN_REFRESH_STALE_MS,
  type LinkedInResearchSource
} from '../src/lib/linkedin-insights/types'
import {
  verifyEvidenceClaim,
  verifyLinkedInResearchBrief,
  type VerificationSourceMapEntry
} from '../src/lib/linkedin-insights/verify'
import { buildPrompt } from '../src/lib/ai/skills/linkedin-research/prompt'
import { goldenCases, NOW } from './fixtures/generation'
import type { Goal } from '../src/db/schema'

const COMPANY = goldenCases().find(c => c.name === 'full-company')!.ctx
const REGION = { code: 'in', name: 'India' }
const RETRIEVED_AT = '2026-12-19T04:00:00.000Z'

function makeGoal(overrides: Partial<Goal>): Goal {
  return {
    ...COMPANY.goals[0]!,
    ...overrides
  }
}

function makeSource(
  overrides: Partial<LinkedInResearchSource>
): LinkedInResearchSource {
  return {
    url: 'https://reuters.com/tech/ai-ops-2026',
    title: 'AI ops adoption report 2026',
    publisher: 'Reuters',
    snippet: 'Survey finds 62% of enterprise teams consolidated monitoring tools in 2026.',
    category: 'industry_trend',
    tier: 'news',
    credibilityScore: 80,
    credibilityLabel: 'Established news',
    publishedAt: '2026-12-15',
    retrievedAt: RETRIEVED_AT,
    pageVerified: true,
    origin: 'web',
    ...overrides
  }
}

describe('LinkedIn research isolation gate', () => {
  it('recognizes strictly LinkedIn-only runs', () => {
    assert.equal(isLinkedInOnlyRun(['linkedin']), true)
    assert.equal(isLinkedInOnlyRun(['x']), false)
    assert.equal(isLinkedInOnlyRun(['instagram']), false)
    assert.equal(isLinkedInOnlyRun(['linkedin', 'x']), false)
    assert.equal(isLinkedInOnlyRun(['linkedin', 'instagram', 'facebook']), false)
    assert.equal(isLinkedInOnlyRun([]), false)
  })
})

describe('LinkedIn insights cache hash & staleness', () => {
  it('computes deterministic hashes independent of list order', () => {
    const h1 = computeLinkedInContextHash(COMPANY, REGION)
    const reversed = {
      ...COMPANY,
      offerings: [...COMPANY.offerings].reverse(),
      audiences: [...COMPANY.audiences].reverse(),
      goals: [...COMPANY.goals].reverse(),
      knowledgeDocs: [...COMPANY.knowledgeDocs].reverse()
    }
    assert.equal(computeLinkedInContextHash(reversed, REGION), h1)
  })

  it('invalidates hash when identity, region, offering, audience, or LinkedIn goal changes', () => {
    const base = computeLinkedInContextHash(COMPANY, REGION)

    assert.notEqual(
      computeLinkedInContextHash(
        { ...COMPANY, account: { ...COMPANY.account, industry: 'Healthcare SaaS' } },
        REGION
      ),
      base
    )
    assert.notEqual(
      computeLinkedInContextHash(COMPANY, { code: 'us', name: 'United States' }),
      base
    )
    assert.notEqual(
      computeLinkedInContextHash(
        {
          ...COMPANY,
          goals: [
            ...COMPANY.goals,
            makeGoal({
              id: 'li-goal-new',
              title: 'Grow inbound LinkedIn enterprise demos',
              platforms: ['linkedin'],
              isActive: true
            })
          ]
        },
        REGION
      ),
      base
    )
  })

  it('ignores non-LinkedIn-only goals when computing cache hash', () => {
    const base = computeLinkedInContextHash(COMPANY, REGION)
    const withXOnlyGoal = {
      ...COMPANY,
      goals: [
        ...COMPANY.goals,
        makeGoal({
          id: 'x-only-goal',
          title: 'Post daily X memes for reach',
          platforms: ['x'],
          isActive: true
        })
      ]
    }
    assert.equal(computeLinkedInContextHash(withXOnlyGoal, REGION), base)
  })

  it('evaluates every staleness state accurately', () => {
    const hash = 'abc123'
    const now = new Date('2026-12-19T12:00:00.000Z')
    const fetchedAt = new Date('2026-12-18T12:00:00.000Z')
    const expiresAt = computeExpiresAt(fetchedAt, LINKEDIN_INSIGHTS_TTL_MS)

    assert.equal(evaluateLinkedInInsightsStaleness(null, hash, now).reason, 'missing')
    assert.equal(
      evaluateLinkedInInsightsStaleness(
        { status: 'idle', contextHash: null, startedAt: null, fetchedAt: null, expiresAt: null, hasBrief: false },
        hash,
        now
      ).reason,
      'missing'
    )
    assert.equal(
      evaluateLinkedInInsightsStaleness(
        { status: 'ready', contextHash: hash, startedAt: fetchedAt, fetchedAt, expiresAt, hasBrief: true },
        hash,
        now
      ).isStale,
      false
    )
    assert.equal(
      evaluateLinkedInInsightsStaleness(
        { status: 'ready', contextHash: 'old-hash', startedAt: fetchedAt, fetchedAt, expiresAt, hasBrief: true },
        hash,
        now
      ).reason,
      'context_changed'
    )
    assert.equal(
      evaluateLinkedInInsightsStaleness(
        {
          status: 'ready',
          contextHash: hash,
          startedAt: fetchedAt,
          fetchedAt,
          expiresAt: new Date(now.getTime() - 1000),
          hasBrief: true
        },
        hash,
        now
      ).reason,
      'expired'
    )
    assert.equal(
      evaluateLinkedInInsightsStaleness(
        { status: 'failed', contextHash: hash, startedAt: fetchedAt, fetchedAt, expiresAt, hasBrief: true },
        hash,
        now
      ).reason,
      'failed'
    )
    assert.equal(
      evaluateLinkedInInsightsStaleness(
        {
          status: 'refreshing',
          contextHash: hash,
          startedAt: new Date(now.getTime() - 60_000),
          fetchedAt,
          expiresAt,
          hasBrief: true
        },
        hash,
        now
      ).reason,
      'refreshing'
    )
    assert.equal(
      evaluateLinkedInInsightsStaleness(
        {
          status: 'refreshing',
          contextHash: hash,
          startedAt: new Date(now.getTime() - LINKEDIN_REFRESH_STALE_MS - 1000),
          fetchedAt,
          expiresAt,
          hasBrief: true
        },
        hash,
        now
      ).reason,
      'stale_lock'
    )
  })
})

describe('LinkedIn research query planner', () => {
  it('plans diverse identity-anchored LinkedIn queries without duplicates', () => {
    const queries = planLinkedInResearchQueries(COMPANY, REGION)
    assert.ok(queries.length >= 6)
    const endpoints = new Set(queries.map(q => q.endpoint))
    const categories = new Set(queries.map(q => q.category))
    assert.ok(endpoints.has('news'))
    assert.ok(endpoints.has('search'))
    assert.ok(endpoints.has('questions'))
    assert.ok(categories.has('industry_trend'))
    assert.ok(categories.has('market_development'))
    assert.ok(categories.has('customer_problem'))
    assert.ok(categories.has('creator_content'))
    assert.ok(categories.has('hook_pattern'))

    const keys = queries.map(q => `${q.endpoint}:${q.query.toLowerCase()}`)
    assert.equal(new Set(keys).size, keys.length)
  })

  it('ignores non-LinkedIn-only goals when planning queries', () => {
    const withXGoal = {
      ...COMPANY,
      goals: [
        makeGoal({
          id: 'x-only',
          title: 'SecretXOnlyCampaignToken',
          platforms: ['x'],
          isActive: true
        })
      ]
    }
    const queries = planLinkedInResearchQueries(withXGoal, REGION)
    assert.ok(!queries.some(q => q.query.includes('SecretXOnlyCampaignToken')))
  })

  it('respects query limit', () => {
    const queries = planLinkedInResearchQueries(COMPANY, REGION, 4)
    assert.equal(queries.length, 4)
  })
})

describe('LinkedIn evidence classification & source verification', () => {
  it('keeps verified_fact when page-verified factual source and verbatim excerpt match', () => {
    const src = makeSource({})
    const map = new Map<string, VerificationSourceMapEntry>([
      [
        src.url,
        {
          source: src,
          checkedText:
            'Full article text. Survey finds 62% of enterprise teams consolidated monitoring tools in 2026 across APAC.'
        }
      ]
    ])
    const out = verifyEvidenceClaim(
      {
        proposed: 'verified_fact',
        sourceUrls: [src.url],
        excerpt: '62% of enterprise teams consolidated monitoring tools in 2026'
      },
      map,
      RETRIEVED_AT
    )
    assert.equal(out.classification, 'verified_fact')
    assert.equal(out.validSourceUrls.length, 1)
    assert.equal(out.publishedAt, '2026-12-15')
    assert.equal(out.retrievedAt, RETRIEVED_AT)
    assert.ok(out.excerpt?.includes('62%'))
  })

  it('downgrades snippet-only verified_fact to observation', () => {
    const src = makeSource({ pageVerified: false })
    const map = new Map<string, VerificationSourceMapEntry>([
      [src.url, { source: src }]
    ])
    const out = verifyEvidenceClaim(
      { proposed: 'verified_fact', sourceUrls: [src.url] },
      map,
      RETRIEVED_AT
    )
    assert.equal(out.classification, 'observation')
    assert.equal(out.downgradedFrom, 'verified_fact')
    assert.match(out.verificationNote ?? '', /snippet only/i)
  })

  it('downgrades social/forum/low-tier verified_fact to observation even if fetched', () => {
    for (const tier of ['social', 'forum', 'low', 'unrated'] as const) {
      const src = makeSource({
        url: `https://example-${tier}.com/post`,
        tier,
        pageVerified: true
      })
      const map = new Map<string, VerificationSourceMapEntry>([
        [src.url, { source: src, checkedText: 'Some checked text long enough to match.' }]
      ])
      const out = verifyEvidenceClaim(
        { proposed: 'verified_fact', sourceUrls: [src.url] },
        map,
        RETRIEVED_AT
      )
      assert.equal(out.classification, 'observation', `tier ${tier} must downgrade`)
    }
  })

  it('downgrades verified_fact when excerpt does not match checked page text verbatim', () => {
    const src = makeSource({})
    const map = new Map<string, VerificationSourceMapEntry>([
      [src.url, { source: src, checkedText: 'The article says consolidation increased modestly.' }]
    ])
    const out = verifyEvidenceClaim(
      {
        proposed: 'verified_fact',
        sourceUrls: [src.url],
        excerpt: '99% of enterprises replaced every legacy vendor overnight'
      },
      map,
      RETRIEVED_AT
    )
    assert.equal(out.classification, 'observation')
    assert.match(out.verificationNote ?? '', /verbatim/i)
  })

  it('strips fabricated URLs and downgrades to assumption when none remain', () => {
    const out = verifyEvidenceClaim(
      {
        proposed: 'verified_fact',
        sourceUrls: ['https://invented.example/nonexistent']
      },
      new Map(),
      RETRIEVED_AT
    )
    assert.equal(out.classification, 'assumption')
    assert.equal(out.validSourceUrls.length, 0)
    assert.equal(out.droppedUrls, 1)
  })

  it('verifies a complete brief and counts downgrades and valid finding references', () => {
    const verifiedSrc = makeSource({
      url: 'https://reuters.com/verified',
      pageVerified: true
    })
    const snippetSrc = makeSource({
      url: 'https://forbes.com/snippet-only',
      pageVerified: false
    })
    const { brief, counts } = verifyLinkedInResearchBrief(
      {
        summary: 'Summary text.',
        industryTrends: [
          {
            statement: 'Enterprise consolidation rose.',
            classification: 'verified_fact',
            whyItMattersNow: 'Impacts buyer budgets.',
            sourceUrls: [verifiedSrc.url],
            excerpt: 'consolidation rose sharply in Q4'
          }
        ],
        emergingTopics: [
          {
            statement: 'Snippet-based topic.',
            classification: 'verified_fact',
            whyItMattersNow: 'Needs deeper check.',
            sourceUrls: [snippetSrc.url]
          }
        ],
        customerProblems: [
          {
            statement: 'Unverified hypothesis about onboarding friction.',
            classification: 'observation',
            whyItMattersNow: 'May shape hooks.',
            sourceUrls: ['https://hallucinated.example/fake']
          }
        ],
        marketDevelopments: [],
        contentStyles: [
          {
            pattern: 'Contrarian opener',
            kind: 'hook_pattern',
            description: 'Short myth-busting opener.',
            classification: 'observation',
            sourceUrls: [snippetSrc.url]
          }
        ],
        opportunities: [
          {
            topic: 'Tool consolidation playbook',
            audienceRelevance: 'Direct CFO/CTO concern.',
            suggestedAngle: 'Concrete checklist angle.',
            classification: 'assumption',
            supportingFindingIds: ['trend-1', 'nonexistent-99'],
            sourceUrls: [verifiedSrc.url]
          }
        ]
      },
      [verifiedSrc, snippetSrc],
      { [verifiedSrc.url]: 'Report notes consolidation rose sharply in Q4 2026.' },
      {
        audienceQuestions: ['How to consolidate ops tools?', 'How to consolidate ops tools?'],
        contextSummary: {
          identityName: COMPANY.account.name,
          accountType: 'company',
          industry: COMPANY.account.industry,
          region: 'India (in)',
          offeringsCount: COMPANY.offerings.length,
          audiencesCount: COMPANY.audiences.length,
          linkedinGoalsCount: 1,
          knowledgeDocsCount: COMPANY.knowledgeDocs.length
        },
        generatedAt: RETRIEVED_AT
      }
    )

    assert.equal(brief.industryTrends[0]?.classification, 'verified_fact')
    assert.equal(brief.emergingTopics[0]?.classification, 'observation')
    assert.equal(brief.customerProblems[0]?.classification, 'assumption')
    assert.deepEqual(brief.opportunities[0]?.supportingFindingIds, ['trend-1'])
    assert.equal(brief.audienceQuestions.length, 1)
    assert.equal(counts.verifiedFacts, 1)
    assert.equal(counts.observations, 2)
    assert.equal(counts.assumptions, 2)
    assert.equal(counts.downgradedToObservation, 1)
    assert.equal(counts.downgradedToAssumption, 1)
    assert.equal(counts.droppedInvalidSources, 1)
    assert.equal(counts.sourcesPageVerified, 1)
  })
})

describe('LinkedIn research synthesis prompt', () => {
  it('labels source verification status and warns against untrusted content', () => {
    const verified = makeSource({ url: 'https://reuters.com/a', pageVerified: true })
    const snippet = makeSource({ url: 'https://techcrunch.com/b', pageVerified: false })
    const prompt = buildPrompt({
      ctx: {
        ...COMPANY,
        goals: [
          ...COMPANY.goals,
          makeGoal({
            id: 'x-secret',
            title: 'IgnoreForLinkedInXGoal',
            platforms: ['x'],
            isActive: true
          })
        ]
      },
      region: REGION,
      sources: [verified, snippet],
      pageExcerpts: { [verified.url]: 'Verified full text excerpt.' },
      audienceQuestions: ['Why do B2B buyers stall?'],
      generatedAt: NOW.toISOString()
    })
    assert.ok(prompt.includes('[PAGE VERIFIED]'))
    assert.ok(prompt.includes('[SNIPPET ONLY]'))
    assert.ok(prompt.includes('Verified full text excerpt.'))
    assert.ok(prompt.includes('Why do B2B buyers stall?'))
    assert.ok(!prompt.includes('IgnoreForLinkedInXGoal'))
  })
})
