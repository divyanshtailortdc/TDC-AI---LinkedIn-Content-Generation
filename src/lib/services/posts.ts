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
  stopPublishingBeforeRewrite,
  switchPostVersion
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
import { tagsOutOfText } from '@/lib/hashtags'
import { isUuid } from '@/lib/ids'
import { tidyPostText } from '@/lib/post-tidy'
import { harvestSignals } from '@/lib/learning/harvest'
import { inKnownFormat } from '@/lib/known-formats'
import { isMediaPostPart } from '@/lib/media-upload/drafts'
import { REVIEWER_URL_SOURCE } from '@/lib/media/media-source'
import { replaceActiveMedia } from '@/lib/media/replace-media'
import { getPlatform, type PlatformId } from '@/lib/platforms'
import {
  createVersion,
  ensureVersionSaved,
  findVersion,
  listVersions,
  loadVersionText,
  lockPost,
  sameText,
  versionNumbersOf
} from '@/lib/post-revisions'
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

const isVersionNumber = (n: unknown): n is number =>
  typeof n === 'number' && Number.isInteger(n) && n >= 1

/**
 * Saves the reviewer's edits as a new version of the post, put in use; the
 * version they were made to stays as it was. Unchanged text adds none.
 *
 * `baseVersion`: the edits were made to that version, not the one in use.
 * The new version is made from it (what the editor does not hold, such as
 * the hashtags, comes from it too), and the post goes back to review as when
 * switching versions. Saved without a change, that version is put in use.
 */
