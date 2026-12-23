import 'server-only'

import { db } from '@/db'
import { env } from '~/env'
import { isAICapable } from '@/lib/ai'
import { loadGenerationContext, type GenerationContext } from '@/lib/ai/context'
import { inferRegion } from '@/lib/ai/region'
import { assertWithinAiSpendLimit, withAiSpend } from '@/lib/ai/spend'
import type { AiSpendSource } from '@/lib/ai/spend-sources'
import { ResearchAgentError, runResearchAgent } from '@/lib/ai/agents/research'
import { usablePage } from '@/lib/ai/agents/research/guard'
import { synthesizeLinkedInBrief } from '@/lib/ai/skills/linkedin-research'
import { goalServes } from '@/lib/formats'
import {
  isWebSearchConfigured,
  mapConcurrently,
  searchNews,
  searchQuestions,
  searchWeb,
  type Finding
} from '@/lib/research/web-search'
import {
  ownHosts,
  rateSource,
  screenFindings,
  type SourceTier
} from '@/lib/research/source-credibility'
import { scrapeUrl } from '@/lib/scraper'
import { computeExpiresAt, computeLinkedInContextHash } from './cache'
import { planLinkedInResearchQueries } from './queries'
import {
  claimLinkedInRefresh,
  finishLinkedInRefreshFailure,
  finishLinkedInRefreshSuccess,
  getLinkedInInsightsRow,
  stalenessOfRow
} from './store'
import {
  LINKEDIN_RESULTS_PER_QUERY,
  MAX_PAGES_TO_VERIFY,
  type LinkedInInsightsView,
  type LinkedInResearchCategory,
  type LinkedInResearchCounts,
  type LinkedInResearchSource,
  type PlannedLinkedInQuery
} from './types'
import { normalizeResearchUrl, verifyLinkedInResearchBrief } from './verify'

/**
 * Orchestrates LinkedIn Research & Content Intelligence for one identity.
 * Reuses existing Serper, Jina/scrapeUrl, research agent, runSkill, AI Gateway,
 * Knowledge Base, credibility rating, and spend-limit infrastructure.
 */

const SEARCH_CONCURRENCY = 4
const VERIFY_CONCURRENCY = 3
const PAGE_EXCERPT_LIMIT = 4000
const MAX_KNOWLEDGE_SOURCES = 6

const VERIFIABLE_TIERS = new Set<SourceTier>([
  'official',
  'news',
  'industry',
  'reference',
  'unrated'
])

export type RefreshOutcome =
  | {
      status: 'refreshed'
      view: LinkedInInsightsView
    }
  | {
      status: 'skipped_fresh' | 'skipped_in_flight'
      view: LinkedInInsightsView
    }
  | {
      status: 'failed'
      error: string
      view: LinkedInInsightsView
    }

function toView(
  accountId: string,
  row: Awaited<ReturnType<typeof getLinkedInInsightsRow>>,
  currentContextHash: string,
  now: Date
): LinkedInInsightsView {
  const staleness = stalenessOfRow(row, currentContextHash, now)
  return {
    accountId,
    status: row?.status ?? 'idle',
    contextHash: row?.contextHash ?? null,
    brief: row?.brief ?? null,
    sources: row?.sources ?? [],
    queries: row?.queries ?? [],
    counts: row?.counts ?? {},
    modelUsed: row?.modelUsed ?? null,
    error: row?.error ?? null,
    startedAt: row?.startedAt?.toISOString() ?? null,
    fetchedAt: row?.fetchedAt?.toISOString() ?? null,
    expiresAt: row?.expiresAt?.toISOString() ?? null,
    staleness: {
      isStale: staleness.isStale,
      reason: staleness.reason,
      ageMs: staleness.ageMs
    }
  }
}

/** Loads the identity's current LinkedIn research cache and staleness status. */
export async function getLinkedInInsightsView(
  accountId: string,
  ctx?: GenerationContext
): Promise<LinkedInInsightsView> {
  const resolvedCtx =
    ctx ?? (await loadGenerationContext(accountId, { platform: 'linkedin' }))
  const region = inferRegion(resolvedCtx)
  const contextHash = computeLinkedInContextHash(resolvedCtx, region)
  const row = await getLinkedInInsightsRow(db, accountId)
  return toView(accountId, row, contextHash, new Date())
}

