import type { GenerationContext } from '@/lib/ai/context-blocks'
import type { Region } from '@/lib/ai/region'
import { goalServes } from '@/lib/formats'
import {
  LINKEDIN_FRESHNESS_DAYS,
  LINKEDIN_NEWS_FRESHNESS_DAYS,
  MAX_LINKEDIN_QUERIES,
  type PlannedLinkedInQuery
} from './types'

/**
 * Pure LinkedIn-specific research query planner.
 * Plans targeted searches covering:
 * - Industry trends & emerging topics
 * - Customer problems & pain points (including Google "People also ask")
 * - Market developments & brand/category news
 * - LinkedIn content styles & hook patterns
 * - Relevant creator / competitor discussions via permitted public search
 *
 * All queries are anchored to the selected identity, offerings, audience, and
 * readers' market. Zero network access so tests verify query planning directly.
 */

const clean = (value: string | null | undefined): string =>
  (value ?? '').replace(/\s+/g, ' ').trim()

function primarySegment(value: string | null | undefined): string {
  return clean((value ?? '').split(/[,;/|\n·]/)[0])
}

function truncateWords(text: string, maxWords: number): string {
  return clean(text).split(/\s+/).slice(0, maxWords).join(' ')
}

function extractIndustryAnchor(ctx: GenerationContext): string {
  const fromIndustry = primarySegment(ctx.account.industry)
  if (fromIndustry) return truncateWords(fromIndustry, 6)
  const fromHeadline = primarySegment(ctx.account.headline)
  if (fromHeadline) return truncateWords(fromHeadline, 6)
  const fromOffering = primarySegment(ctx.offerings.find(o => o.isActive)?.name)
  if (fromOffering) return truncateWords(fromOffering, 6)
  return truncateWords(clean(ctx.account.name), 5)
}

function extractAudienceRole(ctx: GenerationContext): string | null {
  const first = ctx.audiences[0]
  if (!first) return null
  const title = first.jobTitles?.map(clean).find(Boolean)
  const role = primarySegment(title) || primarySegment(first.name)
  return role ? truncateWords(role, 5) : null
}

function extractFirstPain(ctx: GenerationContext): string | null {
  for (const audience of ctx.audiences) {
    const pain = audience.painPoints?.map(clean).find(Boolean)
    if (pain) return truncateWords(pain, 8)
  }
  return null
}

function extractOfferingAnchor(ctx: GenerationContext): string | null {
  const offering = ctx.offerings.find(o => o.isActive)
  if (!offering?.name) return null
  return truncateWords(clean(offering.name), 5)
}

function withRegion(query: string, region?: Region | null): string {
  const base = clean(query)
  if (!region?.code || !region.name) return base
  if (base.toLowerCase().includes(region.name.toLowerCase())) return base
  return `${base} ${region.name}`
}

/**
 * Builds up to `limit` deduplicated LinkedIn research queries tailored to the
 * identity's business, offerings, target audience, region, and active LinkedIn goals.
 */