export async function updateDraftForIdentity(
  accountId: string,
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
  if (!isUuid(draftId)) throw new Error('Draft not found')
  if (baseVersion !== undefined && !isVersionNumber(baseVersion)) {
    throw new Error('That version no longer exists.')
  }
  const existing = await db.query.postDraftsTable.findFirst({
    where: and(
      eq(postDraftsTable.id, draftId),
      eq(postDraftsTable.accountId, accountId)
    )
  })
  if (!existing) throw new Error('Draft not found')
  const base =
    baseVersion !== undefined && baseVersion !== existing.versionNumber
      ? ((await findVersion(db, draftId, baseVersion)) ?? null)
      : null
  if (baseVersion !== undefined && baseVersion !== existing.versionNumber && !base) {
    throw new Error('That version no longer exists.')
  }
  // What the edits were made to: the version in use, or the earlier one.
  const from = base ?? existing

  // Edited text is put in its fields as a written post's is (tidyPostText):
  // the editor has no field for the hashtags or the call to action, so a
  // post typed or pasted whole has them at the end of its body. Hashtags
  // typed there join the post's own, which the editor does not show (all of
  // them, so none is lost: the count check warns past the platform's
  // range), and text said twice is said once.
  const typed = payload.body !== undefined ? tagsOutOfText(payload.body) : null
  const tidied =
    payload.body !== undefined
      ? tidyPostText(
          { body: payload.body, cta: from.cta, hashtags: from.hashtags ?? [] },
          formatOf(existing.formatId),
          Number.POSITIVE_INFINITY
        )
      : null
  const tidiedNotes =
    tidied && typed
      ? {
          hashtagsFromText: typed.tags.length > 0,
          repeatsRemoved: tidied.body !== typed.text
        }
      : { hashtagsFromText: false, repeatsRemoved: false }

  const newHook = payload.hook ?? from.hook
  const newBody = tidied ? tidied.body : from.body
  const newCta = tidied ? tidied.cta : from.cta
  const newHashtags = tidied ? tidied.hashtags : (from.hashtags ?? [])
  const newFirstComment =
    payload.firstComment !== undefined
      ? payload.firstComment
      : from.firstComment

  const newPayload =
    typeof payload.caption === 'string' || typeof payload.title === 'string'
      ? {
          ...(from.payload ?? {}),
          ...(typeof payload.caption === 'string'
            ? { caption: payload.caption.slice(0, 5000) }
            : {}),
          ...(typeof payload.title === 'string'
            ? { title: payload.title.slice(0, 200) }
            : {})
        }
      : (from.payload ?? null)

  const nextText = {
    hook: newHook,
    body: newBody,
    cta: newCta,
    firstComment: newFirstComment,
    hashtags: newHashtags,
    payload: newPayload
  }
  const { charCount, lintFindings } = await recheckPostText(existing, nextText)

  // Edited from another version: the edits to the version in use are read
  // for the learning first, as the save resets what they are measured against.
  if (base) {
    await harvestSignals(accountId).catch(err =>
      console.warn('Could not read the edits before saving another version:', err)
    )
  }

  const saved = await db.transaction(async tx => {
    const current = await lockPost(tx, draftId)
    if (!current || current.accountId !== accountId) {
      throw new Error('Draft not found')
    }
    await assertPostChangeable(current, tx)
    const fromOther = base !== null && base.number !== current.versionNumber
    let versionNumber = current.versionNumber
    if (sameText(current, nextText)) {
      // Nothing changed in the text in use: no version is added.
    } else if (base && fromOther && sameText(base, nextText)) {
      // The earlier version saved as it was: it is put in use.
      await ensureVersionSaved(tx, current)
      versionNumber = base.number
    } else {
      versionNumber = await createVersion(
        tx,
        current,
        { ...nextText, charCount, skillsUsed: from.skillsUsed ?? null },
        { source: 'user_edit', basedOn: base?.number }
      )
    }
    // Another version's text replaced the one approved: as when switching,
    // it goes back to review and scheduled publishing is called off.
    const backToReview = fromOther && versionNumber !== current.versionNumber
    if (backToReview) {
      await stopPublishingBeforeRewrite(tx, draftId, 'switched to another version')
    }
    await tx
      .update(postDraftsTable)
      .set({
        ...nextText,
        charCount,
        lintFindings,
        editedBody: newBody,
        versionNumber,
        ...(backToReview
          ? {
              // The edit is measured against the version it was made to:
              // left at the one in use, the learning read the switch as an
              // edit too.
              originalHook: base.hook,
              originalBody: base.body,
              skillsUsed: from.skillsUsed ?? null,
              // A post still being made (Create from media) stays one.
              status: current.status === 'draft' ? 'draft' : 'awaiting_review',
              approvedAt: current.status === 'draft' ? current.approvedAt : null
            }
          : {}),
        updatedAt: new Date()
      })
      .where(eq(postDraftsTable.id, draftId))
    return { versionNumber, backToReview }
  })

  // The text as stored, which tidying may have changed from what was typed.
  const stored = { body: newBody, cta: newCta, hashtags: newHashtags }
  return { charCount, lintFindings, ...saved, stored, tidied: tidiedNotes }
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
  part: unknown = 'post',
  /** Generate from versions: the version numbers to write it from. */
  versions?: unknown
) {
  if (!isUuid(draftId)) throw new Error('Draft not found')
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
  await withAiSpend(
    { source: spendSource, userId: actor.userId, accountId: actor.accountId, draftId },
    () =>
      regenerateDraft(
        actor.accountId,
        draftId,
        wanted || null,
        skillIds === undefined ? undefined : cleanSkillChoice(skillIds),
        part,
        versionNumbers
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

/** The post's own row, when the identity owns it. */
async function ownedPost(accountId: string, draftId: string) {
  if (!isUuid(draftId)) throw new Error('Draft not found')
  const post = await db.query.postDraftsTable.findFirst({
    where: and(
      eq(postDraftsTable.id, draftId),
      eq(postDraftsTable.accountId, accountId)
    )
  })
  if (!post) throw new Error('Draft not found')
  return post
}

/** Every version of a post, newest first, and the one in use. */
export async function loadPostVersionsForIdentity(
  accountId: string,
  draftId: string
) {
  const post = await ownedPost(accountId, draftId)
  return {
    inUse: post.versionNumber,
    versions: await listVersions(db, post)
  }
}

/** One version's full text, to show it in the preview. */
export async function loadPostVersionTextForIdentity(
  accountId: string,
  draftId: string,
  number: number
) {
  if (!isVersionNumber(number)) throw new Error('That version no longer exists.')
  const post = await ownedPost(accountId, draftId)
  const text = await loadVersionText(db, post, number)
  if (!text) throw new Error('That version no longer exists.')
  return text
}

/** Puts one of the post's versions in use (see switchPostVersion). */
export async function switchPostVersionForIdentity(
  accountId: string,
  draftId: string,
  number: number
) {
  if (!isUuid(draftId) || !isVersionNumber(number)) {
    throw new Error('That version no longer exists.')
  }
  await switchPostVersion(accountId, draftId, number)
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
