import 'server-only'

import { db } from '@/db'
import type { CompetitorRow } from '@/db/schema'
import { isAICapable } from '@/lib/ai'
import { loadAiSkills } from '@/lib/ai-skills/server'
import { usablePage } from '@/lib/ai/agents/research/guard'
import { loadGenerationContext } from '@/lib/ai/context'
import { synthesizeCompetitorBrief } from '@/lib/ai/skills/competitor-intelligence'
import { assertWithinAiSpendLimit, withAiSpend } from '@/lib/ai/spend'
import {
  isWebSearchConfigured,
  mapConcurrently,
  searchWeb
} from '@/lib/research/web-search'
import { scrapeUrl } from '@/lib/scraper'
import { computeCompetitorsHash, nextRefreshAt } from './cache'
import { computeCoverage, planCompetitorSearches, resultBelongs } from './plan'
import {
  cancelCompetitorRefresh,
  claimCompetitorRefresh,
  finishCompetitorRefreshFailure,
  finishCompetitorRefreshSuccess,
  listCompetitors,
  type CompetitorRefreshClaim
} from './store'
import {
  COMPETITOR_PAGE_EXCERPT_CHARS,
  COMPETITOR_RESULTS_PER_QUERY,
  COMPETITOR_SEARCH_FRESHNESS_DAYS,
  type CompetitorSource
} from './types'
import { verifyCompetitorBrief } from './verify'

/**
 * Researches one identity's competitors: public search results for their
 * posts on each platform they were given for, their own website, then one
 * AI call that turns those into a brief, checked in code (./verify).
 *
 * Runs in the background only (src/jobs/competitors.ts): never during post
 * or idea generation. The claim keeps two processes from researching one
 * identity at once; a failed refresh keeps the last good brief.
 */

const SEARCH_CONCURRENCY = 4
const SITE_CONCURRENCY = 3
/** Per competitor, so one with many results cannot crowd the others out. */
const MAX_SOURCES_PER_COMPETITOR = 10

export type CompetitorResearchOutcome =
  | { status: 'refreshed'; sources: number }
  | { status: 'disabled' | 'no_competitors' | 'in_flight' | 'cancelled' }
  | { status: 'failed'; error: string }

/** A failure that would happen again on retry: retries are not spent on it. */
class PermanentResearchError extends Error {}

async function stillEnabled(accountId: string): Promise<boolean> {
  return (await loadAiSkills(accountId)).competitor_intelligence.enabled
}

