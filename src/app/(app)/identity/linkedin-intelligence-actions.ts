'use server'

import { db } from '@/db'
import { ideasTable, postDraftsTable } from '@/db/schema'
import { requireOwnedAccount } from '@/lib/account-guard'
import { loadGenerationContext } from '@/lib/ai/context'
import { withAiSpend } from '@/lib/ai/spend'
import {
  suggestLinkedInGoals,
  type LinkedInGoalSuggestion
} from '@/lib/ai/skills/linkedin-goals'
import {
  generateLinkedInIdeas,
  type LinkedInIdeaItem
} from '@/lib/ai/skills/linkedin-ideation'
import { LinkedInIdeaItemSchema } from '@/lib/ai/skills/linkedin-ideation/schema'
import { writeLinkedInHumanPost } from '@/lib/ai/skills/linkedin-post-writer'
import { loadAndAnalyzeLinkedIn } from '@/lib/linkedin-analytics/store'
import { classifyLinkedInHook } from '@/lib/linkedin-hooks/formulas'
import { getLinkedInInsightsRow } from '@/lib/linkedin-insights/store'
import { ensureFreshLinkedInInsights } from '@/lib/linkedin-insights/refresh'
import {
  runLinkedInHumanizerLint,
  type HumanizerResult
} from '@/lib/linkedin-lint/humanizer'
import { requireUser } from '@/lib/session'
import { AccountIdSchema, parseSetupPayload } from '@/lib/setup-payloads'
import { and, desc, eq } from 'drizzle-orm'
import { z } from 'zod'

/**
 * Authenticated Server Actions for Phases 3 & 4 (strictly LinkedIn-only).
 * Every action checks requireUser() before any try block and scopes all DB
 * queries and AI spend to the caller's owned identity.
 */

type Result<T> = ({ success: true } & T) | { success: false; error: string }

const failure = (error: unknown, fallback: string) => ({
  success: false as const,
  error: error instanceof Error ? error.message : fallback
})

export async function suggestLinkedInGoalsAction(
  rawAccountId: string
): Promise<
  Result<{
    goals: LinkedInGoalSuggestion[]
    droppedDuplicates: number
    droppedInvalidUrls: number
    modelUsed: string
  }>
> {
  const user = await requireUser()
  try {
    const accountId = parseSetupPayload(AccountIdSchema, rawAccountId)
    await requireOwnedAccount(user.id, accountId)

    return await withAiSpend({ source: 'identity', accountId }, async () => {
      const [ctx, insightsRow, analyticsReport, recentDrafts] = await Promise.all([
        loadGenerationContext(accountId, { platform: 'linkedin' }),
        getLinkedInInsightsRow(db, accountId),
        loadAndAnalyzeLinkedIn(db, accountId),
        db
          .select({ hook: postDraftsTable.hook })
          .from(postDraftsTable)
          .where(
            and(
              eq(postDraftsTable.accountId, accountId),
              eq(postDraftsTable.platform, 'linkedin')
            )
          )
          .orderBy(desc(postDraftsTable.createdAt))
          .limit(10)
      ])

      const result = await suggestLinkedInGoals(ctx, {
        researchBrief: insightsRow?.brief ?? null,
        analyticsReport,
        recentPublishedHooks: recentDrafts.map(d => d.hook)
      })
      return { success: true, ...result }
    })
  } catch (error) {
    return failure(error, 'LinkedIn goal suggestions could not be generated.')
  }
}

const IdeationOptionsSchema = z
  .object({
    targetCount: z.number().int().min(1).max(10).optional()
  })
  .optional()

export async function generateLinkedInIdeasAction(
  rawAccountId: string,
  rawOptions?: unknown
): Promise<
  Result<{
    ideas: LinkedInIdeaItem[]
    styleDiversityRatio: number
    hookDiversityRatio: number
    droppedRepeated: number
    droppedGeneric: number
    droppedInvalidUrls: number
    downgradedEvidence: number
    flaggedForPersonalInput: number
    modelUsed: string
  }>
