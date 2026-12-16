import 'server-only'

import { cleanSkillChoice } from '@/lib/skill-library'
import { db } from '@/db'
import {
  feedbackTable,
  postCitationsTable,
  postDraftsTable,
  postMediaTable,
  postSlidesTable,
  postVariantsTable,
  postVideosTable
} from '@/db/schema'
import {
  draftAdditionalFormat,
  regenerateDraft,
  restoreRevision
} from '@/lib/ai/pipeline/drafting-run'
import { recheckPostText } from '@/lib/ai/pipeline/post-recheck'
import { withAiSpend } from '@/lib/ai/spend'
import type { AiSpendSource } from '@/lib/ai/spend-sources'
import { loadChannels } from '@/lib/channels'
import {
  FORMATS,
  formatOf,
  isCreatableFormat,
  isFormatId,
  isMediaFormat,
  MEDIA_FORMAT_LABELS,
  overLimitMessage,
  supportsMediaFormat
} from '@/lib/formats'
import { isUuid } from '@/lib/ids'
import { inKnownFormat } from '@/lib/known-formats'
import { isMediaPostPart } from '@/lib/media-upload/drafts'
import { REVIEWER_URL_SOURCE } from '@/lib/media/media-source'
import { replaceActiveMedia } from '@/lib/media/replace-media'
import { getPlatform, type PlatformId } from '@/lib/platforms'
import { listRevisions, lockPost, saveRevision } from '@/lib/post-revisions'
import { isPublishingConfigured, publishDeps } from '@/lib/publishing/config'
import {
  deletePublishedPost,
  latestPublicationOf
} from '@/lib/publishing/engine'
import { assertPostChangeable } from '@/lib/publishing/post-lock'
import {
  cancelPendingPublications,
  hasLivePublication
} from '@/lib/publishing/publication-queries'
import { and, desc, eq, isNull, sql } from 'drizzle-orm'
import { z } from 'zod'
import { createCarouselForPost, refreshPostChecks } from '~/lib/carousel/service'
import { validateImageUrl } from '~/lib/media/image-input'
import { deleteDraftImages, deleteStoredImages } from '~/lib/media/image-store'
import { createPostMedia } from '~/lib/media/post-media'
import type { ActorContext } from './context'

export async function listPostsSummaryForIdentity(
  accountId: string,
  filters?: {
    status?: string
    platform?: string
    plannedFor?: string
    ideaId?: string
    includeHidden?: boolean
    limit?: number
  }
) {
  const limit = Math.min(Math.max(filters?.limit ?? 15, 1), 30)
  const conditions = [eq(postDraftsTable.accountId, accountId), inKnownFormat()]
  if (!filters?.includeHidden) {
    conditions.push(isNull(postDraftsTable.hiddenAt))
  }
  if (filters?.status && filters.status !== 'all') {
    conditions.push(eq(postDraftsTable.status, filters.status))
  }
  if (filters?.platform) {
    conditions.push(eq(postDraftsTable.platform, filters.platform as PlatformId))
  }
  if (filters?.plannedFor) {
    conditions.push(eq(postDraftsTable.plannedFor, filters.plannedFor))
  }
  if (filters?.ideaId && isUuid(filters.ideaId)) {
    conditions.push(eq(postDraftsTable.ideaId, filters.ideaId))
  }

  const rows = await db
    .select({
      id: postDraftsTable.id,
      ideaId: postDraftsTable.ideaId,
      platform: postDraftsTable.platform,
      formatId: postDraftsTable.formatId,
      mediaFormat: postDraftsTable.mediaFormat,
      hook: postDraftsTable.hook,
      charCount: postDraftsTable.charCount,
      status: postDraftsTable.status,
      plannedFor: postDraftsTable.plannedFor,
      postedAt: postDraftsTable.postedAt,
      lintFindings: postDraftsTable.lintFindings,
      createdAt: postDraftsTable.createdAt
    })
    .from(postDraftsTable)
    .where(and(...conditions))
    .orderBy(desc(postDraftsTable.createdAt), desc(postDraftsTable.id))
    .limit(limit)

  return rows.map(r => {
    const findings = r.lintFindings ?? []
    const lintErrorCount = findings.filter(
      f => f.severity === 'error' && !f.passed
    ).length
    const lintWarningCount = findings.filter(
      f => f.severity === 'warning' && !f.passed
    ).length
    return {
      id: r.id,
      ideaId: r.ideaId,
      platform: r.platform,
      formatId: r.formatId,
      mediaFormat: r.mediaFormat ?? 'text',
      hookPreview: r.hook.slice(0, 140),
      charCount: r.charCount,
      status: r.status,
      plannedFor: r.plannedFor,
      postedAt: r.postedAt?.toISOString() ?? null,
      lintErrorCount,
      lintWarningCount,
      createdAt: r.createdAt.toISOString()
    }
  })
}