async function gatherSources(
  competitors: CompetitorRow[],
  retrievedAt: string,
  abortSignal?: AbortSignal
): Promise<{ sources: CompetitorSource[]; searches: number }> {
  if (!isWebSearchConfigured) return { sources: [], searches: 0 }
  const plans = competitors.flatMap(c => planCompetitorSearches(c))
  const results = await mapConcurrently(
    plans,
    SEARCH_CONCURRENCY,
    async plan => {
      if (abortSignal?.aborted) return { plan, found: [] }
      const found = await searchWeb(plan.query, {
        freshnessDays: COMPETITOR_SEARCH_FRESHNESS_DAYS,
        resultCount: COMPETITOR_RESULTS_PER_QUERY
      })
      return { plan, found }
    }
  )

  const sources: CompetitorSource[] = []
  const seen = new Set<string>()
  const perCompetitor = new Map<string, number>()
  const websiteOf = new Map(competitors.map(c => [c.id, c.websiteUrl]))
  for (const { plan, found } of results) {
    for (const f of found) {
      if (
        !resultBelongs(
          f.url,
          plan.channel,
          websiteOf.get(plan.competitorId) ?? null
        )
      )
        continue
      const key = f.url
        .replace(/[?#].*$/, '')
        .replace(/\/$/, '')
        .toLowerCase()
      if (seen.has(key)) continue
      const n = perCompetitor.get(plan.competitorId) ?? 0
      if (n >= MAX_SOURCES_PER_COMPETITOR) continue
      seen.add(key)
      perCompetitor.set(plan.competitorId, n + 1)
      sources.push({
        ref: `S${sources.length + 1}`,
        competitorId: plan.competitorId,
        url: f.url,
        title: f.title,
        snippet: f.snippet,
        channel: plan.channel,
        ...(f.publishedAt ? { publishedAt: f.publishedAt } : {}),
        retrievedAt,
        pageRead: false
      })
    }
  }
  return { sources, searches: plans.length }
}

/** Reads each competitor's own homepage; a page that cannot be read is noted, not guessed at. */
async function readWebsites(
  competitors: CompetitorRow[],
  abortSignal?: AbortSignal
): Promise<Record<string, string>> {
  const texts: Record<string, string> = {}
  await mapConcurrently(
    competitors.filter(c => c.websiteUrl),
    SITE_CONCURRENCY,
    async c => {
      if (abortSignal?.aborted) return
      try {
        const page = await scrapeUrl(c.websiteUrl!)
        const usable = usablePage({ title: page.title, content: page.content })
        if (usable && usable.text.trim().length >= 120) {
          texts[c.id] = usable.text.slice(0, COMPETITOR_PAGE_EXCERPT_CHARS)
        }
      } catch {
        // Unreadable (blocked, down, private address): coverage says so.
      }
    }
  )
  return texts
}

async function performResearch(
  accountId: string,
  competitors: CompetitorRow[],
  claim: CompetitorRefreshClaim,
  refreshDays: number,
  abortSignal?: AbortSignal
): Promise<CompetitorResearchOutcome> {
  if (!isAICapable) {
    throw new PermanentResearchError(
      'No AI provider is configured. Set AI_GATEWAY_API_KEY or ANTHROPIC_API_KEY.'
    )
  }
  // Before any search or page read, so a user over their limit spends nothing.
  await assertWithinAiSpendLimit()

  const retrievedAt = new Date().toISOString()
  const [ctx, gathered, websiteText] = await Promise.all([
    loadGenerationContext(accountId),
    gatherSources(competitors, retrievedAt, abortSignal),
    readWebsites(competitors, abortSignal)
  ])
  const { sources, searches } = gathered

  if (sources.length === 0 && Object.keys(websiteText).length === 0) {
    throw new PermanentResearchError(
      isWebSearchConfigured
        ? 'No public content could be found for any competitor. Check their website and profile links, then refresh.'
        : 'Web search is not configured (SERPER_API_KEY), and no competitor website could be read. Add a readable website or configure search.'
    )
  }

  // Settings may have changed while searching: stop before the paid call.
  if (!(await stillEnabled(accountId))) {
    await cancelCompetitorRefresh(db, claim)
    return { status: 'cancelled' }
  }

  const promptCompetitors = competitors.map((c, i) => ({
    ref: `C${i + 1}`,
    id: c.id,
    name: c.name,
    websiteUrl: c.websiteUrl,
    profiles: c.profiles,
    notes: c.notes
  }))
  const { output, modelUsed } = await synthesizeCompetitorBrief({
    ctx,
    competitors: promptCompetitors,
    sources,
    websiteText,
    generatedAt: retrievedAt,
    abortSignal
  })

  const identityText = [
    ctx.account.bio,
    ctx.account.headline,
    ...ctx.offerings.map(o => `${o.name} ${o.description ?? ''}`)
  ]
    .filter(Boolean)
    .join('\n')
  const verified = verifyCompetitorBrief({
    output,
    competitors: promptCompetitors,
    sources,
    websiteText,
    identityText,
    generatedAt: retrievedAt
  })
  const coverage = computeCoverage(
    competitors,
    sources,
    new Set(Object.keys(websiteText))
  )

  const fetchedAt = new Date()
  // The run took minutes: do not save research the user just turned off.
  if (!(await stillEnabled(accountId))) {
    await cancelCompetitorRefresh(db, claim)
    return { status: 'cancelled' }
  }
  await finishCompetitorRefreshSuccess(db, claim, {
    brief: verified.brief,
    sources,
    coverage,
    counts: {
      ...verified.counts,
      sources: sources.length,
      websitesRead: Object.keys(websiteText).length,
      searches
    },
    competitorsHash: computeCompetitorsHash(competitors),
    competitorIds: competitors.map(c => c.id),
    modelUsed,
    fetchedAt,
    expiresAt: nextRefreshAt(fetchedAt, refreshDays)
  })
  return { status: 'refreshed', sources: sources.length }
}

/**
 * Researches an identity's competitors now, if Competitor Intelligence is on,
 * it has competitors, and no refresh is running. Spend is charged to the
 * identity ('identity'), like its other research.
 */
export async function researchCompetitors(
  accountId: string,
  options: { abortSignal?: AbortSignal } = {}
): Promise<CompetitorResearchOutcome> {
  const skills = await loadAiSkills(accountId)
  if (!skills.competitor_intelligence.enabled) return { status: 'disabled' }
  const competitors = await listCompetitors(db, accountId)
  if (competitors.length === 0) return { status: 'no_competitors' }

  const claim = await claimCompetitorRefresh(db, accountId)
  if (!claim) return { status: 'in_flight' }

  try {
    return await withAiSpend({ source: 'identity', accountId }, () =>
      performResearch(
        accountId,
        competitors,
        claim,
        skills.competitor_intelligence.refreshDays,
        options.abortSignal
      )
    )
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Competitor research failed.'
    await finishCompetitorRefreshFailure(db, claim, message, new Date(), {
      permanent: err instanceof PermanentResearchError
    }).catch(dbErr =>
      console.error(
        `Could not record failed competitor research for ${accountId}:`,
        dbErr
      )
    )
    return { status: 'failed', error: message }
  }
}
