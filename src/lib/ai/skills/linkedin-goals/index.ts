import 'server-only'

import type { GenerationContext } from '@/lib/ai/context'
import { runSkill } from '@/lib/ai/run-skill'
import { collectAllowedUrls } from '@/lib/ai/skills/goal-suggestions/guard'
import { objectivesFor } from '@/lib/goal-objectives'
import type { LinkedInAnalyticsReport } from '@/lib/linkedin-analytics/types'
import type { LinkedInResearchBrief } from '@/lib/linkedin-insights/types'
import { guardLinkedInGoalSuggestions } from './guard'
import { buildPrompt, INSTRUCTIONS } from './prompt'
import { LinkedInGoalsModelSchema, type LinkedInGoalSuggestion } from './schema'

export type { LinkedInGoalSuggestion } from './schema'

const TIMEOUT_MS = 60_000

/**
 * Dedicated LinkedIn goals mode (Phase 3).
 * Completely isolated from the shared multi-platform goal-suggestions skill.
 */
export async function suggestLinkedInGoals(
  ctx: GenerationContext,
  options: {
    researchBrief?: LinkedInResearchBrief | null
    analyticsReport?: LinkedInAnalyticsReport | null
    recentPublishedHooks?: string[]
  } = {}
): Promise<{
  goals: LinkedInGoalSuggestion[]
  droppedDuplicates: number
  droppedInvalidUrls: number
  modelUsed: string
}> {
  const allowedUrls = collectAllowedUrls({
    websiteUrl: ctx.account.websiteUrl,
    bio: ctx.account.bio,
    offerings: ctx.offerings
  })
  const existingGoals = ctx.goals.map(g => g.title.trim()).filter(Boolean)
  const objectives = objectivesFor('professional')

  const result = await runSkill({
    stage: 'identity_setup',
    instructions: INSTRUCTIONS,
    prompt: buildPrompt({
      ctx,
      existingGoals,
      allowedUrls: [...allowedUrls.values()],
      objectives,
      researchBrief: options.researchBrief ?? null,
      analyticsReport: options.analyticsReport ?? null,
      recentPublishedHooks: options.recentPublishedHooks
    }),
    schema: LinkedInGoalsModelSchema,
    timeoutMs: TIMEOUT_MS,
    maxRetries: 1
  })

  const guarded = guardLinkedInGoalSuggestions(result.output.goals, {
    existingGoals,
    allowedUrls,
    objectives
  })

  return {
    goals: guarded.kept,
    droppedDuplicates: guarded.droppedDuplicates,
    droppedInvalidUrls: guarded.droppedInvalidUrls,
    modelUsed: `${result.providerName} (${result.modelId})`
  }
}
