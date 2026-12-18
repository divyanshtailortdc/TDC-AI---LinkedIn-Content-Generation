'use server'

import { db } from '@/db'
import { brandThemesTable } from '@/db/schema'
import {
  BRAND_THEME_PATH,
  BrandThemePayloadSchema,
  type BackgroundPattern
} from '@/lib/brand/theme'
import { requireIdentityId } from '@/lib/identity'
import { PostLockedError } from '@/lib/publishing/post-lock'
import { requireUser } from '@/lib/session'
import {
  addPostVersionForActor,
  approveDraftForIdentity,
  deleteDraftForActor,
  loadPostVersionsForIdentity,
  loadPostVersionTextForIdentity,
  regeneratePostForActor,
  regeneratePostMediaForActor,
  rejectDraftForIdentity,
  removePostMediaForIdentity,
  setDraftHiddenForIdentity,
  setPostMediaFormatForIdentity,
  switchPostVersionForIdentity,
  updateDraftForIdentity,
  updatePostMediaForIdentity
} from '@/lib/services/posts'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { SkillError } from '~/lib/ai/run-skill'
import { cleanSkillChoice } from '~/lib/skill-library'
import { isMediaPostPart } from '~/lib/media-upload/drafts'
import {
  RegenerateMediaError,
  regenerateSavedMediaPost
} from '~/lib/media-upload/regenerate'
import { versionNumbersOf } from '~/lib/post-revisions'
import { loadPostsPage } from './posts-data'

export async function loadMorePosts(cursorId: string | null) {
  await requireUser()
  try {
    if (cursorId !== null && !z.string().uuid().safeParse(cursorId).success) {
      return { success: false as const, error: 'Invalid page reference.' }
    }
    const accountId = await requireIdentityId()
    const { posts, nextCursor } = await loadPostsPage(accountId, { cursorId })
    return { success: true as const, posts, nextCursor }
  } catch (err: any) {
    return {
      success: false as const,
      error: err.message || 'Could not load more posts.'
    }
  }
}

/**
 * Saves edits as a new version. `baseVersion`: they were made to that
 * version, not the one in use; the post then goes back to review, so it
 * comes back whole (`post`).
 */
export async function updateDraft(
  draftId: string,
  payload: {
    hook?: string
    body?: string
    firstComment?: string
    caption?: string
    title?: string
  },
  baseVersion?: number
) {
  await requireUser()
  try {
    const identityId = await requireIdentityId()
    const res = await updateDraftForIdentity(identityId, draftId, payload, baseVersion)
    if (!res.backToReview) return { success: true as const, ...res, post: null }
    const { posts } = await loadPostsPage(identityId, { ids: [draftId] })
    revalidatePath('/posts')
    return { success: true as const, ...res, post: posts[0] ?? null }
  } catch (err: any) {
    return { success: false as const, error: err.message || 'Failed to update draft' }
  }
}

export async function addPostVersion(
  draftId: string,
  formatId: string,
  withImage?: boolean
) {
  const user = await requireUser()
  try {
    const accountId = await requireIdentityId()
    const { draftId: newId } = await addPostVersionForActor(
      { userId: user.id, accountId },
      draftId,
      formatId,
      withImage,
      'posts'
    )
    const { posts } = await loadPostsPage(accountId, { ids: [newId] })
    revalidatePath('/posts')
    return { success: true as const, post: posts[0] ?? null }
  } catch (err: any) {
    return {
      success: false as const,
      error: err.message || 'The new version could not be written.'
    }
  }
}

const MAX_INSTRUCTION_CHARS = 1000

export async function regeneratePost(
  draftId: string,
  instruction?: string | null,
  /** The skills ticked in Regenerate; absent or null for the idea's own. */
  skillIds?: string[] | null,
  /** The hook, the body or the whole post (the default). */
  part: string = 'post',
  /** Generate from versions: the version numbers to write a new one from. */
  versions?: number[]
) {
  const user = await requireUser()
  try {
    const accountId = await requireIdentityId()
    await regeneratePostForActor(
      { userId: user.id, accountId },
      draftId,
      instruction,
      'posts',
      skillIds ?? undefined,
      part,
      versions
    )
    const { posts } = await loadPostsPage(accountId, { ids: [draftId] })
    revalidatePath('/posts')
    return { success: true as const, post: posts[0] ?? null }
  } catch (err: any) {
    return {
      success: false as const,
      error: err.message || 'The new version could not be written.'
    }
  }
}

