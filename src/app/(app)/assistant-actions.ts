'use server'

import { db } from '@/db'
import { postDraftsTable } from '@/db/schema'
import { deleteChat, listChats, loadChat } from '@/lib/assistant/chats'
import { problemsOf } from '@/lib/assistant/content-tools'
import { MAX_PICKED_IDEAS } from '@/lib/assistant/tool-names'
import { localDateTime } from '@/lib/assistant/when'
import { loadChannels } from '@/lib/channels'
import { CREATABLE_FORMATS, formatOf, FORMATS } from '@/lib/formats'
import { isUuid } from '@/lib/ids'
import { findOwnedAccount } from '@/lib/ownership'
import { getPlatform } from '@/lib/platforms'
import { postFullText } from '@/lib/post-text'
import { activeProviderOf, configuredPlatformsFor } from '@/lib/publishing/config'
import {
  assertCanPublish,
  ConnectionError,
  getConnection
} from '@/lib/publishing/connection'
import { ACTIVE_RUN_STATUSES } from '@/lib/run-status'
import { isValidTimeZone } from '@/lib/schedule-time'
import {
  fetchIdeaStatusesForIdentity,
  listIdeasForIdentity
} from '@/lib/services/ideas'
import { getPostDetailForActor } from '@/lib/services/posts'
import { pollRunsForIdentity } from '@/lib/services/runs'
import { requireUser } from '@/lib/session'
import { and, desc, eq, inArray, isNull, ne } from 'drizzle-orm'
import { after } from 'next/server'

/**
 * What Robin's chat cards read (src/components/assistant): saved chats, an
 * idea run's progress, the ideas to pick from, the posts being written, and
 * a post with its account before the user approves it. Each takes the
 * identity the chat was opened for and checks it is the user's.
 */

const NOT_FOUND = 'This identity was not found.'

async function ownIdentity(userId: string, identityId: string) {
  return findOwnedAccount(db, userId, identityId)
}

export async function listAssistantChats(identityId: string) {
  const user = await requireUser()
  const identity = await ownIdentity(user.id, identityId)
  if (!identity) return { success: false as const, error: NOT_FOUND }
  return {
    success: true as const,
    chats: await listChats(user.id, identity.id)
  }
}

export async function loadAssistantChat(identityId: string, chatId: string) {
  const user = await requireUser()
  const identity = await ownIdentity(user.id, identityId)
  if (!identity) return { success: false as const, error: NOT_FOUND }
  const messages = await loadChat(user.id, identity.id, chatId)
  if (!messages)
    return { success: false as const, error: 'This chat was not found.' }
  return { success: true as const, messages }
}

export async function deleteAssistantChat(identityId: string, chatId: string) {
  const user = await requireUser()
  const identity = await ownIdentity(user.id, identityId)
  if (!identity) return { success: false as const, error: NOT_FOUND }
  const deleted = await deleteChat(user.id, identity.id, chatId)
  return deleted
    ? { success: true as const }
    : { success: false as const, error: 'This chat was not found.' }
}

/** An idea run's status, for the pick card while it waits. */
export async function assistantRunProgress(identityId: string, runId: string) {
  const user = await requireUser()
  const identity = await ownIdentity(user.id, identityId)
  if (!identity) return { success: false as const, error: NOT_FOUND }
  const { runs } = await pollRunsForIdentity(identity.id, [runId])
  const run = runs[0]
  if (!run) return { success: false as const, error: 'This run was not found.' }
  return {
    success: true as const,
    status: run.status,
    running: ACTIVE_RUN_STATUSES.includes(run.status),
    error: run.error
  }
}

/**
 * The ideas a pick card offers: a run's ideas still to be written, or the
 * ideas named, best first; and the formats the identity writes.
 */
export async function assistantIdeaChoices(
  identityId: string,
  from: { runId?: string; ideaIds?: string[] }
) {
  const user = await requireUser()
  const identity = await ownIdentity(user.id, identityId)
  if (!identity) return { success: false as const, error: NOT_FOUND }
  const wanted = Array.isArray(from.ideaIds)
    ? from.ideaIds.filter(isUuid).slice(0, 12)
    : null
  const [listed, channels] = await Promise.all([
    listIdeasForIdentity(identity.id, {
      runId: from.runId && isUuid(from.runId) ? from.runId : undefined,
      limit: 30
    }),
    loadChannels(identity.id)
  ])
  const ideas = listed.ideas
    .filter(i =>
      wanted
        ? wanted.includes(i.id)
        : i.status === 'proposed' || i.status === 'approved'
    )
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
    .map(i => ({
      id: i.id,
      title: i.title,
      hook: i.hook,
      angle: i.angle,
      score: i.score,
      status: i.status,
      goals: i.goalTitles
    }))
  return {
    success: true as const,
    ideas,
    formats: channels.enabledFormats
      .filter(f => CREATABLE_FORMATS.includes(f))
      .map(f => ({ id: f, label: FORMATS[f].label })),
    maxPicked: MAX_PICKED_IDEAS
  }
}