/** Maps active Knowledge Base docs into verified local research sources. */
function buildKnowledgeSources(
  ctx: GenerationContext,
  retrievedAt: string
): { sources: LinkedInResearchSource[]; texts: Record<string, string> } {
  const sources: LinkedInResearchSource[] = []
  const texts: Record<string, string> = {}

  for (const doc of ctx.knowledgeDocs.slice(0, MAX_KNOWLEDGE_SOURCES)) {
    const snippet = (doc.summary || '').trim()
    if (!snippet) continue
    const refUrl = doc.sourceUrl?.trim() || `knowledge://${doc.id}`
    sources.push({
      url: refUrl,
      title: doc.title,
      snippet: snippet.slice(0, 600),
      category: 'market_development',
      tier: 'knowledge',
      credibilityScore: 90,
      credibilityLabel: 'Your knowledge base',
      retrievedAt,
      pageVerified: true,
      origin: 'knowledge'
    })
    texts[refUrl] = snippet
    texts[normalizeResearchUrl(refUrl)] = snippet
  }

  return { sources, texts }
}

/** Runs planned LinkedIn Serper queries (web, news, and People Also Ask). */
async function executePlannedQueries(
  queries: PlannedLinkedInQuery[],
  country: string | undefined,
  abortSignal?: AbortSignal
): Promise<{
  rawFindings: Array<Finding & { category: LinkedInResearchCategory; fromNews: boolean }>
  audienceQuestions: string[]
}> {
  const rawFindings: Array<Finding & { category: LinkedInResearchCategory; fromNews: boolean }> = []
  const audienceQuestions: string[] = []

  const results = await mapConcurrently(queries, SEARCH_CONCURRENCY, async q => {
    if (abortSignal?.aborted) return { findings: [], questions: [] as string[] }
    if (q.endpoint === 'questions') {
      const qa = await searchQuestions(q.query, { country, abortSignal })
      return {
        findings: [],
        questions: [...qa.questions, ...qa.related].slice(0, 10)
      }
    }
    const found =
      q.endpoint === 'news'
        ? await searchNews(q.query, {
            freshnessDays: q.freshnessDays,
            resultCount: LINKEDIN_RESULTS_PER_QUERY,
            country
          })
        : await searchWeb(q.query, {
            freshnessDays: q.freshnessDays,
            resultCount: LINKEDIN_RESULTS_PER_QUERY,
            country
          })
    return {
      findings: found.map(f => ({
        ...f,
        category: q.category,
        fromNews: q.endpoint === 'news'
      })),
      questions: [] as string[]
    }
  })

  for (const r of results) {
    rawFindings.push(...r.findings)
    audienceQuestions.push(...r.questions)
  }

  return { rawFindings, audienceQuestions }
}

/**
 * Fetches underlying pages (via Jina Reader with direct-fetch fallback in
 * scrapeUrl) for top credible factual candidates so genuine verified_fact
 * claims are grounded in checked page text rather than search snippets.
 */
async function verifyTopCandidatePages(
  sources: LinkedInResearchSource[],
  pageTexts: Record<string, string>,
  abortSignal?: AbortSignal
): Promise<void> {
  const candidates = sources
    .filter(
      s =>
        s.origin === 'web' &&
        !s.pageVerified &&
        VERIFIABLE_TIERS.has(s.tier) &&
        /^https?:\/\//i.test(s.url)
    )
    .sort((a, b) => b.credibilityScore - a.credibilityScore)
    .slice(0, MAX_PAGES_TO_VERIFY)

  await mapConcurrently(candidates, VERIFY_CONCURRENCY, async source => {
    if (abortSignal?.aborted) return
    try {
      const scraped = await scrapeUrl(source.url)
      const usable = usablePage({
        title: scraped.title,
        content: scraped.content
      })
      if (!usable || usable.text.trim().length < 120) {
        source.verificationNote = 'Fetched page did not contain usable article text.'
        return
      }
      source.pageVerified = true
      const trimmed = usable.text.slice(0, PAGE_EXCERPT_LIMIT)
      pageTexts[source.url] = trimmed
      pageTexts[normalizeResearchUrl(source.url)] = trimmed
    } catch {
      source.verificationNote = 'Underlying page could not be fetched for verification.'
    }
  })
}

