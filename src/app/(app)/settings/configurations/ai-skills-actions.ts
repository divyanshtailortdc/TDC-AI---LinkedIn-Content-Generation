'use server'

import { isAiSkillId } from '@/lib/ai-skills/registry'
import {
  loadAllAiSkillStates,
  setAiSkillEnabled,
  setCompetitorRefreshDays
} from '@/lib/ai-skills/server'
import { requireIdentityId } from '@/lib/identity'
import { requireUser } from '@/lib/session'
import { revalidatePath } from 'next/cache'

/**
 * Settings → Configurations (AI Skills & Capabilities). Each switch changes only its own
 * capability, for the active identity (ownership checked by getIdentity).
 * Turning Competitor Intelligence on does not research at once: the
 * background pass picks it up, or "Refresh now" on the Competitors step.
 */

type Result<T extends object> =
  ({ success: true } & T) | { success: false; error: string }

type SkillsState = Awaited<ReturnType<typeof loadAllAiSkillStates>>

async function run(
  work: (accountId: string) => Promise<void>
): Promise<Result<SkillsState>> {
  try {
    const accountId = await requireIdentityId()
    await work(accountId)
    // Every page: a switch shows or hides a setup step, sidebar links and
    // parts of ideas and posts (the (app) layout reads the switches).
    revalidatePath('/', 'layout')
    return { success: true, ...(await loadAllAiSkillStates(accountId)) }
  } catch (error) {
    console.error('An AI skill setting could not be saved:', error)
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : 'The setting could not be saved. Please try again.'
    }
  }
}

export async function setAiSkillAction(
  id: string,
  enabled: boolean
): Promise<Result<SkillsState>> {
  await requireUser()
  return run(async accountId => {
    if (!isAiSkillId(id))
      throw new Error('That capability no longer exists. Reload the page.')
    await setAiSkillEnabled(accountId, id, Boolean(enabled))
  })
}

export async function setCompetitorRefreshDaysAction(
  days: number
): Promise<Result<SkillsState>> {
  await requireUser()
  return run(accountId => setCompetitorRefreshDays(accountId, Number(days)))
}