export async function regenerateMediaPost(
  draftId: string,
  part: string,
  instruction?: string | null,
  /** The skills ticked in Regenerate; absent or null for the default. */
  skillIds?: string[] | null,
  /** Generate from versions: the version numbers to write a new one from. */
  versions?: number[]
) {
  await requireUser()
  try {
    if (!z.string().uuid().safeParse(draftId).success) {
      throw new Error('Draft not found')
    }
    if (!isMediaPostPart(part)) {
      throw new Error('Choose the hook, the body or the entire post.')
    }
    const versionNumbers = versions === undefined ? undefined : versionNumbersOf(versions)
    if (versionNumbers === null) throw new Error('Pick versions of this post.')
    const wanted = typeof instruction === 'string' ? instruction.trim() : ''
    if (wanted.length > MAX_INSTRUCTION_CHARS) {
      throw new Error(
        `Keep the instruction under ${MAX_INSTRUCTION_CHARS} characters.`
      )
    }
    const accountId = await requireIdentityId()
    await regenerateSavedMediaPost(
      accountId,
      draftId,
      part,
      wanted || null,
      cleanSkillChoice(skillIds),
      versionNumbers
    )
    const { posts } = await loadPostsPage(accountId, { ids: [draftId] })
    revalidatePath('/posts')
    return { success: true as const, post: posts[0] ?? null }
  } catch (err: any) {
    if (
      !(err instanceof RegenerateMediaError) &&
      !(err instanceof PostLockedError) &&
      !(err instanceof SkillError)
    ) {
      console.error('Could not regenerate a post made from media:', err)
    }
    return {
      success: false as const,
      error:
        err instanceof SkillError && err.reason === 'timeout'
          ? 'The AI took too long to answer. Try again.'
          : err.message || 'The new text could not be written.'
    }
  }
}

export async function loadPostVersions(draftId: string) {
  await requireUser()
  try {
    const accountId = await requireIdentityId()
    const res = await loadPostVersionsForIdentity(accountId, draftId)
    return { success: true as const, ...res }
  } catch (err: any) {
    return {
      success: false as const,
      error: err.message || 'Could not load the versions.'
    }
  }
}

export async function loadPostVersionText(draftId: string, number: number) {
  await requireUser()
  try {
    const accountId = await requireIdentityId()
    const version = await loadPostVersionTextForIdentity(accountId, draftId, number)
    return { success: true as const, version }
  } catch (err: any) {
    return {
      success: false as const,
      error: err.message || 'Could not load that version.'
    }
  }
}

/** Puts one of the post's versions in use; returns the post as it now is. */
export async function switchPostVersion(draftId: string, number: number) {
  await requireUser()
  try {
    const accountId = await requireIdentityId()
    await switchPostVersionForIdentity(accountId, draftId, number)
    const { posts } = await loadPostsPage(accountId, { ids: [draftId] })
    revalidatePath('/posts')
    return { success: true as const, post: posts[0] ?? null }
  } catch (err: any) {
    return {
      success: false as const,
      error: err.message || 'That version could not be put in use.'
    }
  }
}

export async function approveDraft(draftId: string) {
  await requireUser()
  try {
    const identityId = await requireIdentityId()
    await approveDraftForIdentity(identityId, draftId)
    return { success: true }
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to approve draft' }
  }
}

export async function rejectDraft(draftId: string, reason?: string) {
  await requireUser()
  try {
    const identityId = await requireIdentityId()
    await rejectDraftForIdentity(identityId, draftId, reason)
    return { success: true }
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to reject draft' }
  }
}

export async function setDraftHidden(draftId: string, hidden: boolean) {
  await requireUser()
  try {
    const identityId = await requireIdentityId()
    const res = await setDraftHiddenForIdentity(identityId, draftId, hidden)
    return { success: true as const, ...res }
  } catch (err: any) {
    return {
      success: false as const,
      error:
        err.message ||
        (hidden ? 'Failed to hide the post' : 'Failed to show the post')
    }
  }
}

