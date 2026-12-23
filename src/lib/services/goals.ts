import 'server-only'

import { db } from '@/db'
import { goalsTable } from '@/db/schema'
import { requireOwnedAccount } from '@/lib/account-guard'
import { loadGenerationContext } from '@/lib/ai/context'
import { SkillError } from '@/lib/ai/run-skill'
import {
  GoalSuggestionError,
  suggestGoals,
  type GoalSuggestion
} from '@/lib/ai/skills/goal-suggestions'
import { suggestLinkedInGoals } from '@/lib/ai/skills/linkedin-goals'
import { isLinkedInOnlyRun } from '@/lib/linkedin-insights/cache'
import { getLinkedInInsightsRow } from '@/lib/linkedin-insights/store'
import { loadAndAnalyzeLinkedIn } from '@/lib/linkedin-analytics/store'
import { postDraftsTable } from '@/db/schema'
import { withAiSpend } from '@/lib/ai/spend'
import type { AiSpendSource } from '@/lib/ai/spend-sources'
import { cleanGoalPlatforms } from '@/lib/formats'
import { cleanGoalCtas } from '@/lib/goal-ctas'
import type { GoalObjective } from '@/lib/goal-objectives'
import {
  duplicateGoalMessage,
  goalPayloadError,
  hasGoalTitle
} from '@/lib/goal-titles'
import { idSchema } from '@/lib/ids'
import { cleanSkillChoice, type SkillChoice } from '@/lib/skill-library'
import {
  AccountIdSchema,
  GoalPayloadSchema,
  parseSetupPayload,
  SetupInputError
} from '@/lib/setup-payloads'
import { and, desc, eq, inArray, ne } from 'drizzle-orm'
import { z } from 'zod'
import type { ActorContext } from './context'

/** Only what a user needs to steer a run: what to achieve and what to land. */
export type GoalPayload = {
  title: string
  objectiveType: GoalObjective
  keyMessage: string
  /** What readers are asked to do, each with its link if it has one. */
  ctas: Array<{ action: string; url?: string | null }>
  linkStrategy: 'body' | 'first_comment'
  platforms?: string[]
  /** Skills every piece for this goal uses; absent keeps the saved ones. */
  skillIds?: string[]
}

const GoalIdSchema = idSchema('Invalid goal identifier')
const CreateGoalOptionsSchema = z
  .object({ active: z.boolean().optional() })
  .optional()

export function toGoalColumns(payload: GoalPayload) {
  return {
    title: payload.title.trim(),
    objective: payload.objectiveType,
    keyMessage: payload.keyMessage.trim(),
    ctas: cleanGoalCtas(payload.ctas),
    // Superseded by ctas; cleared so they never disagree with it.
    desiredAction: null,
    targetUrl: null,
    linkStrategy: (payload.linkStrategy === 'body'
      ? 'body'
      : 'first_comment') as GoalPayload['linkStrategy'],
    ...(payload.platforms
      ? { platforms: cleanGoalPlatforms(payload.platforms) }
      : {}),
    // Ids from another identity are never used: a call picks from its own.
    ...(payload.skillIds ? { skillIds: cleanSkillChoice(payload.skillIds) ?? [] } : {})
  }
}

function validateGoalPayload(payload: GoalPayload) {
  const error = goalPayloadError(payload)
  if (error) throw new SetupInputError(error)
}

async function assertTitleIsNew(
  accountId: string,
  title: string,
  exceptGoalId?: string
) {
  const rows = await db
    .select({ title: goalsTable.title })
    .from(goalsTable)
    .where(
      exceptGoalId
        ? and(
            eq(goalsTable.accountId, accountId),
            ne(goalsTable.id, exceptGoalId)
          )
        : eq(goalsTable.accountId, accountId)
    )
  if (
    hasGoalTitle(
      rows.map(r => r.title),
      title
    )
  ) {
    throw new SetupInputError(duplicateGoalMessage(title))
  }
}

export async function listIdentityGoals(
  accountId: string,
  options?: { activeOnly?: boolean }
) {
  return db
    .select({
      id: goalsTable.id,
      title: goalsTable.title,
      objective: goalsTable.objective,
      keyMessage: goalsTable.keyMessage,
      ctas: goalsTable.ctas,
      linkStrategy: goalsTable.linkStrategy,
      platforms: goalsTable.platforms,
      isActive: goalsTable.isActive,
      createdAt: goalsTable.createdAt
    })
    .from(goalsTable)
    .where(
      options?.activeOnly
        ? and(eq(goalsTable.accountId, accountId), eq(goalsTable.isActive, true))
        : eq(goalsTable.accountId, accountId)
    )
    .orderBy(desc(goalsTable.isActive), desc(goalsTable.createdAt))
}