> {
  const user = await requireUser()
  try {
    const accountId = parseSetupPayload(AccountIdSchema, rawAccountId)
    await requireOwnedAccount(user.id, accountId)
    const options = IdeationOptionsSchema.parse(rawOptions)

    return await withAiSpend({ source: 'runs', accountId }, async () => {
      const ctx = await loadGenerationContext(accountId, { platform: 'linkedin' })
      // Auto-refresh stale LinkedIn insights before generating LinkedIn ideas.
      await ensureFreshLinkedInInsights(ctx).catch(() => null)

      const [insightsRow, analyticsReport, recentIdeas, recentDrafts] =
        await Promise.all([
          getLinkedInInsightsRow(db, accountId),
          loadAndAnalyzeLinkedIn(db, accountId),
          db
            .select({ title: ideasTable.title })
            .from(ideasTable)
            .where(eq(ideasTable.accountId, accountId))
            .orderBy(desc(ideasTable.createdAt))
            .limit(30),
          db
            .select({ hook: postDraftsTable.hook })
            .from(postDraftsTable)
            .where(
              and(
                eq(postDraftsTable.accountId, accountId),
                eq(postDraftsTable.platform, 'linkedin')
              )
            )
            .orderBy(desc(postDraftsTable.createdAt))
            .limit(12)
        ])

      const recentFormulaIds = recentDrafts
        .map(d => classifyLinkedInHook(d.hook).formulaId)
        .filter((id): id is Exclude<typeof id, 'unclassified'> => id !== 'unclassified')

      const result = await generateLinkedInIdeas(ctx, {
        researchBrief: insightsRow?.brief ?? null,
        researchSources: insightsRow?.sources ?? [],
        analyticsReport,
        recentTopics: recentIdeas
          .map(i => i.title)
          .filter((t): t is string => Boolean(t)),
        recentFormulaIds,
        targetCount: options?.targetCount
      })
      return { success: true, ...result }
    })
  } catch (error) {
    return failure(error, 'LinkedIn ideas could not be generated.')
  }
}

const DraftRequestSchema = z.object({
  idea: LinkedInIdeaItemSchema,
  suppliedPersonalContext: z.string().max(4000).nullable().optional(),
  forceJudge: z.boolean().optional()
})

export async function draftLinkedInPostAction(
  rawAccountId: string,
  rawPayload: unknown
): Promise<
  Result<{
    finalText: string
    revisionsUsed: number
    judgeRan: boolean
    humanizerScore: number
    passesTarget: boolean
    needsHumanReview: boolean
    humanReviewFlags: string[]
    modelUsed: string
  }>
> {
  const user = await requireUser()
  try {
    const accountId = parseSetupPayload(AccountIdSchema, rawAccountId)
    await requireOwnedAccount(user.id, accountId)
    const payload = DraftRequestSchema.parse(rawPayload)

    return await withAiSpend({ source: 'posts', accountId }, async () => {
      const [ctx, recentDrafts] = await Promise.all([
        loadGenerationContext(accountId, { platform: 'linkedin' }),
        db
          .select({ hook: postDraftsTable.hook })
          .from(postDraftsTable)
          .where(
            and(
              eq(postDraftsTable.accountId, accountId),
              eq(postDraftsTable.platform, 'linkedin')
            )
          )
          .orderBy(desc(postDraftsTable.createdAt))
          .limit(8)
      ])
      const recentFormulaIds = recentDrafts
        .map(d => classifyLinkedInHook(d.hook).formulaId)
        .filter((id): id is Exclude<typeof id, 'unclassified'> => id !== 'unclassified')

      const result = await writeLinkedInHumanPost({
        ctx,
        idea: payload.idea,
        suppliedPersonalContext: payload.suppliedPersonalContext ?? null,
        recentFormulaIds,
        forceJudge: payload.forceJudge
      })

      return {
        success: true,
        finalText: result.finalText,
        revisionsUsed: result.revisionsUsed,
        judgeRan: result.judgeRan,
        humanizerScore: result.humanizer.score,
        passesTarget: result.verdict
          ? result.verdict.passesTarget
          : result.humanizer.passesTarget,
        needsHumanReview: result.post.needsHumanReview,
        humanReviewFlags: result.post.humanReviewFlags,
        modelUsed: result.modelUsed
      }
    })
  } catch (error) {
    return failure(error, 'LinkedIn post could not be drafted.')
  }
}

export async function runLinkedInHumanizerCheckAction(
  rawAccountId: string,
  text: string,
  options?: { hasSuppliedPersonalStory?: boolean; allowQuestionOpener?: boolean }
): Promise<Result<{ result: HumanizerResult }>> {
  const user = await requireUser()
  try {
    const accountId = parseSetupPayload(AccountIdSchema, rawAccountId)
    await requireOwnedAccount(user.id, accountId)
    return {
      success: true,
      result: runLinkedInHumanizerLint(text, options)
    }
  } catch (error) {
    return failure(error, 'Humanizer check could not be completed.')
  }
}