export async function getPostDetailForActor(
  actor: ActorContext,
  draftId: string
) {
  if (!isUuid(draftId)) return null
  const draft = await db.query.postDraftsTable.findFirst({
    where: and(
      eq(postDraftsTable.id, draftId),
      eq(postDraftsTable.accountId, actor.accountId)
    )
  })
  if (!draft) return null

  const [variants, citations, activeMedia, slides, latestVideo, latestPub] =
    await Promise.all([
      db
        .select({
          id: postVariantsTable.id,
          variantType: postVariantsTable.variantType,
          content: postVariantsTable.content
        })
        .from(postVariantsTable)
        .where(eq(postVariantsTable.draftId, draftId)),
      db
        .select({
          claim: postCitationsTable.claim,
          sourceUrl: postCitationsTable.sourceUrl,
          sourceTitle: postCitationsTable.sourceTitle
        })
        .from(postCitationsTable)
        .where(eq(postCitationsTable.draftId, draftId)),
      db
        .select({
          id: postMediaTable.id,
          mode: postMediaTable.mode,
          status: postMediaTable.status,
          imageUrl: postMediaTable.imageUrl,
          altText: postMediaTable.altText
        })
        .from(postMediaTable)
        .where(
          and(
            eq(postMediaTable.draftId, draftId),
            eq(postMediaTable.status, 'active')
          )
        )
        .limit(1),
      db
        .select({
          position: postSlidesTable.position,
          role: postSlidesTable.role,
          headline: postSlidesTable.headline,
          body: postSlidesTable.body,
          renderStatus: postSlidesTable.renderStatus
        })
        .from(postSlidesTable)
        .where(eq(postSlidesTable.draftId, draftId))
        .orderBy(postSlidesTable.position),
      db
        .select({
          id: postVideosTable.id,
          status: postVideosTable.status,
          durationSeconds: postVideosTable.durationSeconds,
          error: postVideosTable.error
        })
        .from(postVideosTable)
        .where(eq(postVideosTable.draftId, draftId))
        .orderBy(desc(postVideosTable.version))
        .limit(1),
      isPublishingConfigured()
        ? latestPublicationOf(db, actor.userId, draftId)
        : Promise.resolve(null)
    ])

  return {
    id: draft.id,
    ideaId: draft.ideaId,
    platform: draft.platform,
    formatId: draft.formatId,
    mediaFormat: draft.mediaFormat ?? null,
    status: draft.status,
    hook: draft.hook,
    body: draft.body,
    cta: draft.cta,
    firstComment: draft.firstComment,
    hashtags: draft.hashtags ?? [],
    payload: draft.payload ?? null,
    charCount: draft.charCount,
    plannedFor: draft.plannedFor,
    approvedAt: draft.approvedAt?.toISOString() ?? null,
    postedAt: draft.postedAt?.toISOString() ?? null,
    lintFindings: (draft.lintFindings ?? []).map(f => ({
      rule: f.rule,
      severity: f.severity,
      passed: f.passed,
      message: f.message
    })),
    alternateHooks: variants
      .filter(v => v.variantType === 'hook')
      .map(v => v.content),
    citations,
    media: activeMedia[0]
      ? {
          id: activeMedia[0].id,
          mode: activeMedia[0].mode,
          hasImage: Boolean(activeMedia[0].imageUrl),
          altText: activeMedia[0].altText
        }
      : null,
    slidesCount: slides.length,
    slides,
    video: latestVideo[0] ?? null,
    latestPublication: latestPub
  }
}