export async function insertGoalForActor(
  actor: ActorContext,
  rawPayload: GoalPayload,
  rawOptions?: { active?: boolean }
) {
  const accountId = parseSetupPayload(AccountIdSchema, actor.accountId)
  await requireOwnedAccount(actor.userId, accountId)
  const payload = parseSetupPayload(GoalPayloadSchema, rawPayload)
  const options = parseSetupPayload(CreateGoalOptionsSchema, rawOptions)
  validateGoalPayload(payload)
  await assertTitleIsNew(accountId, payload.title)

  const [created] = await db
    .insert(goalsTable)
    .values({
      accountId,
      ...toGoalColumns(payload),
      isActive: options?.active ?? true
    })
    .returning({
      id: goalsTable.id,
      title: goalsTable.title,
      objective: goalsTable.objective,
      isActive: goalsTable.isActive
    })
  return { goal: created! }
}

/**
 * Saves several goals at once (the suggested goals the user ticked), in one
 * transaction: all are saved, or none when one is invalid or repeats a
 * title. Active, as a goal made by hand is.
 */
export async function insertGoalsForActor(
  actor: ActorContext,
  rawPayloads: unknown
) {
  const accountId = parseSetupPayload(AccountIdSchema, actor.accountId)
  await requireOwnedAccount(actor.userId, accountId)
  const payloads = parseSetupPayload(
    z.array(GoalPayloadSchema).min(1, 'Pick a goal to save.').max(20),
    rawPayloads
  )
  const existing = await db
    .select({ title: goalsTable.title })
    .from(goalsTable)
    .where(eq(goalsTable.accountId, accountId))
  const titles = existing.map(r => r.title)
  for (const payload of payloads) {
    validateGoalPayload(payload)
    // Neither a saved goal's title nor another one of these
    if (hasGoalTitle(titles, payload.title)) {
      throw new SetupInputError(duplicateGoalMessage(payload.title))
    }
    titles.push(payload.title)
  }
  const created = await db
    .insert(goalsTable)
    .values(
      payloads.map(payload => ({
        accountId,
        ...toGoalColumns(payload),
        isActive: true
      }))
    )
    .returning({ id: goalsTable.id, title: goalsTable.title })
  return { goals: created }
}

export async function updateGoalForActor(
  actor: ActorContext,
  rawGoalId: string,
  rawPayload: GoalPayload
) {
  const goalId = parseSetupPayload(GoalIdSchema, rawGoalId)
  const accountId = parseSetupPayload(AccountIdSchema, actor.accountId)
  await requireOwnedAccount(actor.userId, accountId)
  const payload = parseSetupPayload(GoalPayloadSchema, rawPayload)
  validateGoalPayload(payload)
  await assertTitleIsNew(accountId, payload.title, goalId)

  const [updated] = await db
    .update(goalsTable)
    .set({ ...toGoalColumns(payload), updatedAt: new Date() })
    .where(and(eq(goalsTable.id, goalId), eq(goalsTable.accountId, accountId)))
    .returning({
      id: goalsTable.id,
      title: goalsTable.title,
      objective: goalsTable.objective,
      isActive: goalsTable.isActive
    })
  if (!updated) throw new SetupInputError('Goal not found.')
  return { goal: updated }
}

export async function resumeGoalForActor(
  actor: ActorContext,
  rawGoalId: string
) {
  const goalId = parseSetupPayload(GoalIdSchema, rawGoalId)
  const accountId = parseSetupPayload(AccountIdSchema, actor.accountId)
  await requireOwnedAccount(actor.userId, accountId)
  const [resumed] = await db
    .update(goalsTable)
    .set({ isActive: true, updatedAt: new Date() })
    .where(and(eq(goalsTable.id, goalId), eq(goalsTable.accountId, accountId)))
    .returning({ id: goalsTable.id, title: goalsTable.title })
  if (!resumed) throw new SetupInputError('Goal not found.')
  return { goal: resumed }
}

export async function deleteGoalForActor(
  actor: ActorContext,
  rawGoalId: string
) {
  const goalId = parseSetupPayload(GoalIdSchema, rawGoalId)
  const accountId = parseSetupPayload(AccountIdSchema, actor.accountId)
  await requireOwnedAccount(actor.userId, accountId)
  const [deleted] = await db
    .delete(goalsTable)
    .where(and(eq(goalsTable.id, goalId), eq(goalsTable.accountId, accountId)))
    .returning({ id: goalsTable.id, title: goalsTable.title })
  if (!deleted) throw new SetupInputError('Goal not found.')
  return { goal: deleted }
}

