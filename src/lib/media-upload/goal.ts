import 'server-only'

import { db } from '@/db'
import { goalsTable } from '@/db/schema'
import { goalPlatformsLabel } from '@/lib/formats'
import { and, desc, eq } from 'drizzle-orm'
import { loadGenerationContext, type GenerationContext } from '~/lib/ai/context'
import type { SkillChoice } from '~/lib/skill-library'

/**
 * The goal posts made from uploaded media serve (2026-12-14): picked on
 * Create from media and Short video, kept on the job while they are written
 * and in payload.upload once saved, so Regenerate serves the same one.
 * `null` is "No specific goal". A post saved before the goal could be
 * picked has none recorded (undefined) and is written as it was then.
 */

/** A goal as the pages offer it. */
export interface MediaGoalChoice {
  id: string
  title: string
  /** "LinkedIn only" for a goal meant for some platforms; null for all of them. */
  platformsLabel: string | null
}

/** The identity's active goals, newest first: the ones a post can be made for. */
export async function loadMediaGoalChoices(accountId: string): Promise<MediaGoalChoice[]> {
  const rows = await db
    .select({
      id: goalsTable.id,
      title: goalsTable.title,
      platforms: goalsTable.platforms
    })
    .from(goalsTable)
    .where(and(eq(goalsTable.accountId, accountId), eq(goalsTable.isActive, true)))
    .orderBy(desc(goalsTable.createdAt))
  return rows.map(row => ({
    id: row.id,
    title: row.title,
    platformsLabel: goalPlatformsLabel(row.platforms)
  }))
}

/** Whether a goal is the identity's: a request naming another is refused. */
export async function isOwnGoal(accountId: string, goalId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: goalsTable.id })
    .from(goalsTable)
    .where(and(eq(goalsTable.id, goalId), eq(goalsTable.accountId, accountId)))
    .limit(1)
  return Boolean(row)
}

/**
 * What posts from uploaded media are written with: the identity's details
 * and the goal picked for them, which every post then serves (goalChosen).
 * Undefined (nothing recorded) keeps the identity's newest goal, followed
 * only where the media is about it. The skills picked are added to those of
 * the goal.
 */
export async function loadMediaContext(
  accountId: string,
  goalId: string | null | undefined,
  /** The skills picked (SkillChoice); null for the "always on" ones. */
  skills: SkillChoice = null
): Promise<GenerationContext> {
  if (goalId === undefined) return loadGenerationContext(accountId, { skills })
  const ctx = await loadGenerationContext(accountId, {
    goalIds: goalId ? [goalId] : [],
    skills
  })
  return { ...ctx, goalChosen: true }
}