export async function deleteDraft(
  draftId: string,
  options: { alsoFromPlatform?: boolean } = {}
) {
  const user = await requireUser()
  try {
    const identityId = await requireIdentityId()
    const res = await deleteDraftForActor(
      { userId: user.id, accountId: identityId },
      draftId,
      options
    )
    return { success: true as const, ...res }
  } catch (err: any) {
    return {
      success: false as const,
      error: err.message || 'Failed to delete the post'
    }
  }
}

const DELETE_DRAFTS_MAX = 50
const DELETE_DRAFTS_CONCURRENCY = 4

export async function deleteDrafts(draftIds: string[]) {
  await requireUser()
  const parsed = z.array(z.string()).max(DELETE_DRAFTS_MAX).safeParse(draftIds)
  if (!parsed.success) {
    return { success: false as const, error: 'Too many posts at once.' }
  }
  const ids = [...new Set(parsed.data)]
  const deleted: string[] = []
  const failures: string[] = []
  for (let i = 0; i < ids.length; i += DELETE_DRAFTS_CONCURRENCY) {
    const results = await Promise.all(
      ids
        .slice(i, i + DELETE_DRAFTS_CONCURRENCY)
        .map(async id => ({ id, res: await deleteDraft(id) }))
    )
    for (const { id, res } of results) {
      if (res.success) deleted.push(id)
      else failures.push(res.error)
    }
  }
  return { success: true as const, deleted, failures }
}

export async function updatePostMediaAction(
  draftId: string,
  payload: {
    mode: 'ai_generated' | 'stock' | 'none'
    imageUrl?: string
    altText?: string
    promptOrQuery?: string
  }
) {
  await requireUser()
  try {
    const identityId = await requireIdentityId()
    const media = await updatePostMediaForIdentity(identityId, draftId, payload)
    return { success: true, media }
  } catch (err: any) {
    console.error('Error updating post media:', err)
    return { success: false, error: err?.message || 'Failed to update media' }
  }
}

export async function removePostMediaAction(draftId: string) {
  await requireUser()
  try {
    const identityId = await requireIdentityId()
    await removePostMediaForIdentity(identityId, draftId)
    return { success: true }
  } catch (err: any) {
    console.error('Error removing post media:', err)
    return { success: false, error: err?.message || 'Failed to remove media' }
  }
}

export async function regeneratePostMediaAction(
  draftId: string,
  options?: {
    mode?: 'ai_generated' | 'stock'
    customPrompt?: string
    rejectionReason?: string
  }
) {
  const user = await requireUser()
  try {
    const accountId = await requireIdentityId()
    const outcome = await regeneratePostMediaForActor(
      { userId: user.id, accountId },
      draftId,
      options,
      'posts'
    )
    if (outcome.status === 'created' && 'media' in outcome) {
      return { success: true as const, media: outcome.media }
    }
    return {
      success: false as const,
      error:
        outcome.status === 'failed'
          ? outcome.error
          : outcome.status === 'draft_not_found'
            ? 'Post draft not found'
            : 'Image generation was stopped.'
    }
  } catch (err: any) {
    console.error('Error regenerating post media:', err)
    return {
      success: false as const,
      error: err?.message || 'Failed to regenerate media'
    }
  }
}

const ImageSettingsSchema = BrandThemePayloadSchema.pick({
  backgroundPattern: true,
  footerText: true
})

export async function saveImageSettings(settings: {
  backgroundPattern: BackgroundPattern
  footerText: string | null
}) {
  await requireUser()
  try {
    const accountId = await requireIdentityId()
    const parsed = ImageSettingsSchema.safeParse(settings)
    if (!parsed.success) {
      return {
        success: false as const,
        error: parsed.error.issues[0]?.message || 'Invalid image settings.'
      }
    }

    const columns = { ...parsed.data, updatedAt: new Date() }
    await db
      .insert(brandThemesTable)
      .values({ accountId, ...columns })
      .onConflictDoUpdate({ target: brandThemesTable.accountId, set: columns })

    revalidatePath(BRAND_THEME_PATH)
    return { success: true as const }
  } catch (err: any) {
    return {
      success: false as const,
      error: err?.message || 'Could not save the image settings.'
    }
  }
}

export async function setPostMediaFormat(draftId: string, mediaFormat: string) {
  await requireUser()
  try {
    const identityId = await requireIdentityId()
    return await setPostMediaFormatForIdentity(identityId, draftId, mediaFormat)
  } catch (err: any) {
    return {
      success: false as const,
      error: err?.message || 'Could not change the post type'
    }
  }
}
