'use server'

import { requireIdentityId } from '@/lib/identity'
import { requireUser } from '@/lib/session'
import {
  approveIdeaForUser,
  approveManyIdeasForIdentity,
  approveRunIdeasForUser,
  deleteIdeasForIdentity,
  editIdeaForUser,
  fetchIdeaStatusesForIdentity,
  rejectIdeaForUser,
  startDraftingForActor,
  stopDraftingForIdentity
} from '@/lib/services/ideas'
import { revalidatePath } from 'next/cache'
import { after } from 'next/server'

const scheduleAfter = (work: () => Promise<unknown>) => {
  after(work)
}

export async function approveIdea(ideaId: string) {
  const user = await requireUser()
  try {
    await approveIdeaForUser(user.id, ideaId)
    return { success: true }
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to approve idea' }
  }
}

export async function rejectIdea(ideaId: string, reason?: string) {
  const user = await requireUser()
  try {
    await rejectIdeaForUser(user.id, ideaId, reason)
    return { success: true }
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to reject idea' }
  }
}

export async function editIdea(
  ideaId: string,
  payload: {
    angle?: string
    hookConcept?: string
    mediaMode?: 'ai_generated' | 'stock' | 'none'
  }
) {
  const user = await requireUser()
  try {
    await editIdeaForUser(user.id, ideaId, payload)
    revalidatePath('/ideas')
    revalidatePath('/runs')
    return { success: true }
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to edit idea' }
  }
}

export async function draftSelectedIdeas(options: {
  ideaIds: string[]
  runId?: string
  formats?: string[]
  imageFormats?: string[]
  carouselFormats?: string[]
  skillIds?: string[] | null
}) {
  const user = await requireUser()
  try {
    const accountId = await requireIdentityId()
    const result = await startDraftingForActor(
      { userId: user.id, accountId },
      options,
      scheduleAfter
    )
    revalidatePath('/ideas')
    revalidatePath('/runs')
    return result
  } catch (err: any) {
    return {
      success: false as const,
      error: err.message || 'Failed to draft the selected ideas'
    }
  }
}

export async function fetchIdeaStatuses(ideaIds: string[]) {
  await requireUser()
  try {
    const accountId = await requireIdentityId()
    const ideas = await fetchIdeaStatusesForIdentity(
      accountId,
      ideaIds,
      scheduleAfter
    )
    return { success: true as const, ideas }
  } catch (err: any) {
    return {
      success: false as const,
      error: err.message || 'Failed to fetch the ideas'
    }
  }
}

/** Stop generating: the ideas being drafted go back to how they were. */
export async function stopDraftingIdeas(ideaIds: string[]) {
  const user = await requireUser()
  try {
    const accountId = await requireIdentityId()
    const result = await stopDraftingForIdentity(accountId, ideaIds)
    revalidatePath('/ideas')
    revalidatePath('/runs')
    return { success: true as const, ...result }
  } catch (err: any) {
    console.error(`Could not stop drafting for user ${user.id}:`, err?.message)
    return { success: false as const, error: 'Generation could not be stopped. Please try again.' }
  }
}

export async function approveAllIdeas(ideaIds: string[]) {
  await requireUser()
  try {
    const identityId = await requireIdentityId()
    const res = await approveManyIdeasForIdentity(identityId, ideaIds)
    if (!res.success) return res
    revalidatePath('/', 'layout')
    revalidatePath('/ideas')
    revalidatePath('/runs')
    return res
  } catch (err: any) {
    return {
      success: false as const,
      error: err.message || 'Failed to approve ideas'
    }
  }
}

export async function deleteIdeas(ideaIds: string[]) {
  await requireUser()
  try {
    const identityId = await requireIdentityId()
    const res = await deleteIdeasForIdentity(identityId, ideaIds)
    if (!res.success) return res
    revalidatePath('/', 'layout')
    revalidatePath('/ideas')
    revalidatePath('/runs')
    return res
  } catch (err: any) {
    return {
      success: false as const,
      error: err.message || 'Failed to delete the ideas'
    }
  }
}

export async function approveRunIdeas(runId: string, ideaIds: string[]) {
  const user = await requireUser()
  try {
    const res = await approveRunIdeasForUser(user.id, runId, ideaIds)
    if (!res.success) return res
    revalidatePath('/', 'layout')
    revalidatePath('/ideas')
    revalidatePath('/runs')
    return res
  } catch (err: any) {
    return {
      success: false as const,
      error: err.message || 'Failed to approve ideas'
    }
  }
}
