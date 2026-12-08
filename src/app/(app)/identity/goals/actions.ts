'use server'

import { GOALS_PATH, IDENTITY_PATH } from '@/lib/identity-path'
import { requireUser } from '@/lib/session'
import { setupAction } from '@/lib/setup-action'
import {
  deleteGoalForActor,
  insertGoalForActor,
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

export async function deleteGoal(rawGoalId: string, rawAccountId: string) {
  const user = await requireUser()
  return setupAction(async () => {
    await deleteGoalForActor({ userId: user.id, accountId: rawAccountId }, rawGoalId)
    revalidateGoals()
    return {}
  })
}
