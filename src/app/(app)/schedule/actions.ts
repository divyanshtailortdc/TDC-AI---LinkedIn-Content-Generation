'use server'

import { requireIdentityId } from '@/lib/identity'
import type { SchedulePayload } from '@/lib/schedule-payload'
import { requireUser } from '@/lib/session'
import {
  planPostForIdentity,
  saveScheduleForActor,
  setPostPostedForIdentity
} from '@/lib/services/schedule'
import { DrizzleQueryError } from 'drizzle-orm/errors'
import { revalidatePath } from 'next/cache'

function revalidatePlanning() {
  revalidatePath('/schedule')
  revalidatePath('/posts')
}

export async function saveSchedule(
  rawAccountId: string,
  payload: SchedulePayload
) {
  const user = await requireUser()
  try {
    await saveScheduleForActor({ userId: user.id, accountId: rawAccountId }, payload)
    revalidatePath('/schedule')
    return { success: true }
  } catch (err: any) {
    if (err instanceof DrizzleQueryError) {
      console.error(`Failed to save the schedule of ${rawAccountId}:`, err)
      return {
        success: false,
        error: 'Could not save the schedule. Please try again.'
      }
    }
    return { success: false, error: err.message || 'Failed to save schedule' }
  }
}

export async function planPost(draftId: string, day: string | null) {
  await requireUser()
  try {
    const accountId = await requireIdentityId()
    await planPostForIdentity(accountId, draftId, day)
    revalidatePlanning()
    return { success: true }
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to plan the post' }
  }
}

export async function setPostPosted(
  draftId: string,
  posted: boolean,
  day: string
) {
  await requireUser()
  try {
    const accountId = await requireIdentityId()
    await setPostPostedForIdentity(accountId, draftId, posted, day)
    revalidatePlanning()
    return { success: true }
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to update the post'
    }
  }
}