async function performRefresh(
  ctx: GenerationContext,
  options: {
    force?: boolean
    spendSource?: AiSpendSource
    runId?: string | null
    abortSignal?: AbortSignal
  }
): Promise<RefreshOutcome> {
  const accountId = ctx.account.id
  const now = new Date()
  const region = inferRegion(ctx)
  const contextHash = computeLinkedInContextHash(ctx, region)

  // Check staleness before claiming unless forced.
  if (!options.force) {
    const existing = await getLinkedInInsightsRow(db, accountId)
    const staleness = stalenessOfRow(existing, contextHash, now)
    if (staleness.reason === 'fresh') {
      return {
        status: 'skipped_fresh',
        view: toView(accountId, existing, contextHash, now)
      }
    }
    if (staleness.reason === 'refreshing') {
      return {
        status: 'skipped_in_flight',
        view: toView(accountId, existing, contextHash, now)
      }
    }
  }

  // Atomically claim the refresh to prevent duplicate concurrent work.
  const claim = await claimLinkedInRefresh(db, accountId, contextHash, {
    force: options.force,
    now
  })
  if (!claim) {
    const existing = await getLinkedInInsightsRow(db, accountId)
    const staleness = stalenessOfRow(existing, contextHash, now)
    return {
      status:
        staleness.reason === 'refreshing' ? 'skipped_in_flight' : 'skipped_fresh',
      view: toView(accountId, existing, contextHash, now)
    }
  }

  try {
    if (!isAICapable) {
      throw new Error(
        'No AI provider configured. Set AI_GATEWAY_API_KEY or ANTHROPIC_API_KEY.'
      )
    }
    // Check spend limit BEFORE making any Serper/Jina/model requests.
    await assertWithinAiSpendLimit()

    const retrievedAt = now.toISOString()
    const queries = planLinkedInResearchQueries(ctx, region)
    const pageTexts: Record<string, string> = {}
    const { sources: knowledgeSources, texts: knowledgeTexts } =
      buildKnowledgeSources(ctx, retrievedAt)
    Object.assign(pageTexts, knowledgeTexts)

    const identityOwnHosts = ownHosts([ctx.account.websiteUrl])
    const webSourcesByUrl = new Map<string, LinkedInResearchSource>()
    const audienceQuestions: string[] = []
    let agentModeUsed = false

    const registerWebFinding = (
      f: Finding,
      category: LinkedInResearchCategory,
      fromNews: boolean,
      pageVerified = false,
      pageText?: string
    ) => {
      const key = normalizeResearchUrl(f.url)
      if (!key) return
      const existing = webSourcesByUrl.get(key)
      if (existing) {
        if (pageVerified && !existing.pageVerified) {
          existing.pageVerified = true
          if (pageText) {
            pageTexts[existing.url] = pageText.slice(0, PAGE_EXCERPT_LIMIT)
            pageTexts[key] = pageText.slice(0, PAGE_EXCERPT_LIMIT)
          }
        }
        return
      }
      const rating = rateSource({
        url: f.url,
        origin: 'web',
        ownHosts: identityOwnHosts,
        regionCode: region?.code,
        publisher: f.publisher,
        fromNewsSearch: fromNews || f.provider === 'serper_news'
      })
      webSourcesByUrl.set(key, {
        url: f.url,
        title: f.title,
        ...(f.publisher ? { publisher: f.publisher } : {}),
        snippet: f.snippet,
        category,
        tier: rating.tier,
        credibilityScore: rating.score,
        credibilityLabel: rating.label,
        ...(f.publishedAt ? { publishedAt: f.publishedAt } : {}),
        retrievedAt,
        pageVerified,
        origin: 'web',
        ...(rating.note ? { verificationNote: rating.note } : {})
      })
      if (pageVerified && pageText) {
        pageTexts[f.url] = pageText.slice(0, PAGE_EXCERPT_LIMIT)
        pageTexts[key] = pageText.slice(0, PAGE_EXCERPT_LIMIT)
      }
    }

    if (isWebSearchConfigured) {
      // Optionally run the existing research agent when RESEARCH_MODE=agent.
      if (env.RESEARCH_MODE === 'agent') {
        try {
          const agent = await runResearchAgent(ctx, {
            abortSignal: options.abortSignal
          })
          agentModeUsed = true
          agent.findings.forEach((finding, i) => {
            const verified = Boolean(agent.pageVerified[i])
            registerWebFinding(
              finding,
              'industry_trend',
              finding.provider === 'serper_news',
              verified,
              agent.pageTexts[finding.url]
            )
          })
        } catch (err) {
          if (err instanceof ResearchAgentError) {
            console.warn(
              'LinkedIn research agent failed; falling back to planned Serper queries:',
              err.message
            )
          } else {
            throw err
          }
        }
      }

      // Run planned LinkedIn-specific Serper searches (trends, pain points, PAA, LinkedIn styles).
      const planned = await executePlannedQueries(
        queries,
        region?.code,
        options.abortSignal
      )
      audienceQuestions.push(...planned.audienceQuestions)

      const screened = screenFindings(planned.rawFindings, {
        regionCode: region?.code,
        regionName: region?.name
      })
      for (const f of screened.kept) {
        registerWebFinding(f, f.category, f.fromNews)
      }

      // Verify underlying pages via Jina/scrapeUrl for top factual candidates.
      await verifyTopCandidatePages(
        Array.from(webSourcesByUrl.values()),
        pageTexts,
        options.abortSignal
      )
    }

    const allSources: LinkedInResearchSource[] = [
      ...knowledgeSources,
      ...Array.from(webSourcesByUrl.values())
    ]

    const { output, modelUsed } = await synthesizeLinkedInBrief({
      ctx,
      region,
      sources: allSources,
      pageExcerpts: pageTexts,
      audienceQuestions,
      generatedAt: retrievedAt,
      abortSignal: options.abortSignal
    })

    const linkedinGoalsCount = ctx.goals.filter(
      g => g.isActive && goalServes(g, 'linkedin')
    ).length
    const contextSummary = {
      identityName: ctx.account.name,
      accountType:
        ctx.account.accountType === 'company'
          ? ('company' as const)
          : ('person' as const),
      industry: ctx.account.industry ?? null,
      region: region ? `${region.name} (${region.code})` : null,
      offeringsCount: ctx.offerings.filter(o => o.isActive).length,
      audiencesCount: ctx.audiences.length,
      linkedinGoalsCount,
      knowledgeDocsCount: ctx.knowledgeDocs.length
    }

    const verified = verifyLinkedInResearchBrief(output, allSources, pageTexts, {
      audienceQuestions,
      contextSummary,
      generatedAt: retrievedAt
    })

    const counts: LinkedInResearchCounts = {
      ...verified.counts,
      queriesRun: isWebSearchConfigured ? queries.length : 0,
      agentModeUsed,
      knowledgeDocsReferenced: knowledgeSources.length
    }

    const fetchedAt = new Date()
    const expiresAt = computeExpiresAt(fetchedAt)

    await finishLinkedInRefreshSuccess(db, claim, {
      brief: verified.brief,
      sources: allSources,
      queries,
      counts,
      modelUsed,
      fetchedAt,
      expiresAt
    })

    const updated = await getLinkedInInsightsRow(db, accountId)
    return {
      status: 'refreshed',
      view: toView(accountId, updated, contextHash, fetchedAt)
    }
  } catch (err) {
    const message =
      err instanceof Error
        ? err.message
        : 'LinkedIn research refresh failed.'
    await finishLinkedInRefreshFailure(db, claim, message, new Date()).catch(
      dbErr =>
        console.error(
          `Could not record failed LinkedIn research refresh for ${accountId}:`,
          dbErr
        )
    )
    const row = await getLinkedInInsightsRow(db, accountId).catch(() => null)
    return {
      status: 'failed',
      error: message,
      view: toView(accountId, row, contextHash, new Date())
    }
  }
}