export async function updateDraftForIdentity(
  accountId: string,
  draftId: string,
  payload: {
    hook?: string
    body?: string
    firstComment?: string
    caption?: string
    title?: string
  }
) {
  if (!isUuid(draftId)) throw new Error('Draft not found')
  const existing = await db.query.postDraftsTable.findFirst({
    where: and(
      eq(postDraftsTable.id, draftId),
      eq(postDraftsTable.accountId, accountId)
    )
  })
  if (!existing) throw new Error('Draft not found')

  const newHook = payload.hook ?? existing.hook
  const newBody = payload.body ?? existing.body
  const newFirstComment =
    payload.firstComment !== undefined
      ? payload.firstComment
      : existing.firstComment

  const newPayload =
    typeof payload.caption === 'string' || typeof payload.title === 'string'
      ? {
          ...(existing.payload ?? {}),
          ...(typeof payload.caption === 'string'
            ? { caption: payload.caption.slice(0, 5000) }
            : {}),
          ...(typeof payload.title === 'string'
            ? { title: payload.title.slice(0, 200) }
            : {})
        }
      : (existing.payload ?? null)

  const { charCount, lintFindings } = await recheckPostText(existing, {
    hook: newHook,
    body: newBody,
    cta: existing.cta,
    firstComment: newFirstComment,
    hashtags: existing.hashtags,
    payload: newPayload
  })

  const versionSaved = await db.transaction(async tx => {
    const current = await lockPost(tx, draftId)
    if (!current || current.accountId !== accountId) {
      throw new Error('Draft not found')
    }
    await assertPostChangeable(current, tx)
    const saved = await saveRevision(tx, current, 'user_edit', {
      next: {
        hook: newHook,
        body: newBody,
        firstComment: newFirstComment,
        payload: newPayload
      }
    })
    await tx
      .update(postDraftsTable)
      .set({
        hook: newHook,
        body: newBody,
        firstComment: newFirstComment,
        payload: newPayload,
        charCount,
        lintFindings,
        editedBody: newBody,
        updatedAt: new Date()
      })
      .where(eq(postDraftsTable.id, draftId))
    return saved
  })

  return { charCount, lintFindings, versionSaved }
}

const MAX_INSTRUCTION_CHARS = 1000

export async function regeneratePostForActor(
  actor: ActorContext,
  draftId: string,
  instruction?: string | null,
  spendSource: AiSpendSource = 'posts',
  /** The skills picked in Regenerate (SkillChoice); absent for the idea's own. */
  skillIds?: unknown,
  /** The hook, the body or the whole post (the default). */
  part: unknown = 'post'
) {
  if (!isUuid(draftId)) throw new Error('Draft not found')
  if (!isMediaPostPart(part)) {
    throw new Error('Choose the hook, the body or the entire post.')
  }
  const wanted = typeof instruction === 'string' ? instruction.trim() : ''
  if (wanted.length > MAX_INSTRUCTION_CHARS) {
    throw new Error(
      `Keep the instruction under ${MAX_INSTRUCTION_CHARS} characters.`
    )
  }
  await withAiSpend(
    { source: spendSource, userId: actor.userId, accountId: actor.accountId, draftId },
    () =>
      regenerateDraft(
        actor.accountId,
        draftId,
        wanted || null,
        skillIds === undefined ? undefined : cleanSkillChoice(skillIds),
        part
      )
  )
}

export async function addPostVersionForActor(
  actor: ActorContext,
  draftId: string,
  formatId: string,
  withImage?: boolean,
  spendSource: AiSpendSource = 'posts'
) {
  if (!z.string().uuid().safeParse(draftId).success || !isFormatId(formatId)) {
    throw new Error('Choose a platform to write a version for.')
  }
  const source = await db.query.postDraftsTable.findFirst({
    where: and(
      eq(postDraftsTable.id, draftId),
      eq(postDraftsTable.accountId, actor.accountId)
    ),
    columns: { ideaId: true }
  })
  if (!source) throw new Error('Draft not found')
  if (!source.ideaId) {
    throw new Error(
      'This post has no idea behind it to write another version from.'
    )
  }
  if (!isCreatableFormat(formatId)) {
    throw new Error(`${FORMATS[formatId].label}s cannot be created here.`)
  }
  if (
    !(await loadChannels(actor.accountId)).enabledFormats.includes(formatId)
  ) {
    throw new Error(
      `Turn on ${FORMATS[formatId].label}s under Identity → Preferences first.`
    )
  }

  const { ideaId } = source
  return withAiSpend(
    { source: spendSource, userId: actor.userId, accountId: actor.accountId },
    () =>
      draftAdditionalFormat(
        actor.accountId,
        ideaId,
        formatId,
        typeof withImage === 'boolean' ? withImage : undefined
      )
  )
}

