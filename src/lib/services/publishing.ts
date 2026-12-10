import 'server-only'

import { db } from '@/db'
import { postDraftsTable, publicationsTable } from '@/db/schema'
import { isUuid } from '@/lib/ids'
import { publishDeps } from '@/lib/publishing/config'
import {
  cancelPublication,
  claimPublication,
  confirmPendingPublications,
  deletePublishedPost,
  executePublication,
  getPublication,
  latestPublicationOf,
  PublishRequestError,
  requestPublication,
  toPublicationSummary,
  type PublicationSummary
} from '@/lib/publishing/engine'
import { isValidTimeZone } from '@/lib/schedule-time'
import { and, eq } from 'drizzle-orm'
import type { ActorContext } from './context'

export type PublishResult =
  | { success: true; publication: PublicationSummary }
  | {
      success: false
      error: string
      code?: string
      publication?: PublicationSummary
    }

export type PublishOptions = {
  confirmedNotPublished?: boolean
  timezone?: string
}

const NOT_SET_UP = 'Publishing is not set up on this server.'

const zoneOf = (options: PublishOptions) =>
  isValidTimeZone(options.timezone) ? options.timezone : null

function failure(err: unknown, fallback: string): PublishResult {
  if (err instanceof PublishRequestError) {
    return { success: false, error: err.message, code: err.code }
  }
  console.error(fallback, err)
  return { success: false, error: fallback }
}

/** Ensures a draft belongs to the active identity when `accountId` is supplied. */
async function assertDraftBelongsToAccount(
  draftId: string,
  accountId?: string
): Promise<boolean> {
  if (!accountId) return true
  const [row] = await db
    .select({ id: postDraftsTable.id })
    .from(postDraftsTable)
    .where(
      and(
        eq(postDraftsTable.id, draftId),
        eq(postDraftsTable.accountId, accountId)
      )
    )
    .limit(1)
  return Boolean(row)
}

export async function publishPostNowForActor(
  actor: Pick<ActorContext, 'userId'> & { accountId?: string },
  draftId: string,
  options: PublishOptions = {}
): Promise<PublishResult> {
  try {
    if (!isUuid(draftId)) return { success: false, error: 'Post not found.' }
    if (!(await assertDraftBelongsToAccount(draftId, actor.accountId))) {
      return { success: false, error: 'Post not found.' }
    }
    const deps = publishDeps()
    if (!deps) return { success: false, error: NOT_SET_UP }

    const now = new Date()
    const queued = await requestPublication(
      db,
      {
        userId: actor.userId,
        draftId,
        trigger: 'manual',
        scheduledAt: now,
        confirmedNotPublished: options.confirmedNotPublished,
        timezone: zoneOf(options),
        configuredPlatforms: Object.keys(deps.configs),
        postizConfigured: Boolean(deps.postiz),
        bundleConfigured: Boolean(deps.bundle)
      },
      now
    )
    const claimed = await claimPublication(db, queued.id, now)
    const outcome = claimed
      ? await executePublication(deps, claimed)
      : ((await getPublication(db, actor.userId, queued.id)) ?? queued)
    return { success: true, publication: toPublicationSummary(outcome) }
  } catch (err) {
    return failure(err, 'The post could not be published. Please try again.')
  }
}

export async function schedulePostForActor(
  actor: Pick<ActorContext, 'userId'> & { accountId?: string },
  draftId: string,
  at: string,
  options: PublishOptions = {}
): Promise<PublishResult> {
  try {
    if (!isUuid(draftId)) return { success: false, error: 'Post not found.' }
    if (!(await assertDraftBelongsToAccount(draftId, actor.accountId))) {
      return { success: false, error: 'Post not found.' }
    }
    const deps = publishDeps()
    if (!deps) return { success: false, error: NOT_SET_UP }
    const scheduledAt = new Date(at)
    if (typeof at !== 'string' || Number.isNaN(scheduledAt.getTime())) {
      return { success: false, error: 'Pick a valid date and time.' }
    }
    const row = await requestPublication(db, {
      userId: actor.userId,
      draftId,
      trigger: 'scheduled',
      scheduledAt,
      confirmedNotPublished: options.confirmedNotPublished,
      timezone: zoneOf(options),
      configuredPlatforms: Object.keys(deps.configs),
      postizConfigured: Boolean(deps.postiz),
      bundleConfigured: Boolean(deps.bundle)
    })
    return { success: true, publication: toPublicationSummary(row) }
  } catch (err) {
    return failure(err, 'The post could not be scheduled. Please try again.')
  }
}

export async function cancelPublicationForActor(
  actor: Pick<ActorContext, 'userId'> & { accountId?: string },
  publicationId: string
): Promise<PublishResult> {
  try {
    if (!isUuid(publicationId)) {
      return { success: false, error: 'Publication not found.' }
    }
    if (actor.accountId) {
      const [owned] = await db
        .select({ id: publicationsTable.id })
        .from(publicationsTable)
        .where(
          and(
            eq(publicationsTable.id, publicationId),
            eq(publicationsTable.userId, actor.userId),
            eq(publicationsTable.accountId, actor.accountId)
          )
        )
        .limit(1)
      if (!owned) {
        return { success: false, error: 'Publication not found.' }
      }
    }
    const row = await cancelPublication(db, actor.userId, publicationId)
    if (!row) {
      const current = await getPublication(db, actor.userId, publicationId)
      return {
        success: false,
        error:
          'It can no longer be cancelled: it is already publishing or done.',
        ...(current && { publication: toPublicationSummary(current) })
      }
    }
    return { success: true, publication: toPublicationSummary(row) }
  } catch (err) {
    return failure(
      err,
      'The publication could not be cancelled. Please try again.'
    )
  }
}

export async function deletePostFromPlatformForActor(
  actor: Pick<ActorContext, 'userId'> & { accountId?: string },
  publicationId: string
): Promise<PublishResult> {
  try {
    if (!isUuid(publicationId)) {
      return { success: false, error: 'Publication not found.' }
    }
    if (actor.accountId) {
      const [owned] = await db
        .select({ id: publicationsTable.id })
        .from(publicationsTable)
        .where(
          and(
            eq(publicationsTable.id, publicationId),
            eq(publicationsTable.userId, actor.userId),
            eq(publicationsTable.accountId, actor.accountId)
          )
        )
        .limit(1)
      if (!owned) {
        return { success: false, error: 'Publication not found.' }
      }
    }
    const deps = publishDeps()
    if (!deps) return { success: false, error: NOT_SET_UP }
    const row = await deletePublishedPost(deps, actor.userId, publicationId)
    return { success: true, publication: toPublicationSummary(row) }
  } catch (err) {
    return failure(
      err,
      'The post could not be deleted from its platform. Please try again.'
    )
  }
}

export async function getPostPublicationForActor(
  actor: Pick<ActorContext, 'userId'> & { accountId?: string },
  draftId: string
): Promise<PublicationSummary | null> {
  const deps = publishDeps()
  if (!isUuid(draftId) || !deps) return null
  if (!(await assertDraftBelongsToAccount(draftId, actor.accountId))) {
    return null
  }
  const latest = await latestPublicationOf(db, actor.userId, draftId)
  if (latest?.status !== 'publishing') return latest
  await confirmPendingPublications(deps, { draftIds: [draftId] }).catch(err =>
    console.error('Could not confirm the publication:', err)
  )
  return latestPublicationOf(db, actor.userId, draftId)
}
