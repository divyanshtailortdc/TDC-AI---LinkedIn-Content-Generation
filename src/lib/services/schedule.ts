import 'server-only'

import { db } from '@/db'
import { goalsTable, postDraftsTable, schedulesTable } from '@/db/schema'
import { requireOwnedAccount } from '@/lib/account-guard'
import { isIsoDay } from '@/lib/calendar'
import { goalServes, PLATFORMS } from '@/lib/formats'
import { isUuid } from '@/lib/ids'
import { getPlatform } from '@/lib/platforms'
import { isPublishingConfigured } from '@/lib/publishing/config'
import {
  cancelPendingPublications,
  hasLivePublication
} from '@/lib/publishing/publication-queries'
import {
  checkSchedulePayload,
  type SchedulePayload
} from '@/lib/schedule-payload'
import { AccountIdSchema, parseSetupPayload } from '@/lib/setup-payloads'
import { and, eq, inArray, ne, sql } from 'drizzle-orm'
import type { ActorContext } from './context'

export async function saveScheduleForActor(
  actor: ActorContext,
  payload: SchedulePayload
) {
  const accountId = parseSetupPayload(AccountIdSchema, actor.accountId)
  await requireOwnedAccount(actor.userId, accountId)

  const { daysOfWeek, dayGoals, dayPlatforms } = checkSchedulePayload(payload)

  const allIds = Array.from(new Set(Object.values(dayGoals ?? {}).flat()))
  if (allIds.length > 0) {
    const owned = await db
      .select({
        id: goalsTable.id,
        title: goalsTable.title,
        platforms: goalsTable.platforms
      })
      .from(goalsTable)
      .where(
        and(
          eq(goalsTable.accountId, accountId),
          eq(goalsTable.isActive, true),
          inArray(goalsTable.id, allIds)
        )
      )
    if (owned.length !== allIds.length) {
      throw new Error('One of the goals is no longer available.')
    }
    for (const [day, platform] of Object.entries(dayPlatforms ?? {})) {
      const misfit = owned.find(
        g => dayGoals?.[day]?.includes(g.id) && !goalServes(g, platform)
      )
      if (misfit) {
        throw new Error(
          `"${misfit.title}" is not a goal for ${PLATFORMS[platform].label}. Untick it, or plan that day for every platform.`
        )
      }
    }
  }

  const columns = {
    daysOfWeek,
    timeOfDay: payload.timeOfDay,
    enabled: payload.enabled,
    dayGoals,
    dayPlatforms,
    ...(payload.timezone ? { timezone: payload.timezone } : {}),
    lastError: null
  }

  await db
    .insert(schedulesTable)
    .values({ accountId, ...columns })
    .onConflictDoUpdate({
      target: schedulesTable.accountId,
      set: { ...columns, updatedAt: new Date() }
    })
}

export async function planPostForIdentity(
  accountId: string,
  draftId: string,
  day: string | null
) {
  if (!isUuid(draftId)) throw new Error('Post not found')
  if (day !== null && !isIsoDay(day)) throw new Error('Pick a valid date.')

  const [planned] = await db
    .update(postDraftsTable)
    .set({ plannedFor: day, updatedAt: new Date() })
    .where(
      and(
        eq(postDraftsTable.id, draftId),
        eq(postDraftsTable.accountId, accountId),
        ne(postDraftsTable.status, 'rejected')
      )
    )
    .returning({
      id: postDraftsTable.id,
      plannedFor: postDraftsTable.plannedFor
    })
  if (!planned) throw new Error('Post not found')
  return planned
}

export async function setPostPostedForIdentity(
  accountId: string,
  draftId: string,
  posted: boolean,
  day: string
) {
  if (!isUuid(draftId)) throw new Error('Post not found')
  if (!isIsoDay(day)) throw new Error('Pick a valid date.')
  const publishingOn = isPublishingConfigured()

  await db.transaction(async tx => {
    const [updated] = await tx
      .update(postDraftsTable)
      .set(
        posted
          ? {
              postedAt: new Date(),
              plannedFor: sql`coalesce(${postDraftsTable.plannedFor}, ${day}::date)`,
              updatedAt: new Date()
            }
          : { postedAt: null, updatedAt: new Date() }
      )
      .where(
        and(
          eq(postDraftsTable.id, draftId),
          eq(postDraftsTable.accountId, accountId),
          eq(postDraftsTable.status, 'approved')
        )
      )
      .returning({ id: postDraftsTable.id, platform: postDraftsTable.platform })
    if (!updated) {
      throw new Error('Only an approved post can be marked as posted.')
    }
    if (!publishingOn) return

    if (posted) {
      await cancelPendingPublications(
        tx,
        { draftId },
        {
          message: 'Cancelled because the post was marked as posted.',
          code: 'already_posted'
        },
        { includeUnsentInFlight: true }
      )
      if (await hasLivePublication(tx, draftId, ['publishing'])) {
        throw new Error(
          `This post is being published to ${getPlatform(updated.platform).name} right now and will show as posted once it is out. If you also posted it by hand, delete one of the two copies.`
        )
      }
    } else if (await hasLivePublication(tx, draftId)) {
      throw new Error(
        `This post was published on ${getPlatform(updated.platform).name}; it stays posted.`
      )
    }
  })
}