/** At most this many goals are deleted in one request. */
const MAX_BULK_DELETE = 200

/**
 * Deletes several of the identity's goals at once (Select, then Delete).
 * Ids that are not this identity's goals are left alone. Returns how many
 * were deleted.
 */
export async function deleteGoalsForActor(
  actor: ActorContext,
  rawGoalIds: unknown
) {
  const goalIds = parseSetupPayload(
    z.array(GoalIdSchema).min(1, 'Pick a goal to delete.').max(MAX_BULK_DELETE),
    rawGoalIds
  )
  const accountId = parseSetupPayload(AccountIdSchema, actor.accountId)
  await requireOwnedAccount(actor.userId, accountId)
  const deleted = await db
    .delete(goalsTable)
    .where(
      and(
        inArray(goalsTable.id, [...new Set(goalIds)]),
        eq(goalsTable.accountId, accountId)
      )
    )
    .returning({ id: goalsTable.id })
  return { deleted: deleted.map(d => d.id) }
}

export async function suggestGoalsForActor(
  actor: ActorContext,
  options?: {
    spendSource?: AiSpendSource
    /** The skills ticked for these suggestions; null for the always-on ones. */
    skills?: SkillChoice
  }
): Promise<
  | { success: true; suggestions: GoalSuggestion[] }
  | { success: false; error: string }
> {
  try {
    await requireOwnedAccount(actor.userId, actor.accountId)
    const ctx = await loadGenerationContext(actor.accountId, {
      skills: options?.skills ?? null
    })
    const suggestions = await withAiSpend(
      {
        source: options?.spendSource ?? 'identity',
        accountId: actor.accountId,
        userId: actor.userId
      },
      async (): Promise<GoalSuggestion[]> => {
        // Automatic LinkedIn-only goals mode (Phase 3): uses cached Phase 1
        // research brief + Phase 2 analytics + recent hooks. Non-LinkedIn and
        // multi-platform identities keep the exact existing suggestGoals flow.
        if (isLinkedInOnlyRun(ctx.prefs.channels.platforms)) {
          try {
            const [insightsRow, analyticsReport, recentDrafts] =
              await Promise.all([
                getLinkedInInsightsRow(db, actor.accountId),
                loadAndAnalyzeLinkedIn(db, actor.accountId),
                db
                  .select({ hook: postDraftsTable.hook })
                  .from(postDraftsTable)
                  .where(
                    and(
                      eq(postDraftsTable.accountId, actor.accountId),
                      eq(postDraftsTable.platform, 'linkedin')
                    )
                  )
                  .orderBy(desc(postDraftsTable.createdAt))
                  .limit(10)
              ])
            const linkedIn = await suggestLinkedInGoals(ctx, {
              researchBrief: insightsRow?.brief ?? null,
              analyticsReport,
              recentPublishedHooks: recentDrafts.map(d => d.hook)
            })
            if (linkedIn.goals.length > 0) {
              return linkedIn.goals.map(g => ({
                title: g.title,
                objectiveType: g.objectiveType,
                keyMessage: g.keyMessage,
                desiredAction: g.desiredAction,
                targetUrl: g.targetUrl,
                basedOn: g.measurementHint
                  ? `${g.basedOn} (measure: ${g.measurementHint})`
                  : g.basedOn
              }))
            }
          } catch (err) {
            console.warn(
              'LinkedIn goals skill failed; falling back to default goal suggestions:',
              err
            )
          }
        }
        return suggestGoals(ctx)
      }
    )
    if (suggestions.length === 0) {
      return {
        success: false,
        error:
          'No new goals could be suggested. Try again, or add more to your profile.'
      }
    }
    return { success: true, suggestions }
  } catch (error) {
    if (error instanceof GoalSuggestionError) {
      return { success: false, error: error.message }
    }
    if (error instanceof SkillError && error.reason === 'not_configured') {
      return {
        success: false,
        error:
          'AI is not configured. Set ANTHROPIC_API_KEY or AI_GATEWAY_API_KEY to suggest goals.'
      }
    }
    if (error instanceof SkillError && error.reason === 'spend_limit') {
      return { success: false, error: error.message }
    }
    if (error instanceof Error && error.name === 'NotFoundError') {
      return { success: false, error: error.message }
    }
    console.error('Goal suggestions failed:', error)
    return {
      success: false,
      error:
        error instanceof SkillError && error.reason === 'timeout'
          ? 'Suggesting goals took too long. Please try again.'
          : 'Goals could not be suggested. Please try again.'
    }
  }
}
