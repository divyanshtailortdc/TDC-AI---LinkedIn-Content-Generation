import { cleanSkillChoice } from '@/lib/skill-library'
import { db } from '@/db'
import { loadMeaningHistory } from '../review-history'
import {
  ideasTable,
  researchFindingsTable,
  runStepsTable,
  runsTable,
  type Run
} from '@/db/schema'
import { and, eq, inArray } from 'drizzle-orm'
import {
  ACTIVE_RUN_STATUSES,
  NO_IDEAS_RUN_ERROR,
  NO_IDEAS_RUN_REASON
} from '@/lib/run-status'
import { env } from '~/env'
import { FUNCTION_MAX_DURATION_S, onVercel } from '~/lib/function-limit'
import { EMPTY_USAGE, getLanguageModel, type CallUsage } from '~/lib/ai'
import { addUsage } from '~/lib/ai/usage'
import { retrieveNewsletterStories } from '~/lib/intel/retrieval'
import {
  dedupeFindings,
  isWebSearchConfigured,
  providerTag,
  runTrendScan,
  runWebSearch,
  type Finding
} from '~/lib/research/web-search'
import type { ResearchQuery } from '~/lib/research/findings'
import { screenFindings } from '~/lib/research/source-credibility'
import { withMeasuredNovelty } from '~/lib/idea-scorecard'
import { ResearchAgentError, runResearchAgent } from '../agents/research'
import {
  audienceSegments,
  goalLabel,
  loadGenerationContext,
  renderIdeationHistoryBlock,
  snapshotGoal,
  withReaderGroup,
  type GenerationContext
} from '../context'
import { sharedEmbedder } from '../embed'
import { retrieveKnowledgePassages } from '../embeddings'
import {
  coverEveryGoal,
  ideaTarget,
  selectIdeas,
  spreadGoals
} from '../idea-selection'
import { ideaQuality, shownScore } from '../idea-diversity'
import {
  dropSemanticRepeats,
  embedAhead,
  ideaMeaningText
} from '../semantic-repeats'
import { checkNovelty } from '../../novelty'
import { inferRegion } from '../region'
import { recordStepUsage, refreshRunTotals } from '../run-accounting'
import {
  closeStoppedRunSteps,
  failRun,
  keepRunAlive,
  RunStoppedError,
  STOPPED_RUN_STATUS,
  watchForStop
} from '../run-lifecycle'
import { SkillError } from '../run-skill'
import { assertWithinAiSpendLimit, withAiSpend } from '../spend'
import { applyGoalReviews, reviewGoalFit } from '../skills/goal-review'
import {
  generateIdeas,
  ideationChannels,
  ideationStyle,
  runPlatforms,
  seedFrom,
  type GeneratedIdeaItem,
  type GroundingCorpus
} from '../skills/ideation'
import type { Stagger } from '../cache-breakpoints'
import { writeAndReviewIdeas } from './ideation-parts'
import { channelAudience } from '../channel-context'
import {
  cleanFormats,
  cleanGoalPlatforms,
  DEFAULT_FORMAT,
  goalServes,
  initialTargetFormats,
  PLATFORMS,
  type StyleMix
} from '@/lib/formats'
import { buildGroundingCorpus } from './grounding-corpus'
import { isLinkedInOnlyRun } from '~/lib/linkedin-insights/cache'
import { ensureFreshLinkedInInsights } from '~/lib/linkedin-insights/refresh'
import { getLinkedInInsightsRow } from '~/lib/linkedin-insights/store'
import { loadAndAnalyzeLinkedIn } from '~/lib/linkedin-analytics/store'
import { generateLinkedInIdeas } from '~/lib/ai/skills/linkedin-ideation'
import { classifyLinkedInHook } from '~/lib/linkedin-hooks/formulas'
import { desc } from 'drizzle-orm'
import { postDraftsTable } from '@/db/schema'
import { isAiSkillEnabled } from '~/lib/ai-skills/registry'
import { loadCompetitorIntel } from '~/lib/competitors/views'
import { opportunitiesFor, type TaggableIdea } from '~/lib/content-gaps/opportunities'
import { tagIdeaOpportunities } from '~/lib/ai/skills/opportunity-tagging'

/**
 * A run's first half: gather context, research (fixed search or the research
 * agent), assemble the evidence corpus, run the ideation skill, then keep the
 * ideas that are diverse and new for this account. Every stage is recorded as
 * a run step; ideas wait for human approval before anything is drafted.
 *
 * The goals picked for the run steer all of it: research searches for them,
 * retrieval looks for them, and each idea serves one of them and is saved
 * with it. No other goal reaches any prompt.
 *
 * The run ends either awaiting approval with all of its ideas, or failed with
 * none of them and no step left running. Spend is saved as soon as it is
 * billed, so neither ending loses it.
 */

/**
 * A run still going after this is failed, so a stage that never finishes
 * cannot hold the worker, which runs one run at a time. The heartbeat keeps a
 * stuck run looking alive, so the stale-run sweep would never catch it. The
 * slowest legitimate run is about 12 minutes: the research agent (3 min) and
 * its fixed-search fallback, retrieval, and two ideation calls (3 min each).
 *
 * On Vercel the run is work held open by `after()`, which ends with the
 * function at its time limit and runs no cleanup: the run stayed "in
 * progress". There the deadline comes first, leaving time to fail the run and
 * close its steps.
 */
const RUN_DEADLINE_MS = onVercel()
  ? (FUNCTION_MAX_DURATION_S - 45) * 1000
  : 15 * 60_000

const DEADLINE_MESSAGE = `The run took longer than ${Math.floor(RUN_DEADLINE_MS / 60_000)} minutes and was stopped. Start a new run.`