/**
 * On-demand refresh for a user's identity. Wrapped in withAiSpend('identity')
 * so every AI call is accounted against the user's spending limits.
 */
export async function refreshLinkedInInsights(
  accountId: string,
  options: {
    force?: boolean
    spendSource?: AiSpendSource
    runId?: string | null
    abortSignal?: AbortSignal
  } = {}
): Promise<RefreshOutcome> {
  const spendSource = options.spendSource ?? 'identity'
  return withAiSpend(
    { source: spendSource, accountId, runId: options.runId ?? null },
    async () => {
      const ctx = await loadGenerationContext(accountId, {
        platform: 'linkedin'
      })
      return performRefresh(ctx, { ...options, spendSource })
    }
  )
}

/**
 * Auto-refresh entrypoint for LinkedIn-only ideation runs: refreshes only when
 * insights are missing, expired, failed, or invalidated by context changes.
 * Runs inside the caller's existing withAiSpend scope (e.g. 'runs').
 */
export async function ensureFreshLinkedInInsights(
  ctx: GenerationContext,
  options: {
    runId?: string | null
    abortSignal?: AbortSignal
  } = {}
): Promise<RefreshOutcome> {
  return performRefresh(ctx, {
    force: false,
    spendSource: 'runs',
    runId: options.runId ?? null,
    abortSignal: options.abortSignal
  })
}