/** Where the posts for these ideas stand, with what the checks found in each. */
export async function assistantDraftProgress(
  identityId: string,
  ideaIds: string[]
) {
  const user = await requireUser()
  const identity = await ownIdentity(user.id, identityId)
  if (!identity) return { success: false as const, error: NOT_FOUND }
  const ids = Array.isArray(ideaIds)
    ? ideaIds.filter(isUuid).slice(0, MAX_PICKED_IDEAS)
    : []
  const statuses = await fetchIdeaStatusesForIdentity(identity.id, ids, work =>
    after(work)
  )
  const posts =
    ids.length === 0
      ? []
      : await db
          .select({
            id: postDraftsTable.id,
            ideaId: postDraftsTable.ideaId,
            formatId: postDraftsTable.formatId,
            hook: postDraftsTable.hook,
            lintFindings: postDraftsTable.lintFindings
          })
          .from(postDraftsTable)
          .where(
            and(
              eq(postDraftsTable.accountId, identity.id),
              inArray(postDraftsTable.ideaId, ids),
              isNull(postDraftsTable.hiddenAt),
              ne(postDraftsTable.status, 'rejected')
            )
          )
          .orderBy(desc(postDraftsTable.createdAt))
  return {
    success: true as const,
    ideas: statuses.map(s => ({
      id: s.id,
      status: s.status,
      error: 'error' in s ? (s.error as string) : null
    })),
    posts: posts.map(p => ({
      postId: p.id,
      ideaId: p.ideaId!,
      format: FORMATS[formatOf(p.formatId)].label,
      opening: p.hook.slice(0, 300),
      problems: problemsOf(p.lintFindings ?? [])
    }))
  }
}

/**
 * A post as the approval cards show it: its text and what the checks found,
 * and for publishing, the account it goes out on and the time it would.
 */
export async function assistantPostPreview(
  identityId: string,
  postId: string,
  publish?: { when: string; timezone: string }
) {
  const user = await requireUser()
  const identity = await ownIdentity(user.id, identityId)
  if (!identity) return { success: false as const, error: NOT_FOUND }
  const post = await getPostDetailForActor(
    { userId: user.id, accountId: identity.id },
    postId
  )
  if (!post)
    return { success: false as const, error: 'This post was not found.' }
  const findings = post.lintFindings
  const preview = {
    id: post.id,
    format: FORMATS[formatOf(post.formatId)].label,
    platform: getPlatform(post.platform).name,
    status: post.status,
    text: postFullText(post),
    hashtags: post.hashtags,
    firstComment: post.firstComment,
    problems: problemsOf(findings),
    warnings: findings
      .filter(f => f.severity === 'warning' && !f.passed)
      .map(f => f.message),
    media: post.media?.hasImage
      ? 'image'
      : post.slidesCount > 0
        ? 'carousel'
        : null
  }
  if (!publish) return { success: true as const, post: preview }

  const now = publish.when.trim().toLowerCase() === 'now'
  const zone = isValidTimeZone(publish.timezone) ? publish.timezone : 'UTC'
  const at = now ? null : localDateTime(publish.when, zone)
  let account: { ready: boolean; name: string | null; problem: string | null }
  // Through the identity's active provider (Buffer unless it chose another).
  const via = await activeProviderOf(user.id, identity.id)
  if (!configuredPlatformsFor(via).some(p => p === post.platform)) {
    account = {
      ready: false,
      name: null,
      problem: `Publishing to ${preview.platform} is not set up on this server.`
    }
  } else {
    const connection = await getConnection(db, identity.id, post.platform, via)
    try {
      assertCanPublish(connection, post.platform)
      account = { ready: true, name: connection.name, problem: null }
    } catch (err) {
      if (!(err instanceof ConnectionError)) throw err
      account = {
        ready: false,
        name: connection?.name ?? null,
        problem: err.message
      }
    }
  }
  return {
    success: true as const,
    post: preview,
    publish: {
      now,
      at: at?.toISOString() ?? null,
      badTime: !now && !at,
      account
    }
  }
}
