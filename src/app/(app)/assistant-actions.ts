'use server'

import { db } from '@/db'
import { ideasTable, postDraftsTable } from '@/db/schema'
import { revisionActions } from '@/lib/assistant/actions'
import {
  CHAT_FILE_LIMITS,
  chatFileIdOf,
  chatFileProblem,
  chatFileTypeByExtension,
  chatFileTypeOf,
  chatFileUrl
} from '@/lib/assistant/chat-files'
import {
  canAttachToChat,
  deleteChat,
  listChats,
  loadChat
} from '@/lib/assistant/chats'
import { problemsOf } from '@/lib/assistant/content-tools'
import {
  ASSISTANT_RUN_WAIT_MS,
  revisionProgress,
  runWait
} from '@/lib/assistant/progress'
import {
  MAX_BATCH_POSTS,
  MAX_PICKED_IDEAS
} from '@/lib/assistant/tool-registry'
import { localDateTime } from '@/lib/assistant/when'
import { loadChannels } from '@/lib/channels'
import { CREATABLE_FORMATS, formatOf, FORMATS } from '@/lib/formats'
import { isUuid } from '@/lib/ids'
import {
  canStoreUploads,
  chatFileValueOf,
  chatFileViewUrl,
  createChatFileTarget,
  statStoredFile
} from '@/lib/media/image-store'
import { findOwnedAccount } from '@/lib/ownership'
import { getPlatform } from '@/lib/platforms'
import { postFullText } from '@/lib/post-text'
import { fileSourcesOf } from '@/lib/research/source-credibility'
import { activeProviderOf, configuredPlatformsFor } from '@/lib/publishing/config'
import {
  assertCanPublish,
  ConnectionError,
  getConnection
} from '@/lib/publishing/connection'
import { PROVIDER_NAMES } from '@/lib/publishing/provider-settings'
import { isValidTimeZone } from '@/lib/schedule-time'
import type { ActorContext } from '@/lib/services/context'
import {
  fetchIdeaStatusesForIdentity,
  listIdeasForIdentity
} from '@/lib/services/ideas'
import { getPostDetailForActor } from '@/lib/services/posts'
import { pollRunProgressForUser, stopRunForUser } from '@/lib/services/runs'
import { requireUser } from '@/lib/session'
import { and, desc, eq, inArray, isNull, ne } from 'drizzle-orm'
import { after } from 'next/server'

/**
 * What Robin's chat cards read (src/components/assistant): saved chats, an
 * idea run's progress, the ideas to pick from, the posts being written or
 * rewritten, and posts with their account before the user approves them;
 * and where a file attached to a message goes, and links to view it.
 * Each takes the identity the chat was opened for and checks it is the
 * user's.
 */

const NOT_FOUND = 'This identity was not found.'

async function ownIdentity(userId: string, identityId: string) {
  return findOwnedAccount(db, userId, identityId)
}

const CHAT_NOT_FOUND = 'This chat was not found.'

/**
 * Where a file the user attaches goes: a signed link the browser PUTs it to,
 * under this chat's own place in the bucket, and the url its message part
 * holds (src/lib/assistant/chat-files.ts). The chat may not be saved yet.
 */
export async function startAssistantFileUpload(
  identityId: string,
  chatId: string,
  file: { mediaType: string; size: number }
) {
  const user = await requireUser()
  const identity = await ownIdentity(user.id, identityId)
  if (!identity) return { success: false as const, error: NOT_FOUND }
  if (!(await canAttachToChat(user.id, identity.id, chatId)))
    return { success: false as const, error: CHAT_NOT_FOUND }
  if (!canStoreUploads())
    return {
      success: false as const,
      error: 'Attaching files is not set up on this server.'
    }
  const mediaType = typeof file?.mediaType === 'string' ? file.mediaType : ''
  const size = typeof file?.size === 'number' ? file.size : 0
  const problem = chatFileProblem({ type: mediaType, size })
  const type = chatFileTypeOf(mediaType)
  if (problem || !type)
    return { success: false as const, error: problem ?? 'That file cannot be attached.' }
  const target = await createChatFileTarget(identity.id, chatId, {
    ...type,
    size
  })
  return {
    success: true as const,
    url: chatFileUrl(target.fileId),
    mediaType: type.mediaType,
    uploadUrl: target.uploadUrl
  }
}

