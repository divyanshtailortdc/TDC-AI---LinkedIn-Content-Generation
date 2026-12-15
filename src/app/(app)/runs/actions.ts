'use server'

import { IDENTITY_PATH, requireIdentityId } from '@/lib/identity'
import { requireUser } from '@/lib/session'
import {
  getRunStatusForUser,
  pollRunProgressForUser,
  pollRunsForIdentity,
  reanalyzeRunForUser,
  startRunForIdentity,
  stopRunForUser
} from '@/lib/services/runs'
import { revalidatePath } from 'next/cache'
import { after } from 'next/server'

const scheduleAfter = (work: () => Promise<unknown>) => {
  after(work)
}

export async function triggerNewRun(
  goalIds: string[],
  channel?: string | null,
  /** The skills picked for the run's ideas; null for the default. */
  skillIds?: string[] | null
) {
  await requireUser()
  try {
    const accountId = await requireIdentityId()
    const run = await startRunForIdentity(
      { accountId },
      goalIds,
      channel,
      scheduleAfter,
      skillIds
    )
    return { success: true, runId: run.id }
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to trigger run',
      runId: undefined
    }
  }
}

export async function stopRun(runId: string) {
  const user = await requireUser()
  try {
    const res = await stopRunForUser(user.id, runId)
    if (!res.success) return res
    revalidatePath('/runs')
    revalidatePath(`${IDENTITY_PATH}/runs`)
    return { success: true as const }
  } catch (err: any) {
    return {
      success: false as const,
      error: err.message || 'Failed to stop the run'
    }
  }
}

export async function reanalyzeRun(runId: string) {
  const user = await requireUser()
  try {
    const { runId: newRunId } = await reanalyzeRunForUser(user.id, runId, {
      schedule: scheduleAfter
    })
    revalidatePath('/runs')
    revalidatePath(`${IDENTITY_PATH}/runs`)
    return { success: true as const, runId: newRunId }
  } catch (err: any) {
    return {
      success: false as const,
      error: err.message || 'Failed to re-analyze the run',
      runId: undefined
    }
  }
}

export async function pollRuns(runIds: string[]) {
  await requireUser()
  try {
    const accountId = await requireIdentityId()
    const res = await pollRunsForIdentity(accountId, runIds)
    return { success: true as const, ...res }
  } catch (err: any) {
    return {
      success: false as const,
      error: err.message || 'Failed to fetch runs'
    }
  }
}

export async function pollRunProgress(runId: string, needFindings: boolean) {
  const user = await requireUser()
  try {
    const res = await pollRunProgressForUser(user.id, runId, needFindings)
    if (!res) return { success: false as const, error: 'Run not found' }
    return { success: true as const, ...res }
  } catch (err: any) {
    return {
      success: false as const,
      error: err.message || 'Failed to fetch run status'
    }
  }
}

export type RunStatusResponse =
  | { success: true; run: any; steps: any[]; findings: any[]; ideas: any[] }
  | {
      success: false
      error: string
      run?: undefined
      steps?: undefined
      findings?: undefined
      ideas?: undefined
    }

export async function fetchRunStatus(
  runId: string
): Promise<RunStatusResponse> {
  const user = await requireUser()
  try {
    const details = await getRunStatusForUser(user.id, runId)
    if (!details) return { success: false, error: 'Run not found' }
    return { success: true, ...details }
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to fetch run status'
    }
  }
}