/**
 * Rejects once `signal` aborts, whether or not `work` has finished: with
 * RunStoppedError when the run was stopped, else as past its deadline.
 */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return Promise.race([
    work,
    new Promise<never>((_, reject) => {
      const stop = () =>
        reject(
          signal.reason instanceof RunStoppedError
            ? signal.reason
            : new Error(DEADLINE_MESSAGE)
        )
      if (signal.aborted) stop()
      else signal.addEventListener('abort', stop, { once: true })
    })
  ])
}

export interface ResearchIdeateResult {
  ideasCount: number
  findingsCount: number
  runId: string
  status: string
}

/** Knowledge documents this run may draw on: all of the account's. */
function selectKnowledgeDocs(ctx: GenerationContext) {
  return ctx.knowledgeDocs
}

type WebResearch = {
  findings: Finding[]
  queries: string[]
  mode: 'fixed' | 'agent' | 'off'
  usage: CallUsage
  /** Agent details, or why it fell back to fixed search. */
  details: Record<string, unknown>
}

/**
 * Fixed search unless RESEARCH_MODE=agent. The agent falls back to fixed
 * search on any failure, so a run never loses its research to it.
 */
async function researchTheWeb(
  ctx: GenerationContext,
  style: StyleMix
): Promise<WebResearch> {
  if (!ctx.prefs.research.use_web_search || !isWebSearchConfigured) {
    return {
      findings: [],
      queries: [],
      mode: 'off',
      usage: EMPTY_USAGE,
      details: {}
    }
  }

  let fallbackReason: string | null = null
  let agentUsage: CallUsage = EMPTY_USAGE
  // The agent researches a business and its field; a run for casual or fun
  // platforms only searches for trends instead (buildSearchQueries).
  if (env.RESEARCH_MODE === 'agent' && style !== 'casual') {
    try {
      const agent = await runResearchAgent(ctx)
      if (agent.findings.length > 0) {
        return {
          findings: agent.findings,
          queries: agent.queries,
          mode: 'agent',
          usage: agent.usage,
          details: {
            pagesRead: agent.pagesRead,
            rejectedFindings: agent.rejected,
            agentSteps: agent.steps,
            model: agent.modelId
          }
        }
      }
      fallbackReason = `The research agent returned no verifiable findings (${agent.rejected} rejected).`
      // Its spend still counts.
      const fixed = await runFixedSearch(ctx)
      return {
        ...fixed,
        usage: agent.usage,
        details: { fallbackReason, agentQueries: agent.queries }
      }
    } catch (err) {
      console.warn('Research agent failed; using fixed search:', err)
      fallbackReason =
        err instanceof Error ? err.message : 'Research agent failed'
      // The steps it finished before failing were still billed.
      if (err instanceof ResearchAgentError) agentUsage = err.usage
    }
  }

  const fixed = await runFixedSearch(ctx)
  return fallbackReason
    ? { ...fixed, usage: agentUsage, details: { fallbackReason } }
    : fixed
}

/** Most items screened out of research listed on the research step. */
const SCREENED_OUT_SHOWN = 30

/**
 * This week's news, trends and conversations as the idea review reads them:
 * one line each, with where and when.
 */
function currentItems(corpus: GroundingCorpus): string[] {
  return corpus.verifiedClaims
    .filter(c => c.kind)
    .map(c => {
      let site: string | undefined
      try {
        site = c.sourceUrl ? new URL(c.sourceUrl).hostname.replace(/^www\./, '') : undefined
      } catch {
        site = undefined
      }
      const where = [c.publisher ?? site, c.publishedAt].filter(Boolean).join(', ')
      return `${c.sourceTitle ?? c.claim}${where ? ` (${where})` : ''} [${c.kind}]`
    })
}

/** The mean of the scores given; null when none were. */
function averageOf(scores: Array<number | null | undefined>): number | null {
  const given = scores.filter((n): n is number => typeof n === 'number')
  return given.length > 0
    ? Math.round(given.reduce((sum, n) => sum + n, 0) / given.length)
    : null
}

async function runFixedSearch(ctx: GenerationContext): Promise<WebResearch> {
  const queries: string[] = []
  const findings = await runWebSearch(ctx, q => queries.push(q))
  return { findings, queries, mode: 'fixed', usage: EMPTY_USAGE, details: {} }
}

export async function executeResearchAndIdeate(
  runId: string
): Promise<ResearchIdeateResult> {
  const run = await db.query.runsTable.findFirst({
    where: eq(runsTable.id, runId)
  })
  if (!run) throw new Error(`Run ${runId} not found`)

  // A throw fails the run here; if the process dies instead, the stopped
  // heartbeat lets the worker fail it (see run-lifecycle). Past the deadline
  // the run is failed and the worker freed; the deadline also cancels the
  // model calls under way, and keeps late work from saving ideas. Stopping
  // the run from its page does the same, but leaves it stopped, not failed.
  const deadline = AbortSignal.timeout(RUN_DEADLINE_MS)
  const stop = watchForStop(runId)
  const signal = AbortSignal.any([deadline, stop.signal])
  const stopHeartbeat = keepRunAlive(runId)
  try {
    // Every model call of the run is charged to its identity's owner. A run
    // started past the spending limit fails at once, saying why, rather
    // than after its web research.
    return await withAiSpend(
      { source: 'runs', accountId: run.accountId, runId },
      async () => {
        await assertWithinAiSpendLimit()
        return untilAborted(researchAndIdeate(run, signal), signal)
      }
    )
  } catch (err) {
    if (err instanceof RunStoppedError) {
      await closeStoppedRunSteps(runId).catch(cleanupErr =>
        console.error(`Could not close steps of stopped run ${runId}:`, cleanupErr)
      )
      return { ideasCount: 0, findingsCount: 0, runId, status: STOPPED_RUN_STATUS }
    }
    await failRun(runId, err).catch(cleanupErr =>
      console.error(`Could not mark run ${runId} failed:`, cleanupErr)
    )
    throw err
  } finally {
    stopHeartbeat()
    stop.dispose()
  }
}