/** Links to view a chat's attached files (by the urls their parts hold), for the chat panel. */
export async function assistantFileLinks(
  identityId: string,
  chatId: string,
  urls: string[]
) {
  const user = await requireUser()
  const identity = await ownIdentity(user.id, identityId)
  if (!identity) return { success: false as const, error: NOT_FOUND }
  if (!isUuid(chatId) || !(await canAttachToChat(user.id, identity.id, chatId)))
    return { success: false as const, error: CHAT_NOT_FOUND }
  const wanted = (Array.isArray(urls) ? urls : []).slice(
    0,
    CHAT_FILE_LIMITS.perMessage * 10
  )
  const links: Record<string, string> = {}
  await Promise.all(
    wanted.map(async url => {
      const fileId = chatFileIdOf(url)
      const value = fileId && chatFileValueOf(identity.id, chatId, fileId)
      const type =
        fileId && chatFileTypeByExtension(fileId.slice(fileId.lastIndexOf('.') + 1))
      if (!value || !type) return
      // Only a file stored as the type it was attached as gets a link, and
      // the link serves it as that type. One that cannot be checked or
      // signed is left without a link.
      const stat = await statStoredFile(value).catch(() => null)
      if (stat?.contentType !== type.mediaType) return
      const link = await chatFileViewUrl(value, type.mediaType).catch(() => null)
      if (link) links[url] = link
    })
  )
  return { success: true as const, links }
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

const RUN_TOO_LONG = `The run has not finished after ${Math.round(ASSISTANT_RUN_WAIT_MS / 60_000)} minutes. Look at it on its page, or start a new one.`

/**
 * An idea run's status, for the pick card while it waits. A run whose server
 * stopped is settled here, as its own page does; one still marked in
 * progress after far longer than any run takes is given up on.
 */
export async function assistantRunProgress(identityId: string, runId: string) {
  const user = await requireUser()
  const identity = await ownIdentity(user.id, identityId)
  if (!identity) return { success: false as const, error: NOT_FOUND }
  const progress = await pollRunProgressForUser(user.id, runId, false, {
    accountId: identity.id
  })
  if (!progress)
    return { success: false as const, error: 'This run was not found.' }
  const { run } = progress
  const wait = runWait(run)
  return {
    success: true as const,
    status: run.status,
    running: wait.running,
    timedOut: wait.timedOut,
    error: wait.timedOut ? RUN_TOO_LONG : run.error
  }
}

/**
 * Stops the idea run a pick card is waiting on, when the user clicks Stop on
 * it. Only a run of this identity; the card then reads it as stopped and
 * tells Robin.
 */
export async function stopAssistantRun(identityId: string, runId: string) {
  const user = await requireUser()
  const identity = await ownIdentity(user.id, identityId)
  if (!identity) return { success: false as const, error: NOT_FOUND }
  if (!isUuid(runId))
    return { success: false as const, error: 'This run was not found.' }
  const res = await stopRunForUser(user.id, runId, { accountId: identity.id })
  return res.success
    ? { success: true as const }
    : { success: false as const, error: res.error }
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
  // Ideas made from a file Robin read: which file, and facts nothing checked.
  const evidence = new Map(
    ideas.length === 0
      ? []
      : (
          await db
            .select({
              id: ideasTable.id,
              supportingEvidence: ideasTable.supportingEvidence
            })
            .from(ideasTable)
            .where(
              and(
                eq(ideasTable.accountId, identity.id),
                inArray(
                  ideasTable.id,
                  ideas.map(i => i.id)
                )
              )
            )
        ).map(row => [row.id, row.supportingEvidence])
  )
  return {
    success: true as const,
    ideas: ideas.map(i => ({
      id: i.id,
      title: i.title,
      hook: i.hook,
      angle: i.angle,
      score: i.score,
      status: i.status,
      goals: i.goalTitles,
      ...fileSourcesOf(evidence.get(i.id))
    })),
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
 * Where the rewrites Robin started in this chat stand, for the rewrite card:
 * from the action log, where each rewrite records how it ended.
 */
export async function assistantRevisionProgress(
  identityId: string,
  chatId: string,
  postIds: string[]
) {
  const user = await requireUser()
  const identity = await ownIdentity(user.id, identityId)
  if (!identity) return { success: false as const, error: NOT_FOUND }
  if (!isUuid(chatId))
    return { success: false as const, error: 'This chat was not found.' }
  const ids = Array.isArray(postIds)
    ? postIds.filter(isUuid).slice(0, MAX_BATCH_POSTS)
    : []
  const actions = await revisionActions({
    userId: user.id,
    accountId: identity.id,
    threadId: chatId,
    postIds: ids
  })
  return { success: true as const, posts: revisionProgress(actions, ids) }
}

export interface PreviewItem {
  postId: string
  /** For publishing: "now", or YYYY-MM-DDTHH:mm in `timezone`. */
  when?: string
}

/**
 * Posts as the approval cards show them: their text and what the checks
 * found, and for publishing, the account each goes out on, through which
 * service, and the time it would.
 */
export async function assistantPostsPreview(
  identityId: string,
  items: PreviewItem[],
  timezone?: string
) {
  const user = await requireUser()
  const identity = await ownIdentity(user.id, identityId)
  if (!identity) return { success: false as const, error: NOT_FOUND }
  const list = (Array.isArray(items) ? items : [])
    .filter(item => isUuid(item?.postId))
    .slice(0, MAX_BATCH_POSTS)
  const zone = isValidTimeZone(timezone) ? timezone : 'UTC'
  const publishing = list.some(item => typeof item.when === 'string')
  // Through the identity's active provider (Buffer unless it chose another).
  const via = publishing ? await activeProviderOf(user.id, identity.id) : null
  const actor = { userId: user.id, accountId: identity.id }
  const posts = await Promise.all(
    list.map(item => previewPost(actor, item, zone, via))
  )
  return {
    success: true as const,
    posts,
    provider: via ? PROVIDER_NAMES[via] : null
  }
}

type Provider = Awaited<ReturnType<typeof activeProviderOf>>

async function previewPost(
  actor: ActorContext,
  item: PreviewItem,
  zone: string,
  via: Provider | null
) {
  const post = await getPostDetailForActor(actor, item.postId)
  if (!post)
    return {
      postId: item.postId,
      post: null,
      error: 'This post was not found.',
      publish: null
    }
  const findings = post.lintFindings
  const preview = {
    id: post.id,
    format: FORMATS[formatOf(post.formatId)].label,
    platform: getPlatform(post.platform).name,
    /** For the platform's logo on the card. */
    platformId: getPlatform(post.platform).id,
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
  if (typeof item.when !== 'string' || !via)
    return { postId: item.postId, post: preview, error: null, publish: null }

  const now = item.when.trim().toLowerCase() === 'now'
  const at = now ? null : localDateTime(item.when, zone)
  let account: { ready: boolean; name: string | null; problem: string | null }
  if (!configuredPlatformsFor(via).some(p => p === post.platform)) {
    account = {
      ready: false,
      name: null,
      problem: `Publishing to ${preview.platform} is not set up on this server.`
    }
  } else {
    const connection = await getConnection(
      db,
      actor.accountId,
      post.platform,
      via
    )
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
    postId: item.postId,
    post: preview,
    error: null,
    publish: {
      now,
      at: at?.toISOString() ?? null,
      badTime: !now && !at,
      account
    }
  }
}
