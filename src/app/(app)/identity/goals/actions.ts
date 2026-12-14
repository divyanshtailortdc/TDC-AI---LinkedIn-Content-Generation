'use server'

import { GOALS_PATH, IDENTITY_PATH } from '@/lib/identity-path'
import { requireUser } from '@/lib/session'
import { setupAction } from '@/lib/setup-action'
import {
  deleteGoalForActor,
  deleteGoalsForActor,
  insertGoalForActor,
  insertGoalsForActor,
  resumeGoalForActor,
  suggestGoalsForActor,
  updateGoalForActor,
  type GoalPayload
} from '@/lib/services/goals'
import type { GoalSuggestion } from '@/lib/ai/skills/goal-suggestions'
import { revalidatePath } from 'next/cache'

export type { GoalPayload }

function revalidateGoals() {
  revalidatePath(GOALS_PATH)
  revalidatePath('/runs')
  revalidatePath(`${IDENTITY_PATH}/runs`)
  revalidatePath('/schedule')
  revalidatePath('/')
}

export async function createGoal(
  rawAccountId: string,
  rawPayload: GoalPayload,
  rawOptions?: { active?: boolean }
) {
  const user = await requireUser()
  return setupAction(async () => {
    await insertGoalForActor(
      { userId: user.id, accountId: rawAccountId },
      rawPayload,
      rawOptions
    )
    revalidateGoals()
    return {}
  })
}

/** Saves the ticked suggested goals in one go; returns the titles saved. */
export async function createGoals(
  rawAccountId: string,
  rawPayloads: GoalPayload[]
) {
  const user = await requireUser()
  return setupAction(async () => {
    const { goals } = await insertGoalsForActor(
      { userId: user.id, accountId: rawAccountId },
      rawPayloads
    )
    revalidateGoals()
    return { titles: goals.map(g => g.title) }
  })
}

export async function updateGoal(
  rawGoalId: string,
  rawAccountId: string,
  rawPayload: GoalPayload
) {
  const user = await requireUser()
  return setupAction(async () => {
    await updateGoalForActor(
      { userId: user.id, accountId: rawAccountId },
      rawGoalId,
      rawPayload
    )
    revalidateGoals()
    return {}
  })
}

export async function suggestGoalsAction(
  accountId: string
): Promise<
  | { success: true; suggestions: GoalSuggestion[] }
  | { success: false; error: string }
> {
  const user = await requireUser()
  return suggestGoalsForActor({ userId: user.id, accountId }, { spendSource: 'identity' })
}

export async function resumeGoal(rawGoalId: string, rawAccountId: string) {
  const user = await requireUser()
  return setupAction(async () => {
    await resumeGoalForActor({ userId: user.id, accountId: rawAccountId }, rawGoalId)
    revalidateGoals()
    return {}
  })
}

/** Deletes the picked goals in one go; returns the ids deleted. */
export async function deleteGoals(rawGoalIds: string[], rawAccountId: string) {
  const user = await requireUser()
  return setupAction(async () => {
    const { deleted } = await deleteGoalsForActor(
      { userId: user.id, accountId: rawAccountId },
      rawGoalIds
    )
    revalidateGoals()
    return { deleted }
  })
}

export async function deleteGoal(rawGoalId: string, rawAccountId: string) {
  const user = await requireUser()
  return setupAction(async () => {
    await deleteGoalForActor({ userId: user.id, accountId: rawAccountId }, rawGoalId)
    revalidateGoals()
    return {}
  })
}