/**
 * Moves an active run on to `status`. A run stopped meanwhile is left as it
 * is, and the throw ends its work before the next stage opens a step.
 */
async function advanceRun(runId: string, status: string) {
  const [moved] = await db
    .update(runsTable)
    .set({ status })
    .where(
      and(
        eq(runsTable.id, runId),
        inArray(runsTable.status, ACTIVE_RUN_STATUSES)
      )
    )
    .returning({ id: runsTable.id })
  if (!moved) throw new RunStoppedError()
}

/** The run's goals; a run queued before goal_ids existed has only goal_id. */
export function goalIdsOfRun(run: Pick<Run, 'goalIds' | 'goalId'>): string[] {
  if (run.goalIds && run.goalIds.length > 0) return run.goalIds
  return run.goalId ? [run.goalId] : []
}

/** `signal` aborts at the run's deadline or once it is stopped. */
async function researchAndIdeate(
  run: Run,
  signal: AbortSignal
): Promise<ResearchIdeateResult> {
  const runId = run.id
  // The skills picked for the run; its ideas keep them for their posts.
  const skillChoice = cleanSkillChoice(run.skillIds)
  const baseCtx = await loadGenerationContext(run.accountId, {
    goalIds: goalIdsOfRun(run),
    skills: skillChoice
  })
  // The platforms this run plans for: its own, or every format the identity
  // drafts. Null for an identity on LinkedIn alone, whose runs are unchanged.
  const enabledFormats = baseCtx.prefs.channels.enabledFormats
  const channels = ideationChannels(enabledFormats, run.channel)
  // A run for one platform writes for the people who follow the identity
  // there, when it has said who they are.
  const targetAudience = channels?.target
    ? channelAudience(baseCtx, channels.target)
    : null
  // A goal deleted after the run was queued drops out; with none left there
  // is nothing to write toward. The caller fails the run with this message.
  if (baseCtx.selectedGoals.length === 0) {
    throw new Error(
      'None of the goals picked for this run exist any more. Start a new run and pick at least one goal.'
    )
  }
  // A run for one platform serves only the goals meant for it.
  const target = channels?.target ?? null
  const selectedGoals = target
    ? baseCtx.selectedGoals.filter(g => goalServes(g, target))
    : baseCtx.selectedGoals
  if (target && selectedGoals.length === 0) {
    const label = PLATFORMS[target].label
    throw new Error(
      `None of the goals picked for this run are for ${label}. Start a new run with a goal set for ${label} or for every platform.`
    )
  }
  // The last competitor research, only while Competitor Intelligence is on.
  // Never researched here: src/jobs/competitors.ts does that in the
  // background. Without it the prompts read exactly as before.
  const competitorIntel = await loadCompetitorIntel(run.accountId, baseCtx.prefs.aiSkills)
  const ctx: GenerationContext = {
    ...baseCtx,
    selectedGoals,
    primaryGoal: selectedGoals[0] ?? null,
    ...(targetAudience
      ? { audiences: [targetAudience, ...baseCtx.audiences] }
      : {}),
    ...(competitorIntel ? { competitorIntel } : {})
  }
  // Trend Intelligence off: no trend scan, and LinkedIn-only runs neither
  // refresh nor read the LinkedIn research brief. Goal research still runs.
  const trendOn = isAiSkillEnabled(ctx.prefs, 'trend_intelligence')
  /** The opportunity each idea acts on, when competitor research is in use; never fails the run. */
  const tagOpportunities = <T,>(items: T[], toTaggable: (item: T, ref: string) => TaggableIdea) =>
    competitorIntel
      ? opportunitiesFor(items, toTaggable, ideas =>
          tagIdeaOpportunities(ideas, competitorIntel.brief, competitorIntel.fetchedAt, signal)
        )
      : Promise.resolve(items.map(() => null))

  let ideationUsage: CallUsage = EMPTY_USAGE

  // ---------------------------------------------------------------- context
  const contextStart = Date.now()
  const [contextStep] = await db
    .insert(runStepsTable)
    .values({
      runId,
      stage: 'gathering_context',
      status: 'running',
      startedAt: new Date(),
      requestSummary:
        'Consolidating identity, offerings, audiences, knowledge base and the selected goals'
    })
    .returning()

  // Every goal picked leads at least one idea, so more goals than the usual
  // ideas per run make a bigger run.
  const targetIdeas = ideaTarget(
    ctx.prefs.ideasPerRun,
    ctx.selectedGoals.length
  )

  if (contextStep) {
    await db
      .update(runStepsTable)
      .set({
        status: 'completed',
        completedAt: new Date(),
        durationMs: Date.now() - contextStart,
        responseJson: {
          account: ctx.account.name,
          offerings: ctx.offerings.length,
          audiences: ctx.audiences.length,
          readerGroups: audienceSegments(ctx).map(s => s.label),
          region: inferRegion(ctx)?.name ?? null,
          knowledgeDocs: ctx.knowledgeDocs.length,
          goals: ctx.selectedGoals.map(g => g.title),
          targetIdeas
        }
      })
      .where(eq(runStepsTable.id, contextStep.id))
  }

  // --------------------------------------------------------------- research
  await advanceRun(runId, 'researching')
  const researchStart = Date.now()
  const [researchStep] = await db
    .insert(runStepsTable)
    .values({
      runId,
      stage: 'researching',
      status: 'running',
      startedAt: new Date(),
      requestSummary: !ctx.prefs.research.use_web_search
        ? 'Reading the knowledge base and newsletters (web search disabled in preferences)'
        : env.RESEARCH_MODE === 'agent'
          ? "Research agent searching the web and reading pages, scanning this week's news and trends, plus the knowledge base and newsletters"
          : "Searching the web, scanning this week's news and trends, and reading the knowledge base and newsletters"
    })
    .returning()

  // The web, the trend scan, the knowledge base and the newsletters are read
  // at once: none needs the others.
  const style = ideationStyle(ctx, channels)
  const platformIds = runPlatforms(ctx, channels)

  // Phase 1 auto-refresh strategy: when a LinkedIn-only ideation run detects
  // stale/expired insights, refresh them in place. Multi-platform and
  // non-LinkedIn runs never call this. Non-fatal so ideation still finishes.
  let linkedInInsightsRefresh: {
    status: string
    reason: string
    expiresAt: string | null
  } | null = null
  if (trendOn && isLinkedInOnlyRun(platformIds)) {
    try {
      const outcome = await ensureFreshLinkedInInsights(ctx, {
        runId,
        abortSignal: signal
      })
      linkedInInsightsRefresh = {
        status: outcome.status,
        reason: outcome.view.staleness.reason,
        expiresAt: outcome.view.expiresAt
      }
    } catch (err) {
      console.warn(
        `LinkedIn insights auto-refresh skipped for run ${runId}:`,
        err
      )
      linkedInInsightsRefresh = {
        status: 'failed',
        reason: 'error',
        expiresAt: null
      }
    }
  }
  const trendQueries: ResearchQuery[] = []
  // The knowledge base and the newsletters both look for the goals' texts:
  // embedded once, by whichever asks first.
  const embed = sharedEmbedder()
  // NEWSLETTER_DISABLED: newsletter story retrieval is disabled.
  // To re-enable, replace `Promise.resolve([])` with `retrieveNewsletterStories(ctx, undefined, { embed })`
  // and remove the standalone `retrieveKnowledgePassages` / `researchTheWeb` / `runTrendScan` grouping below.
  const [research, trendFindings, passages, stories] = await Promise.all([
    researchTheWeb(ctx, style),
    trendOn
      ? runTrendScan(
          ctx,
          { platforms: platformIds.map(p => PLATFORMS[p].label), platformIds, style },
          q => trendQueries.push(q)
        )
      : Promise.resolve([] as Finding[]),
    retrieveKnowledgePassages(ctx, selectKnowledgeDocs(ctx), { embed }),
    Promise.resolve([] as Awaited<ReturnType<typeof retrieveNewsletterStories>>)
  ])
  // Pages written to rank, another market's stories and syndicated copies
  // never reach the writer; the step lists them with why.
  const region = inferRegion(ctx)
  const screened = screenFindings(
    dedupeFindings([...research.findings, ...trendFindings]),
    { regionCode: region?.code, regionName: region?.name }
  )
  const findings = screened.kept
  if (researchStep) await recordStepUsage(runId, researchStep.id, research.usage)

  // Past the deadline the run is already failed, and a stopped one already
  // stopped; stop before saving to it.
  signal.throwIfAborted()
  if (findings.length > 0) {
    await db.insert(researchFindingsTable).values(
      findings.map(f => ({
        runId,
        url: f.url,
        title: f.title,
        snippet: f.snippet,
        publishedAt: f.publishedAt ?? null,
        provider: providerTag(f)
      }))
    )
  }

  const corpus = buildGroundingCorpus(ctx, findings, passages, new Date(), stories)

  if (researchStep) {
    await db
      .update(runStepsTable)
      .set({
        status: 'completed',
        completedAt: new Date(),
        durationMs: Date.now() - researchStart,
        // The agent's model calls are spend; fixed search costs no tokens.
        tokens: research.usage.totalTokens,
        costUsd: research.usage.costUsd.toFixed(4),
        responseJson: {
          mode: research.mode,
          queries: research.queries,
          trendQueries: trendQueries.map(q =>
            q.endpoint === 'news' ? `news: ${q.query}` : q.query
          ),
          webFindings: findings.length,
          trendSignals: corpus.sources.trendSignals,
          screenedOut: screened.dropped.slice(0, SCREENED_OUT_SHOWN),
          screenedOutCount: screened.dropped.length,
          // How far the kept web sources can be trusted, by kind of source.
          sourceMix: corpus.verifiedClaims
            .filter(c => c.origin === 'web' && c.credibility)
            .reduce<Record<string, number>>((mix, c) => {
              const label = c.credibility!.label
              mix[label] = (mix[label] ?? 0) + 1
              return mix
            }, {}),
          recentEvidence: corpus.verifiedClaims.filter(c => c.isFresh).length,
          knowledgeClaims: corpus.sources.knowledgeClaims,
          knowledgePassages: passages.length,
          newsletterStories: stories.length,
          newsletterItems: corpus.sources.newsletterItems,
          documentSummaries: corpus.sources.documentSummaries,
          offeringFacts: corpus.sources.offeringFacts,
          newOnSite: corpus.sources.newOnSite,
          totalEvidence: corpus.verifiedClaims.length,
          ...(linkedInInsightsRefresh
            ? { linkedinInsights: linkedInInsightsRefresh }
            : {}),
          // Only when not the default, so existing runs record what they did.
          ...(!trendOn ? { trendIntelligence: 'off' } : {}),
          ...(competitorIntel
            ? {
                competitorIntel: {
                  researchedAt: competitorIntel.fetchedAt,
                  competitors: competitorIntel.brief.competitors.length,
                  opportunities: competitorIntel.brief.opportunities.length
                }
              }
            : {}),
          ...research.details,
          usage: research.usage
        }
      })
      .where(eq(runStepsTable.id, researchStep.id))
  }

  // --------------------------------------------------------------- ideation
  await advanceRun(runId, 'ideating')
  const ideationStart = Date.now()
  const [ideationStep] = await db
    .insert(runStepsTable)
    .values({
      runId,
      stage: 'generating_ideas',
      status: 'running',
      startedAt: new Date(),
      requestSummary: `Generating and grounding ${targetIdeas} candidate ideas`
    })
    .returning()

  const handle = getLanguageModel('ideation')
  if (!handle) {
    // Failing the run also closes the ideation step with this message.
    throw new Error(
      'No AI provider configured. Add ANTHROPIC_API_KEY or AI_GATEWAY_API_KEY to generate ideas.'
    )
  }

  // ------------------------------------------------------------------ ideas
  // Automatic LinkedIn-only ideation mode (Phase 3): uses Phase 1 research
  // brief + Phase 2 analytics + F1–F20 hook rotation + five-line story spine.
  // Multi-platform and non-LinkedIn runs never enter this branch.
  if (isLinkedInOnlyRun(platformIds)) {
    try {
      const [insightsRow, analyticsReport, recentIdeas, recentDrafts] =
        await Promise.all([
          trendOn
            ? getLinkedInInsightsRow(db, run.accountId).catch(() => null)
            : Promise.resolve(null),
          loadAndAnalyzeLinkedIn(db, run.accountId).catch(() => null),
          db
            .select({ title: ideasTable.title })
            .from(ideasTable)
            .where(eq(ideasTable.accountId, run.accountId))
            .orderBy(desc(ideasTable.createdAt))
            .limit(30),
          db
            .select({ hook: postDraftsTable.hook })
            .from(postDraftsTable)
            .where(
              and(
                eq(postDraftsTable.accountId, run.accountId),
                eq(postDraftsTable.platform, 'linkedin')
              )
            )
            .orderBy(desc(postDraftsTable.createdAt))
            .limit(12)
        ])
      const recentFormulaIds = recentDrafts
        .map(d => classifyLinkedInHook(d.hook).formulaId)
        .filter((id): id is Exclude<typeof id, 'unclassified'> => id !== 'unclassified')

      const li = await generateLinkedInIdeas(ctx, {
        researchBrief: insightsRow?.brief ?? null,
        researchSources: insightsRow?.sources ?? [],
        analyticsReport,
        recentTopics: recentIdeas
          .map(i => i.title)
          .filter((t): t is string => Boolean(t)),
        recentFormulaIds,
        targetCount: targetIdeas
      })

      if (li.ideas.length > 0) {
        const goalByTitle = new Map(ctx.selectedGoals.map(g => [g.title, g]))
        const fallbackGoal = ctx.selectedGoals[0]!
        const liOpportunities = await tagOpportunities(li.ideas, (item, ref) => ({
          ref,
          title: item.topic,
          thesis: item.angle,
          angle: item.contentStyle
        }))
        await db.transaction(async tx => {
          signal.throwIfAborted()
          await tx.insert(ideasTable).values(
            li.ideas.map((item, index) => {
              const goal = goalByTitle.get(item.relatedGoal) ?? fallbackGoal
              return {
                opportunity: liOpportunities[index] ?? null,
                accountId: ctx.account.id,
                runId,
                goalId: goal.id,
                goalIds: [goal.id],
                goalSnapshot: snapshotGoal(goal),
                title: item.topic,
                thesis: item.angle,
                perspectiveAngle: item.contentStyle,
                hook: item.hookDirection,
                angle: item.contentStyle,
                format: DEFAULT_FORMAT,
                whyNow: item.whyNow,
                hookConcept: `[${item.suggestedHookFormula}] ${item.hookDirection}`,
                coreArgument: `${item.storySpine.moment} ${item.storySpine.tension} ${item.storySpine.turn} ${item.storySpine.evidence} ${item.storySpine.takeaway}`.trim(),
                audienceTakeaway: withReaderGroup(
                  item.storySpine.takeaway,
                  item.targetAudience
                ),
                supportingEvidence: item.supportingEvidence.map(e => ({
                  claim: e.claim,
                  sourceTitle: e.sourceUrl || undefined,
                  sourceUrl: e.sourceUrl || undefined,
                  factType:
                    e.classification === 'verified_fact'
                      ? ('verified' as const)
                      : e.classification === 'observation' && e.sourceUrl
                        ? ('sourced' as const)
                        : ('inferred' as const)
                })),
                suggestedMedia: { mode: 'none' as const },
                noveltyNote: `Hook formula ${item.suggestedHookFormula}; style ${item.contentStyle}`,
                score: 85,
                groundingScore: item.supportingEvidence.some(
                  e => e.classification === 'verified_fact'
                )
                  ? 90
                  : 70,
                originalityScore: 85,
                unsupportedClaims: [],
                sourceIds: item.supportingEvidence
                  .map(e => e.sourceUrl)
                  .filter(Boolean),
                risks: item.needsPersonalInput
                  ? ['Needs author personal perspective or anecdote before publishing.']
                  : [],
                status: 'proposed',
                formatFit: [DEFAULT_FORMAT],
                skillIds: skillChoice,
                targetFormats: initialTargetFormats({
                  enabled: enabledFormats,
                  fit: [DEFAULT_FORMAT],
                  channel: channels?.target ?? null,
                  goalPlatforms: cleanGoalPlatforms(goal.platforms)
                })
              }
            })
          )
          if (ideationStep) {
            await tx
              .update(runStepsTable)
              .set({
                status: 'completed',
                completedAt: new Date(),
                durationMs: Date.now() - ideationStart,
                responseJson: {
                  mode: 'linkedin_intelligence_v1',
                  selected: li.ideas.length,
                  styleDiversityRatio: li.styleDiversityRatio,
                  hookDiversityRatio: li.hookDiversityRatio,
                  droppedRepeated: li.droppedRepeated,
                  droppedGeneric: li.droppedGeneric,
                  droppedInvalidUrls: li.droppedInvalidUrls,
                  downgradedEvidence: li.downgradedEvidence,
                  flaggedForPersonalInput: li.flaggedForPersonalInput,
                  model: li.modelUsed
                }
              })
              .where(eq(runStepsTable.id, ideationStep.id))
          }
          const [settled] = await tx
            .update(runsTable)
            .set({
              status: 'awaiting_idea_approval',
              currentStep: 2,
              totalSteps: 3,
              model: li.modelUsed,
              error: null
            })
            .where(
              and(
                eq(runsTable.id, runId),
                inArray(runsTable.status, ACTIVE_RUN_STATUSES)
              )
            )
            .returning({ id: runsTable.id })
          if (!settled) throw new RunStoppedError()
        })
        await refreshRunTotals(runId)
        return {
          ideasCount: li.ideas.length,
          findingsCount: findings.length,
          runId,
          status: 'awaiting_idea_approval'
        }
      }
    } catch (err) {
      console.warn(
        `LinkedIn-only ideation skill failed for run ${runId}; falling back to default ideation:`,
        err
      )
    }
  }

  // Over-generate so grounding, the review and the diversity filters have
  // something to choose from: the most original and engaging of a bigger
  // batch beat the only ones written.
  const candidateCount = Math.min(targetIdeas + 4, 16)
  // Each candidate is asked for one goal, the goals in turn, so every goal
  // picked for the run gets candidates of its own.
  const assignedGoals = spreadGoals(
    ctx.selectedGoals.map((_, i) => goalLabel(i)),
    candidateCount
  )

  // Earlier posts and ideas, so "fresh angle" means fresh for this account.
  // Ideas count whatever their status: re-proposing one the reviewer rejected
  // or has not got to yet is as much a repeat as re-proposing a post.
  const pastWork = [
    ...ctx.history.drafts.map(d => ({ hook: d.hook, body: d.body })),
    ...ctx.history.ideas
      .filter(i => i.runId !== runId)
      .map(i => ({
        hook: i.hookConcept,
        body: `${i.title} ${i.thesis} ${i.coreArgument}`
      }))
  ]

  let candidates: GeneratedIdeaItem[] = []
  let validated: GeneratedIdeaItem[] = []
  const discarded: Array<{ title: string; reason: string; goalId?: string }> =
    []
  let modelError: string | null = null

  // Every grounded idea is judged against the goal it was written for: its
  // reader, its message, its action. One that misses is discarded with why,
  // and the rest carry their score into selection.
  const goalMisses: Array<{ title: string; reason: string; goalId?: string }> =
    []
  let goalReviewed = 0
  // What the review judges originality and trend relevance against.
  const reviewContext = {
    platforms: platformIds,
    now: currentItems(corpus),
    earlier: ctx.history.ideas
      .filter(i => i.runId !== runId)
      .map(i => i.title)
      .filter(Boolean)
  }
  /** The ideas that achieve their goal; the misses are returned with why. */
  const judgeAgainstGoals = async (
    ideas: GeneratedIdeaItem[],
    shared: { stagger?: Stagger } | null = null
  ) => {
    const review = await reviewGoalFit(
      ctx,
      ideas,
      signal,
      channels?.target && channels.target !== 'linkedin'
        ? PLATFORMS[channels.target].label
        : null,
      style,
      reviewContext,
      shared
    )
    ideationUsage = addUsage(ideationUsage, review.usage)
    goalReviewed += review.reviews.filter(Boolean).length
    return applyGoalReviews(ideas, review.reviews)
  }
  const reviewAgainstGoals = async (ideas: GeneratedIdeaItem[]) => {
    const { kept, missed } = await judgeAgainstGoals(ideas)
    goalMisses.push(...missed)
    discarded.push(...missed)
    return kept
  }

  // Earlier ideas reworded, and two of this batch saying the same thing: the
  // word-overlap check below misses both, so they are dropped by meaning
  // first (../semantic-repeats). The earlier ideas' meaning is embedded while
  // the new ones are written; the check embeds only the new ones after.
  // Every earlier idea since the identity's switch (not only the prompt's
  // last 40), and what was written without an idea: posts from media and
  // blogs (../review-history loadMeaningHistory).
  const earlierIdeas = await loadMeaningHistory(db, ctx.account.id, runId).catch(err => {
    console.warn('Could not load the earlier work for the repeat check; using the recent ideas:', err)
    return ctx.history.ideas.filter(i => i.runId !== runId)
  })
  const ahead = embedAhead(earlierIdeas.map(ideaMeaningText), signal)

  // Written in parts at once when IDEATION_PARTS allows (./ideation-parts):
  // one call writing every idea took most of the run's time. With one part,
  // this is the single call and the review after it, as always.
  const written = await writeAndReviewIdeas({
    ctx,
    corpus,
    history: renderIdeationHistoryBlock(ctx, runId),
    candidateCount,
    assignedGoals,
    channels,
    style,
    maxParts: env.IDEATION_PARTS,
    seed: seedFrom(runId),
    abortSignal: signal,
    review: judgeAgainstGoals
  })
  // The review's spend was added as it came; ideation's is added here.
  ideationUsage = addUsage(ideationUsage, written.usage)
  // A run fails for the model only when every part did; one part lost
  // leaves the others' ideas.
  modelError = written.modelError
  const inParts = written.parts > 1
  const partErrors = written.partErrors
  candidates = written.candidates
  discarded.push(...written.discarded)
  goalMisses.push(...written.missed)
  discarded.push(...written.missed)
  validated = written.kept
  const grounded = written.grounded
  if (ideationStep) await recordStepUsage(runId, ideationStep.id, ideationUsage)
  // A call cancelled by the stop or the deadline is not a model error to
  // record on the step: the run is already settled.
  signal.throwIfAborted()

  // The better of two alike is kept.
  const repeats = await dropSemanticRepeats(validated, earlierIdeas, {
    priority: ideaQuality,
    abortSignal: signal,
    ahead
  })
  // Close to an earlier idea, though not a repeat: its originality says so.
  validated = repeats.kept.map((idea, i) =>
    withMeasuredNovelty(idea, repeats.closest[i] ?? null)
  )
  discarded.push(...repeats.dropped)

  // ------------------------------------------------------------ selection
  // Repeats of earlier work go first, so they cannot take a place from a
  // fresh idea; then the most varied set up to the target is kept, with
  // every goal leading at least one idea where a candidate allows.
  const goalIds = ctx.selectedGoals.map(g => g.id)
  const picked = selectIdeas(validated, pastWork, targetIdeas, goalIds)
  let selected = picked.selected
  let uncovered = picked.uncovered
  discarded.push(...picked.discarded)

  // A goal the user picked but no usable idea serves gets one more try, for
  // that goal alone: a second model call only when coverage needs it. It is
  // told which ideas missed their goal and why. When every idea missed, the
  // retry is a whole batch rather than leaving the run empty.
  let retried = false
  if (
    uncovered.length > 0 &&
    !modelError &&
    (selected.length > 0 || goalMisses.length > 0)
  ) {
    retried = true
    const missing = uncovered.map(id => goalLabel(goalIds.indexOf(id)))
    const retryCount =
      selected.length > 0 ? missing.length * 2 : candidateCount
    try {
      const retry = await generateIdeas({
        ctx,
        corpus,
        history: [
          renderIdeationHistoryBlock(ctx, runId),
          selected.length > 0
            ? `ALREADY PROPOSED IN THIS RUN — do not repeat these:\n${selected.map(i => `- ${i.title}`).join('\n')}`
            : '',
          goalMisses.length > 0
            ? `THESE IDEAS MISSED THEIR GOAL — write ones that achieve it:\n${goalMisses.map(m => `- ${m.title}: ${m.reason}`).join('\n')}`
            : ''
        ]
          .filter(Boolean)
          .join('\n\n'),
        candidateCount: retryCount,
        assignedGoals: spreadGoals(missing, retryCount),
        abortSignal: signal,
        channels
      })
      ideationUsage = addUsage(ideationUsage, retry.usage)
      candidates = [...candidates, ...retry.candidates]
      discarded.push(...retry.discarded)
      // Nor may the retry repeat the first batch.
      const retryRepeats = await dropSemanticRepeats(
        await reviewAgainstGoals(retry.valid),
        [...earlierIdeas, ...validated],
        // The earlier ideas and the first batch are embedded already.
        { priority: ideaQuality, abortSignal: signal, ahead }
      )
      const reviewed = retryRepeats.kept.map((idea, i) =>
        withMeasuredNovelty(idea, retryRepeats.closest[i] ?? null)
      )
      discarded.push(...retryRepeats.dropped)
      validated = [...validated, ...reviewed]
      if (selected.length === 0) {
        const again = selectIdeas(reviewed, pastWork, targetIdeas, goalIds)
        selected = again.selected
        uncovered = again.uncovered
        discarded.push(...again.discarded)
      } else {
        const fresh = reviewed.filter(
          idea =>
            checkNovelty(
              idea.hookConcept,
              `${idea.title} ${idea.thesis} ${idea.coreArgument}`,
              pastWork
            ).isNovel
        )
        const covered = coverEveryGoal(selected, fresh, goalIds, targetIdeas)
        selected = covered.selected
        uncovered = covered.uncovered
      }
    } catch (err) {
      // The run keeps what it has; the goal is reported as uncovered.
      if (err instanceof SkillError) {
        ideationUsage = addUsage(ideationUsage, err.usage)
      }
      console.warn('Ideation retry for uncovered goals failed:', err)
    }
    if (ideationStep) {
      await recordStepUsage(runId, ideationStep.id, ideationUsage)
    }
  }

  // Why each goal left without an idea has none, for the run page.
  const uncoveredGoals = uncovered.map(id => {
    const lost = discarded.find(d => d.goalId === id)
    return {
      goalId: id,
      goal: ctx.selectedGoals.find(g => g.id === id)?.title ?? id,
      reason: lost
        ? `Its ideas did not pass the checks. "${lost.title}": ${lost.reason}`
        : 'No usable idea was written for it.'
    }
  })

  // Source quality only over the ideas that state facts; the rest need none.
  const averageGrounding = averageOf(
    selected.map(i =>
      i.scorecard?.sources?.status === 'not_needed' ? null : i.groundingScore
    )
  )

  const ideationOutcome = {
    completedAt: new Date(),
    durationMs: Date.now() - ideationStart,
    tokens: ideationUsage.totalTokens,
    costUsd: ideationUsage.costUsd.toFixed(4),
    responseJson: {
      generated: candidates.length,
      survivedGrounding: grounded,
      selected: selected.length,
      discarded,
      perspectiveAngles: selected.map(i => i.perspectiveAngle),
      ideasPerGoal: ctx.selectedGoals.map(g => ({
        goal: g.title,
        ideas: selected.filter(i => i.goalId === g.id).length,
        alsoServedBy: selected.filter(
          i => i.goalId !== g.id && (i.goalIds ?? []).includes(g.id)
        ).length
      })),
      retriedForGoals: retried,
      // Written in parts at once (IDEATION_PARTS): how many, and why any failed.
      ...(inParts
        ? {
            writtenInParts: written.parts,
            ...(partErrors.length > 0 ? { failedParts: partErrors } : {})
          }
        : {}),
      uncoveredGoals,
      goalReview: {
        reviewed: goalReviewed,
        missedGoal: goalMisses.length,
        averageGoalFit: averageOf(selected.map(i => i.goalFitScore))
      },
      averageScores: {
        engagement: averageOf(selected.map(i => i.scorecard?.engagement?.score)),
        originality: averageOf(selected.map(i => i.scorecard?.originality?.score)),
        trendRelevance: averageOf(selected.map(i => i.scorecard?.trendRelevance?.score)),
        brandFit: averageOf(selected.map(i => i.scorecard?.brandFit?.score))
      },
      noSourcesNeeded: selected.filter(
        i => i.scorecard?.sources?.status === 'not_needed'
      ).length,
      averageGroundingScore: averageGrounding,
      model: handle.modelId,
      usage: ideationUsage
    }
  }

  if (selected.length === 0) {
    if (ideationStep) {
      await db
        .update(runStepsTable)
        .set({
          ...ideationOutcome,
          status: 'failed',
          error: modelError || NO_IDEAS_RUN_REASON
        })
        .where(eq(runStepsTable.id, ideationStep.id))
    }
    // The caller fails the run with this message and settles its totals.
    throw new Error(modelError || NO_IDEAS_RUN_ERROR)
  }

  // One transaction: inserting ideas row by row meant a failure part-way
  // (a model-written value too long for its column, say) left some ideas
  // saved on a run that then read as failed.
  const goalsById = new Map(ctx.selectedGoals.map(g => [g.id, g]))
  const opportunities = await tagOpportunities(selected, (idea, ref) => ({
    ref,
    title: idea.title,
    thesis: idea.thesis,
    angle: idea.angle
  }))
  await db.transaction(async tx => {
    // Inside the transaction, so a run failed at its deadline or stopped
    // meanwhile gets neither the ideas nor the status that goes with them.
    signal.throwIfAborted()
    await tx.insert(ideasTable).values(
      selected.map((idea, index) => {
        // Validation guarantees one of the run's goals.
        const goal = goalsById.get(idea.goalId!)!
        return {
        opportunity: opportunities[index] ?? null,
        accountId: ctx.account.id,
        runId,
        goalId: goal.id,
        goalIds: idea.goalIds?.length ? idea.goalIds : [goal.id],
        goalSnapshot: snapshotGoal(goal),
        title: idea.title,
        thesis: idea.thesis,
        perspectiveAngle: idea.perspectiveAngle,
        hook: idea.hookConcept,
        angle: idea.angle,
        format: idea.format,
        whyNow: idea.whyNow,
        hookConcept: idea.hookConcept,
        coreArgument: idea.coreArgument,
        audienceTakeaway: withReaderGroup(
          idea.audienceTakeaway,
          idea.targetAudience
        ),
        supportingEvidence: idea.supportingEvidence,
        // Drafting gives every post an image designed from its text; the
        // brief is kept so that image starts from the idea's direction.
        suggestedMedia: {
          mode: 'none' as const,
          brief: idea.suggestedMedia?.brief
        },
        noveltyNote: idea.noveltyNote,
        score: shownScore(idea),
        groundingScore: idea.groundingScore ?? 80,
        originalityScore: idea.originalityScore ?? 80,
        goalFitScore: idea.goalFitScore ?? null,
        goalFitNote: idea.goalFitNote ?? null,
        scorecard: idea.scorecard ?? null,
        unsupportedClaims: idea.unsupportedClaims || [],
        sourceIds: idea.sourceIds || [],
        risks: idea.risks || [],
        status: 'proposed',
        formatFit: idea.formatFit ?? [],
        skillIds: skillChoice,
        targetFormats: initialTargetFormats({
          enabled: enabledFormats,
          fit: cleanFormats(idea.formatFit),
          channel: channels?.target ?? null,
          goalPlatforms: cleanGoalPlatforms(goal.platforms)
        })
        }
      })
    )

    if (ideationStep) {
      await tx
        .update(runStepsTable)
        .set({ ...ideationOutcome, status: 'completed', error: null })
        .where(eq(runStepsTable.id, ideationStep.id))
    }

    const [settled] = await tx
      .update(runsTable)
      .set({
        status: 'awaiting_idea_approval',
        currentStep: 2,
        totalSteps: 3,
        model: handle.modelId,
        error: null
      })
      .where(
        and(
          eq(runsTable.id, runId),
          inArray(runsTable.status, ACTIVE_RUN_STATUSES)
        )
      )
      .returning({ id: runsTable.id })
    // Stopped since the check above, before the stop check noticed: the
    // ideas go back with the transaction.
    if (!settled) throw new RunStoppedError()
  })

  await refreshRunTotals(runId)

  return {
    ideasCount: selected.length,
    findingsCount: findings.length,
    runId,
    status: 'awaiting_idea_approval'
  }
}
