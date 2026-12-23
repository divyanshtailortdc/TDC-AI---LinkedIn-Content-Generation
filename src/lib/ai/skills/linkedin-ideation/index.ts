import 'server-only'

import type { GenerationContext } from '@/lib/ai/context'
import { runSkill } from '@/lib/ai/run-skill'
import { goalServes } from '@/lib/formats'
import type { LinkedInAnalyticsReport } from '@/lib/linkedin-analytics/types'
import type { LinkedInResearchBrief, LinkedInResearchSource } from '@/lib/linkedin-insights/types'
import { guardLinkedInIdeas, type GuardedLinkedInIdeasResult } from './guard'
import { buildPrompt, INSTRUCTIONS } from './prompt'
import { LinkedInIdeationModelSchema } from './schema'

export type { LinkedInIdeaItem, LinkedInContentStyle } from './schema'

const TIMEOUT_MS = 120_000

/**
 * Dedicated LinkedIn-only ideation skill (Phase 3).
 * Completely isolated from the shared multi-platform ideation skill so
 * multi-platform and non-LinkedIn runs keep their exact existing behavior.
 */
export async function generateLinkedInIdeas(
  ctx: GenerationContext,
  options: {
    researchBrief?: LinkedInResearchBrief | null
    researchSources?: LinkedInResearchSource[]
    analyticsReport?: LinkedInAnalyticsReport | null
    recentTopics?: string[]
    recentFormulaIds?: string[]
    targetCount?: number
  } = {}
): Promise<GuardedLinkedInIdeasResult & { modelUsed: string }> {
  const targetCount = Math.max(1, Math.min(10, options.targetCount ?? ctx.prefs.ideasPerRun))
  const linkedinGoals = ctx.selectedGoals.filter(g => goalServes(g, 'linkedin'))
  const goalsForRun = linkedinGoals.length > 0 ? linkedinGoals : ctx.selectedGoals

  const allowedSourceUrls = new Set<string>()
  const verifiedSourceUrls = new Set<string>()
  const corpusTexts: string[] = []

  for (const doc of ctx.knowledgeDocs) {
    const ref = doc.sourceUrl?.trim() || `knowledge://${doc.id}`
    allowedSourceUrls.add(ref)
    verifiedSourceUrls.add(ref)
    corpusTexts.push(doc.title, doc.summary ?? '')
  }
  for (const src of options.researchSources ?? []) {
    allowedSourceUrls.add(src.url)
    if (src.pageVerified && src.origin !== 'web') verifiedSourceUrls.add(src.url)
    if (
      src.pageVerified &&
      ['official', 'news', 'industry', 'reference', 'knowledge', 'own'].includes(src.tier)
    ) {
      verifiedSourceUrls.add(src.url)
    }
    corpusTexts.push(src.title, src.snippet)
  }
  if (options.researchBrief) {
    for (const list of [
      options.researchBrief.industryTrends,
      options.researchBrief.emergingTopics,
      options.researchBrief.customerProblems,
      options.researchBrief.marketDevelopments
    ]) {
      for (const item of list) {
        for (const u of item.sourceUrls) {
          allowedSourceUrls.add(u)
          if (item.classification === 'verified_fact') verifiedSourceUrls.add(u)
        }
      }
    }
  }

  const result = await runSkill({
    stage: 'ideation',
    instructions: INSTRUCTIONS,
    prompt: buildPrompt({
      ctx,
      researchBrief: options.researchBrief ?? null,
      analyticsReport: options.analyticsReport ?? null,
      recentTopics: options.recentTopics,
      recentFormulaIds: options.recentFormulaIds,
      targetCount
    }),
    schema: LinkedInIdeationModelSchema,
    timeoutMs: TIMEOUT_MS,
    maxRetries: 1
  })

  const guarded = guardLinkedInIdeas(result.output.ideas, {
    recentTopics: options.recentTopics ?? [],
    allowedSourceUrls,
    verifiedSourceUrls,
    researchBrief: options.researchBrief ?? null,
    allowedGoalTitles: new Set(goalsForRun.map(g => g.title)),
    knownCorpusTexts: corpusTexts
  })

  return {
    ...guarded,
    modelUsed: `${result.providerName} (${result.modelId})`
  }
}