export async function regeneratePostMediaForActor(
  actor: ActorContext,
  draftId: string,
  options?: {
    kind?: 'image' | 'carousel'
    mode?: 'ai_generated' | 'stock'
    customPrompt?: string
    rejectionReason?: string
  },
  spendSource: AiSpendSource = 'posts'
) {
  if (!isUuid(draftId)) throw new Error('Post draft not found')
  if (options?.kind === 'carousel') {
    const carousel = await withAiSpend(
      { source: spendSource, userId: actor.userId, accountId: actor.accountId, draftId },
      () => createCarouselForPost(actor.accountId, draftId)
    )
    return {
      status: 'created' as const,
      kind: 'carousel' as const,
      slidesCount: carousel.slides.length
    }
  }
  const outcome = await withAiSpend(
    { source: spendSource, userId: actor.userId, accountId: actor.accountId, draftId },
    () =>
      createPostMedia({
        draftId,
        accountId: actor.accountId,
        mode: options?.mode,
        customPrompt: options?.customPrompt,
        rejectionReason: options?.rejectionReason
      })
  )
  return outcome
}

export async function loadPostVersionsForIdentity(
  accountId: string,
  draftId: string
) {
  if (!z.string().uuid().safeParse(draftId).success) {
    throw new Error('Draft not found')
  }
  const owned = await db.query.postDraftsTable.findFirst({
    where: and(
      eq(postDraftsTable.id, draftId),
      eq(postDraftsTable.accountId, accountId)
    ),
    columns: { id: true }
  })
  if (!owned) throw new Error('Draft not found')
  const rows = await listRevisions(db, draftId)
  return rows.map(r => ({
    id: r.id,
    number: r.number,
    replacedBy: r.replacedBy,
    instruction: r.instruction,
    hook: r.hook,
    body: r.body,
    charCount: r.charCount,
    createdAt: r.createdAt
  }))
}

export async function restorePostVersionForIdentity(
  accountId: string,
  draftId: string,
  revisionId: string
) {
  if (
    !z.string().uuid().safeParse(draftId).success ||
    !z.string().uuid().safeParse(revisionId).success
  ) {
    throw new Error('That version no longer exists.')
  }
  await restoreRevision(accountId, draftId, revisionId)
}

export async function approveDraftForIdentity(
  accountId: string,
  draftId: string
) {
  if (!isUuid(draftId)) throw new Error('Draft not found')
  const draft = await db.query.postDraftsTable.findFirst({
    where: and(
      eq(postDraftsTable.id, draftId),
      eq(postDraftsTable.accountId, accountId)
    ),
    columns: {
      hook: true,
      body: true,
      cta: true,
      hashtags: true,
      payload: true,
      firstComment: true,
      formatId: true
    }
  })
  if (!draft) throw new Error('Draft not found')
  const format = formatOf(draft.formatId)
  if (FORMATS[format].platform === 'x') {
    const problem = overLimitMessage(format, draft)
    if (problem) throw new Error(problem)
  }

  const [approved] = await db
    .update(postDraftsTable)
    .set({
      status: 'approved',
      approvedAt: new Date(),
      updatedAt: new Date()
    })
    .where(
      and(
        eq(postDraftsTable.id, draftId),
        eq(postDraftsTable.accountId, accountId)
      )
    )
    .returning({ id: postDraftsTable.id })

  if (!approved) throw new Error('Draft not found')
  return { id: approved.id, formatId: format }
}