export function planLinkedInResearchQueries(
  ctx: GenerationContext,
  region?: Region | null,
  limit: number = MAX_LINKEDIN_QUERIES
): PlannedLinkedInQuery[] {
  const anchor = extractIndustryAnchor(ctx)
  if (!anchor) return []

  const isCompany = ctx.account.accountType === 'company'
  const brand = isCompany ? clean(ctx.account.name || ctx.account.company) : ''
  const audienceRole = extractAudienceRole(ctx)
  const pain = extractFirstPain(ctx)
  const offering = extractOfferingAnchor(ctx)
  const linkedinGoal = ctx.goals.find(g => g.isActive && goalServes(g, 'linkedin'))

  const plan: PlannedLinkedInQuery[] = []
  const seen = new Set<string>()
  const add = (item: PlannedLinkedInQuery) => {
    const normalizedQuery = clean(item.query)
    if (!normalizedQuery) return
    const key = `${item.endpoint}:${normalizedQuery.toLowerCase()}`
    if (seen.has(key)) return
    seen.add(key)
    plan.push({ ...item, query: normalizedQuery })
  }

  // 1. Industry trends & news (recent, credible press)
  add({
    query: withRegion(`${anchor} industry trends`, region),
    endpoint: 'news',
    category: 'industry_trend',
    freshnessDays: LINKEDIN_NEWS_FRESHNESS_DAYS,
    purpose: 'Track recent industry trends from dated news outlets'
  })

  // 2. Market developments (brand-anchored for companies, offering/field for people)
  if (brand && brand.toLowerCase() !== anchor.toLowerCase()) {
    add({
      query: withRegion(`${brand} news`, region),
      endpoint: 'news',
      category: 'market_development',
      freshnessDays: LINKEDIN_NEWS_FRESHNESS_DAYS,
      purpose: 'Track recent market developments involving this company'
    })
  } else if (offering && offering.toLowerCase() !== anchor.toLowerCase()) {
    add({
      query: withRegion(`${anchor} ${offering} market`, region),
      endpoint: 'news',
      category: 'market_development',
      freshnessDays: LINKEDIN_FRESHNESS_DAYS,
      purpose: 'Track market developments relevant to the identity offering'
    })
  } else {
    add({
      query: withRegion(`${anchor} market news`, region),
      endpoint: 'news',
      category: 'market_development',
      freshnessDays: LINKEDIN_NEWS_FRESHNESS_DAYS,
      purpose: 'Track recent market developments in the industry'
    })
  }

  // 3. Emerging topics & discussions
  add({
    query: withRegion(`${anchor} emerging trends report`, region),
    endpoint: 'search',
    category: 'emerging_topic',
    freshnessDays: LINKEDIN_FRESHNESS_DAYS,
    purpose: 'Find emerging topics and trade-press analyses in this field'
  })

  // 4. Customer problems & pain points (explicit audience role or pain point)
  if (pain) {
    add({
      query: withRegion(`${anchor} ${pain}`, region),
      endpoint: 'search',
      category: 'customer_problem',
      freshnessDays: LINKEDIN_FRESHNESS_DAYS,
      purpose: 'Investigate documented customer pain points and proposed solutions'
    })
  } else if (audienceRole) {
    add({
      query: withRegion(`${audienceRole} challenges ${anchor}`, region),
      endpoint: 'search',
      category: 'customer_problem',
      freshnessDays: LINKEDIN_FRESHNESS_DAYS,
      purpose: 'Identify recurring challenges faced by the target audience'
    })
  }

  // 5. People Also Ask questions around the audience's core problem
  const questionSeed = pain
    ? `${anchor} ${pain}`
    : audienceRole
      ? `${audienceRole} ${anchor} challenges`
      : `${anchor} best practices`
  add({
    query: clean(questionSeed),
    endpoint: 'questions',
    category: 'customer_problem',
    freshnessDays: 0,
    purpose: 'Capture real search questions from People Also Ask and related searches'
  })

  // 6. Goal-anchored market research (LinkedIn-serving goals only)
  if (linkedinGoal?.title) {
    const goalTopic = truncateWords(clean(linkedinGoal.title), 7)
    if (goalTopic) {
      add({
        query: withRegion(`${anchor} ${goalTopic}`, region),
        endpoint: 'search',
        category: 'emerging_topic',
        freshnessDays: LINKEDIN_FRESHNESS_DAYS,
        purpose: 'Gather timely context tied to the active LinkedIn goal'
      })
    }
  }

  // 7. Relevant creator/competitor discussions on LinkedIn via public search
  add({
    query: `site:linkedin.com/posts ${anchor}${audienceRole ? ` ${truncateWords(audienceRole, 2)}` : ''}`,
    endpoint: 'search',
    category: 'creator_content',
    freshnessDays: LINKEDIN_FRESHNESS_DAYS,
    purpose: 'Observe public LinkedIn creator topics and framing patterns (social signal only)'
  })

  // 8. LinkedIn content styles & hook patterns for this industry/B2B format
  add({
    query: `${anchor} LinkedIn content strategy hook examples`,
    endpoint: 'search',
    category: 'hook_pattern',
    freshnessDays: 365,
    purpose: 'Identify relevant LinkedIn content styles and opening hook patterns'
  })

  // 9. Community pain-point discussions (forum signal only, never verified_fact)
  add({
    query: `site:reddit.com ${anchor} ${pain ? truncateWords(pain, 4) : 'problems'}`,
    endpoint: 'search',
    category: 'customer_problem',
    freshnessDays: LINKEDIN_FRESHNESS_DAYS,
    purpose: 'Observe candid community discussions about real customer frustrations (forum signal only)'
  })

  return plan.slice(0, Math.max(1, limit))
}