export async function rejectDraftForIdentity(
  accountId: string,
  draftId: string,
  reason?: string
) {
  if (!isUuid(draftId)) throw new Error('Draft not found')
  const draft = await db.query.postDraftsTable.findFirst({
    where: and(
      eq(postDraftsTable.id, draftId),
      eq(postDraftsTable.accountId, accountId)
    )
  })
  if (!draft) throw new Error('Draft not found')

  const publishingOn = isPublishingConfigured()
  await db.transaction(async tx => {
    if (publishingOn) {
      await cancelPendingPublications(
        tx,
        { draftId },
        {
          message: 'Cancelled because the post was rejected.',
          code: 'not_approved'
        }
      )
      if (await hasLivePublication(tx, draftId)) {
        throw new Error(
          `This post is published on ${getPlatform(draft.platform).name} and cannot be rejected.`
        )
      }
    }

    await tx
      .update(postDraftsTable)
      .set({
        status: 'rejected',
        updatedAt: new Date()
      })
      .where(eq(postDraftsTable.id, draftId))

    if (reason) {
      await tx.insert(feedbackTable).values({
        accountId: draft.accountId,
        draftId: draft.id,
        verdict: 'rejected',
        reasonText: reason,
        reasonTags: ['draft_rejected', `format:${formatOf(draft.formatId)}`],
        originalBody: draft.body
      })
    }
  })
}

export async function setDraftHiddenForIdentity(
  accountId: string,
  draftId: string,
  hidden: boolean
) {
  if (!isUuid(draftId)) throw new Error('Draft not found')
  const [row] = await db
    .update(postDraftsTable)
    .set({ hiddenAt: hidden ? new Date() : null, updatedAt: new Date() })
    .where(
      and(
        eq(postDraftsTable.id, draftId),
        eq(postDraftsTable.accountId, accountId)
      )
    )
    .returning({ hiddenAt: postDraftsTable.hiddenAt })
  if (!row) throw new Error('Draft not found')
  return { hiddenAt: row.hiddenAt?.toISOString() ?? null }
}

export async function deleteDraftForActor(
  actor: ActorContext,
  draftId: string,
  options: { alsoFromPlatform?: boolean } = {}
) {
  if (!isUuid(draftId)) throw new Error('Draft not found')
  const owned = and(
    eq(postDraftsTable.id, draftId),
    eq(postDraftsTable.accountId, actor.accountId)
  )
  const [draft] = await db
    .select({ id: postDraftsTable.id, platform: postDraftsTable.platform })
    .from(postDraftsTable)
    .where(owned)
    .limit(1)
  if (!draft) throw new Error('Draft not found')
  const platformName = getPlatform(draft.platform).name

  let deletedFromPlatform = false
  if (options.alsoFromPlatform) {
    const deps = publishDeps()
    if (!deps) {
      throw new Error(
        `Publishing to ${platformName} is not set up on this server.`
      )
    }
    const latest = await latestPublicationOf(db, actor.userId, draftId)
    if (latest?.status === 'published' && !latest.deletedAt && latest.canDelete) {
      await deletePublishedPost(deps, actor.userId, latest.id)
      deletedFromPlatform = true
    }
  }

  const publishingOn = isPublishingConfigured()
  await db.transaction(async tx => {
    if (publishingOn) {
      await cancelPendingPublications(
        tx,
        { draftId },
        {
          message: 'Cancelled because the post was deleted.',
          code: 'not_approved'
        },
        { includeUnsentInFlight: true }
      )
      if (await hasLivePublication(tx, draftId, ['publishing'])) {
        throw new Error(
          `This post is being published to ${platformName} right now. Try again in a moment.`
        )
      }
    }
    await tx.delete(postDraftsTable).where(owned)
  })

  await deleteDraftImages(draftId)
  return { deletedFromPlatform }
}

export async function deletePostImages(draftId: string) {
  const removed = await db
    .delete(postMediaTable)
    .where(eq(postMediaTable.draftId, draftId))
    .returning({
      imageUrl: postMediaTable.imageUrl,
      baseImageUrl: postMediaTable.baseImageUrl
    })
  await deleteStoredImages(removed.flatMap(r => [r.imageUrl, r.baseImageUrl]))
}

export async function updatePostMediaForIdentity(
  accountId: string,
  draftId: string,
  payload: {
    mode: 'ai_generated' | 'stock' | 'none'
    imageUrl?: string
    altText?: string
    promptOrQuery?: string
  }
) {
  if (payload.mode !== 'none' && payload.imageUrl) {
    const urlError = validateImageUrl(payload.imageUrl)
    if (urlError) throw new Error(urlError)
  }

  const existingDraft = await db.query.postDraftsTable.findFirst({
    where: and(
      eq(postDraftsTable.id, draftId),
      eq(postDraftsTable.accountId, accountId)
    )
  })
  if (!existingDraft) throw new Error('Post draft not found')
  await assertPostChangeable(existingDraft)

  if (payload.mode === 'none' || !payload.imageUrl) {
    await deletePostImages(draftId)
    return null
  }

  const imageUrl = payload.imageUrl
  const media = await replaceActiveMedia(db, {
    draftId,
    mode: payload.mode,
    imageUrl,
    altText: payload.altText,
    promptOrQuery: payload.promptOrQuery,
    source: REVIEWER_URL_SOURCE
  })
  return {
    id: media.id,
    version: media.version,
    status: media.status,
    mode: payload.mode,
    imageUrl,
    altText: payload.altText,
    promptOrQuery: payload.promptOrQuery,
    source: REVIEWER_URL_SOURCE,
    fallbackApplied: false,
    regenerationAttempt: media.regenerationAttempt
  }
}

export async function removePostMediaForIdentity(
  accountId: string,
  draftId: string
) {
  const draft = await db.query.postDraftsTable.findFirst({
    where: and(
      eq(postDraftsTable.id, draftId),
      eq(postDraftsTable.accountId, accountId)
    )
  })
  if (!draft) throw new Error('Post draft not found')
  await assertPostChangeable(draft)
  await deletePostImages(draftId)
}

export async function setPostMediaFormatForIdentity(
  accountId: string,
  draftId: string,
  mediaFormat: string
) {
  if (!isMediaFormat(mediaFormat) || mediaFormat === 'video') {
    throw new Error('Unknown post type.')
  }
  const draft = await db.query.postDraftsTable.findFirst({
    where: and(
      eq(postDraftsTable.id, draftId),
      eq(postDraftsTable.accountId, accountId)
    )
  })
  if (!draft) throw new Error('Post not found')
  const formatId = formatOf(draft.formatId)
  if (!supportsMediaFormat(formatId, mediaFormat)) {
    throw new Error(
      `A ${FORMATS[formatId].label} cannot go out as ${MEDIA_FORMAT_LABELS[mediaFormat].toLowerCase()}.`
    )
  }
  if (draft.postedAt) {
    throw new Error(
      'This post is marked as posted, so what goes out with it can no longer change.'
    )
  }
  if (isPublishingConfigured() && (await hasLivePublication(db, draftId))) {
    throw new Error(
      'This post is published on its platform, so what goes out with it can no longer change.'
    )
  }
  if (mediaFormat === 'carousel') {
    const [slide] = await db
      .select({ id: postSlidesTable.id })
      .from(postSlidesTable)
      .where(eq(postSlidesTable.draftId, draftId))
      .limit(1)
    if (!slide) {
      return {
        success: false as const,
        needsSlides: true as const,
        error: 'Make the slides first.'
      }
    }
  }
  await db
    .update(postDraftsTable)
    .set({ mediaFormat, updatedAt: new Date() })
    .where(eq(postDraftsTable.id, draftId))
  const lintFindings = await refreshPostChecks(draftId)
  return { success: true as const, mediaFormat, lintFindings }
}

/** Count drafts grouped by status for an identity overview. */
export async function countPostsByStatusForIdentity(accountId: string) {
  const rows = await db
    .select({
      status: postDraftsTable.status,
      n: sql<number>`count(*)::int`
    })
    .from(postDraftsTable)
    .where(
      and(
        eq(postDraftsTable.accountId, accountId),
        isNull(postDraftsTable.hiddenAt),
        inKnownFormat()
      )
    )
    .groupBy(postDraftsTable.status)
  return Object.fromEntries(rows.map(r => [r.status, r.n]))
}
