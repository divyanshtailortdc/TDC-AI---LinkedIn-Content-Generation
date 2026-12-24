'use server'

import { db } from '@/db'
import {
  ideasTable,
  knowledgeDocumentsTable,
  knowledgeSourcesTable,
  postDraftsTable,
  runsTable
} from '@/db/schema'
import { revisionActions, writingCalls } from '@/lib/assistant/actions'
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
import { ASSISTANT_NAME } from '@/lib/assistant/name'
import {
  ASSISTANT_RUN_WAIT_MS,
  draftStages,
  revisionProgress,
  runWait,
  type DraftStage
} from '@/lib/assistant/progress'
import {
  ideaProblems,
  rewriteProblems,
  writeProblems
} from '@/lib/assistant/readiness'
import {
  MAX_BATCH_POSTS,
  MAX_PICKED_IDEAS
} from '@/lib/assistant/tool-registry'
import { localDateTime } from '@/lib/assistant/when'
import { loadChannels } from '@/lib/channels'
import {
  cleanFormats,
  cleanGoalPlatforms,
  CREATABLE_FORMATS,
  formatOf,
  FORMATS,
  PLATFORM_IDS,
  PLATFORMS,
  tickedFormats,
  type FormatId
} from '@/lib/formats'
import { isUuid } from '@/lib/ids'
import {
  canStoreUploads,
  chatFileValueOf,
  chatFileViewUrl,
  createChatFileTarget,
  statStoredFile
} from '@/lib/media/image-store'
import {
  GOAL_OBJECTIVES,
  OBJECTIVE_LABELS,
  type GoalObjective
} from '@/lib/goal-objectives'
import { findOwnedAccount } from '@/lib/ownership'
import { getPlatform } from '@/lib/platforms'
import { postFullText } from '@/lib/post-text'
import { fileFactsOf, fileSourcesOf } from '@/lib/research/source-credibility'
import { activeProviderOf, configuredPlatformsFor } from '@/lib/publishing/config'
import {
  assertCanPublish,
  ConnectionError,
  getConnection
} from '@/lib/publishing/connection'
import { PROVIDER_NAMES } from '@/lib/publishing/provider-settings'
import { isValidTimeZone } from '@/lib/schedule-time'
import type { ActorContext } from '@/lib/services/context'
import { listIdentityGoals } from '@/lib/services/goals'
import {
  editIdeaForUser,
  fetchIdeaStatusesForIdentity,
  listIdeasForIdentity,
  rejectIdeaForUser,
  stopDraftingForIdentity
} from '@/lib/services/ideas'
import { getPostDetailForActor } from '@/lib/services/posts'
import { pollRunProgressForUser, stopRunForUser } from '@/lib/services/runs'
import { isNoIdeasRunError } from '@/lib/run-status'
import { requireUser } from '@/lib/session'
import {
  addGoalSkills,
  chosenSkills,
  cleanSkillChoice,
  ideaGoalIds
} from '@/lib/skill-library'
import { listGoalSkills, listSkills } from '@/lib/skill-library/server'
import { loadAiSkills } from '@/lib/ai-skills/server'
import { and, desc, eq, inArray, isNull, ne } from 'drizzle-orm'
import { after } from 'next/server'

/**
 * What Kavi's chat cards read (src/components/assistant): saved chats, an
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
  return { success: true as const, ...(await listChats(user.id, identity.id)) }
}

export async function loadAssistantChat(identityId: string, chatId: string) {
  const user = await requireUser()
  const identity = await ownIdentity(user.id, identityId)
  if (!identity) return { success: false as const, error: NOT_FOUND }
  const messages = await loadChat(user.id, identity.id, chatId)
  if (!messages) return { success: false as const, error: CHAT_NOT_FOUND }
  return { success: true as const, messages }
}

/** Deletes a saved chat. One already gone (deleted in another tab) is a success: it is what the user asked for. */
export async function deleteAssistantChat(identityId: string, chatId: string) {
  const user = await requireUser()
  const identity = await ownIdentity(user.id, identityId)
  if (!identity) return { success: false as const, error: NOT_FOUND }
  const result = await deleteChat(user.id, identity.id, chatId, work =>
    after(work)
  )
  return result === 'busy'
    ? {
        success: false as const,
        error: `${ASSISTANT_NAME} is still answering this chat. Delete it once the answer has ended.`
      }
    : { success: true as const }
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
    // Failed only because none of its ideas passed the checks: the card
    // says so calmly and offers what to try, rather than an error.
    noIdeas:
      !wait.timedOut && run.status === 'failed' && isNoIdeasRunError(run.error),
    error: wait.timedOut ? RUN_TOO_LONG : run.error
  }
}

/**
 * Stops the idea run a pick card is waiting on, when the user clicks Stop on
 * it. Only a run of this identity; the card then reads it as stopped and
 * tells Kavi.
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
 * ideas named, best first, each with the skills its posts use; and the
 * formats to write them in: those of the platforms ticked for the ideas,
 * with any turned on that the user asked for (`from.formats`).
 */
export async function assistantIdeaChoices(
  identityId: string,
  from: { runId?: string; ideaIds?: string[]; formats?: string[] }
) {
  const user = await requireUser()
  const identity = await ownIdentity(user.id, identityId)
  if (!identity) return { success: false as const, error: NOT_FOUND }
  const wanted = Array.isArray(from.ideaIds)
    ? from.ideaIds.filter(isUuid).slice(0, 12)
    : null
  const [listed, channels, skills, goalSkills] = await Promise.all([
    listIdeasForIdentity(identity.id, {
      runId: from.runId && isUuid(from.runId) ? from.runId : undefined,
      limit: 30
    }),
    loadChannels(identity.id),
    listUsableSkills(identity.id),
    listGoalSkills(identity.id)
  ])
  const ideas = listed.ideas
    .filter(i =>
      wanted
        ? wanted.includes(i.id)
        : i.status === 'proposed' || i.status === 'approved'
    )
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
  // Ideas made from a file Kavi read: which file, and facts nothing checked;
  // and what each idea was made for: its platforms, its goals, its skills.
  const details = new Map(
    ideas.length === 0
      ? []
      : (
          await db
            .select({
              id: ideasTable.id,
              supportingEvidence: ideasTable.supportingEvidence,
              skillIds: ideasTable.skillIds,
              goalId: ideasTable.goalId,
              goalIds: ideasTable.goalIds,
              formatFit: ideasTable.formatFit,
              runChannels: runsTable.channels
            })
            .from(ideasTable)
            .leftJoin(runsTable, eq(runsTable.id, ideasTable.runId))
            .where(
              and(
                eq(ideasTable.accountId, identity.id),
                inArray(
                  ideasTable.id,
                  ideas.map(i => i.id)
                )
              )
            )
        ).map(row => [row.id, row])
  )
  // The skills an idea's posts are written with, as its context loads them:
  // those ticked for its run (else the "always on" ones) and its goals' own.
  const skillIdsOf = (id: string) => {
    const idea = details.get(id)
    if (!idea) return []
    const goalIds = ideaGoalIds(idea)
    return addGoalSkills(
      skills,
      chosenSkills(skills, cleanSkillChoice(idea.skillIds)),
      goalSkills.filter(g => goalIds.includes(g.id))
    ).map(s => s.id)
  }
  const madeFor = (id: string): FormatId[] => {
    const idea = details.get(id)
    const fromFile = fileSourcesOf(idea?.supportingEvidence).files.length > 0
    const fit = fromFile ? cleanFormats(idea?.formatFit) : []
    return (
      tickedFormats(channels.enabledFormats, idea?.runChannels) ??
      (fit.length > 0 ? fit : channels.enabledFormats)
    )
  }
  const asked = cleanFormats(from.formats).filter(f =>
    channels.enabledFormats.includes(f)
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
      ...fileSourcesOf(details.get(i.id)?.supportingEvidence),
      facts: fileFactsOf(details.get(i.id)?.supportingEvidence),
      skillIds: skillIdsOf(i.id)
    })),
    formats: cleanFormats([...ideas.flatMap(i => madeFor(i.id)), ...asked])
      .filter(f => CREATABLE_FORMATS.includes(f))
      .map(f => ({
        id: f,
        label: FORMATS[f].label,
        platform: getPlatform(FORMATS[f].platform).name
      })),
    // Names for the ideas' skills, and for those Kavi suggests on top.
    skills: skills.filter(s => s.active).map(s => ({ id: s.id, name: s.name })),
    maxPicked: MAX_PICKED_IDEAS
  }
}

/**
 * Where the posts for these ideas stand, with what the checks found in each,
 * and, while some are still being written in `chatId`, the stage each is at.
 */
export async function assistantDraftProgress(
  identityId: string,
  ideaIds: string[],
  chatId?: string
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
  const writing: DraftStage[] =
    isUuid(chatId) && statuses.some(s => s.status === 'drafting')
      ? draftStages(
          await writingCalls({
            userId: user.id,
            accountId: identity.id,
            threadId: chatId
          }),
          new Set(posts.map(p => p.id))
        ).slice(0, 40)
      : []
  return {
    success: true as const,
    writing,
    ideas: statuses.map(s => ({
      id: s.id,
      status: s.status,
      stopped: 'stopped' in s,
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
 * Stops the writing a card follows, when the user clicks Stop on it, as on
 * the Ideas page: an idea still being written goes back to how it was and
 * its post is never saved; posts already written stay. Returns the ideas
 * that get no post.
 */
export async function stopAssistantWriting(
  identityId: string,
  ideaIds: string[]
) {
  const user = await requireUser()
  const identity = await ownIdentity(user.id, identityId)
  if (!identity) return { success: false as const, error: NOT_FOUND }
  const ids = Array.isArray(ideaIds)
    ? ideaIds.filter(isUuid).slice(0, MAX_PICKED_IDEAS)
    : []
  try {
    const { stoppedIds, ideas } = await stopDraftingForIdentity(identity.id, ids)
    return {
      success: true as const,
      stopped: ideas
        .filter(
          i =>
            stoppedIds.includes(i.id) ||
            // Handed back just before the click, with nothing to wait for.
            (i.status === 'approved' && !('error' in i))
        )
        .map(i => i.id)
    }
  } catch (err) {
    console.error('Could not stop the writing:', err)
    return {
      success: false as const,
      error: 'The writing could not be stopped. Please try again.'
    }
  }
}

/**
 * Where the rewrites Kavi started in this chat stand, for the rewrite card:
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

/** The skills Kavi's cards offer: none while Skills is turned off (Settings → Configurations). */
async function listUsableSkills(accountId: string) {
  return (await loadAiSkills(accountId)).custom_skills.enabled
    ? listSkills(accountId)
    : []
}

/**
 * What the find-ideas card offers (startIdeaRun, ideasFromFile): the
 * identity's active goals, every platform the app knows, and its skills, so
 * the user ticks what the run or the file reading uses. Kavi's suggestions
 * come from the card's own call; nothing here is ticked for the user, but the
 * skills a goal adds itself (`goalSkills`) are used with that goal.
 */
export async function assistantRunSetup(identityId: string) {
  const user = await requireUser()
  const identity = await ownIdentity(user.id, identityId)
  if (!identity) return { success: false as const, error: NOT_FOUND }
  const [goals, channels, skills, goalSkills] = await Promise.all([
    listIdentityGoals(identity.id),
    loadChannels(identity.id),
    listUsableSkills(identity.id),
    listGoalSkills(identity.id)
  ])
  return {
    success: true as const,
    goals: goals
      .filter(g => g.isActive)
      .map(g => ({
        id: g.id,
        title: g.title,
        // "lead_gen" as the Goals page says it.
        objective: isGoalObjective(g.objective)
          ? OBJECTIVE_LABELS[g.objective]
          : g.objective,
        /** Empty: every platform. */
        platforms: cleanGoalPlatforms(g.platforms)
      })),
    platforms: PLATFORM_IDS.map(id => ({
      id,
      label: PLATFORMS[id].label,
      /** Turned on in Preferences. */
      on: channels.platforms.includes(id),
      /** What a run writes for it; empty: ideas cannot be written for it. */
      formats: (tickedFormats(channels.enabledFormats, [id]) ?? []).map(
        f => FORMATS[f].label
      )
    })),
    // Rules for blogs alone never reach a post.
    skills: skills
      .filter(s => s.active && s.contentTypes.some(t => t !== 'blog'))
      .map(s => ({
        id: s.id,
        name: s.name,
        description: s.description,
        platforms: s.platforms,
        /** "Always on" elsewhere in the app; here it is ticked like the rest. */
        usual: s.mode === 'always'
      })),
    goalSkills
  }
}

/** What a card is about to start, for assistantGenerationCheck. */
export type GenerationCheck =
  | { work: 'run' | 'file' }
  | { work: 'write'; ideaIds: string[]; formats: string[] }
  | { work: 'rewrite'; postId: string }

/**
 * What stands in the way of the work a card starts (./readiness): read when
 * the card opens and again when the user clicks, so the card says what is
 * wrong instead of the work failing after. The tool checks it once more.
 */
export async function assistantGenerationCheck(
  identityId: string,
  check: GenerationCheck
) {
  const user = await requireUser()
  const identity = await ownIdentity(user.id, identityId)
  if (!identity) return { success: false as const, error: NOT_FOUND }
  const actor = { userId: user.id, accountId: identity.id }
  const ideaIds = check.work === 'write' ? check.ideaIds : null
  const problems =
    check.work === 'write'
      ? await writeProblems(
          actor,
          Array.isArray(ideaIds) ? ideaIds.slice(0, MAX_PICKED_IDEAS) : [],
          cleanFormats(check.formats)
        )
      : check.work === 'rewrite'
        ? await rewriteProblems(actor, String(check.postId))
        : await ideaProblems(actor, check.work === 'file' ? 'file' : 'run')
  return { success: true as const, problems }
}

const isGoalObjective = (value: unknown): value is GoalObjective =>
  typeof value === 'string' &&
  (GOAL_OBJECTIVES as readonly string[]).includes(value)

const IDEA_EDIT_MAX = 600

/**
 * The user edits an idea on the pick card: its angle and its hook, as on
 * the Ideas page. Only ideas not written yet.
 */
export async function assistantEditIdea(
  identityId: string,
  ideaId: string,
  edit: { angle?: string; hookConcept?: string }
) {
  const user = await requireUser()
  const identity = await ownIdentity(user.id, identityId)
  if (!identity) return { success: false as const, error: NOT_FOUND }
  if (!isUuid(ideaId))
    return { success: false as const, error: 'This idea was not found.' }
  const clean = (value: unknown) =>
    typeof value === 'string' && value.trim()
      ? value.trim().slice(0, IDEA_EDIT_MAX)
      : undefined
  const angle = clean(edit.angle)
  const hookConcept = clean(edit.hookConcept)
  if (!angle && !hookConcept)
    return { success: false as const, error: 'Write the angle or the hook first.' }
  try {
    await editIdeaForUser(
      user.id,
      ideaId,
      { ...(angle && { angle }), ...(hookConcept && { hookConcept }) },
      { accountId: identity.id }
    )
    return { success: true as const }
  } catch (err) {
    return {
      success: false as const,
      error: err instanceof Error ? err.message : 'The idea could not be saved.'
    }
  }
}

/**
 * The user rejects an idea on the pick card, with an optional reason the
 * app learns from, as on the Ideas page. Only ideas not written yet.
 */
export async function assistantRejectIdea(
  identityId: string,
  ideaId: string,
  reason?: string
) {
  const user = await requireUser()
  const identity = await ownIdentity(user.id, identityId)
  if (!identity) return { success: false as const, error: NOT_FOUND }
  if (!isUuid(ideaId))
    return { success: false as const, error: 'This idea was not found.' }
  try {
    await rejectIdeaForUser(
      user.id,
      ideaId,
      typeof reason === 'string' ? reason.trim().slice(0, IDEA_EDIT_MAX) : undefined,
      { accountId: identity.id }
    )
    return { success: true as const }
  } catch (err) {
    return {
      success: false as const,
      error: err instanceof Error ? err.message : 'The idea could not be rejected.'
    }
  }
}

/**
 * What a website card asks the user to approve, from the server's own data
 * (not from Kavi's words): the website, the page, or the changes.
 */
export async function assistantWebsitePreview(
  identityId: string,
  request:
    | { tool: 'addKnowledgeSource'; url: string; isOwn: boolean }
    | { tool: 'updateKnowledgeSource'; sourceId: string }
    | { tool: 'excludeKnowledgePage'; documentId: string }
) {
  const user = await requireUser()
  const identity = await ownIdentity(user.id, identityId)
  if (!identity) return { success: false as const, error: NOT_FOUND }
  if (request.tool === 'addKnowledgeSource') {
    const url = typeof request.url === 'string' ? request.url.trim() : ''
    const [existing] = url
      ? await db
          .select({ label: knowledgeSourcesTable.label })
          .from(knowledgeSourcesTable)
          .where(
            and(
              eq(knowledgeSourcesTable.accountId, identity.id),
              eq(knowledgeSourcesTable.url, url)
            )
          )
          .limit(1)
      : []
    return {
      success: true as const,
      url,
      ...(existing && { already: existing.label })
    }
  }
  if (request.tool === 'updateKnowledgeSource') {
    if (!isUuid(request.sourceId))
      return { success: false as const, error: 'This website was not found.' }
    const [source] = await db
      .select({
        label: knowledgeSourcesTable.label,
        url: knowledgeSourcesTable.url
      })
      .from(knowledgeSourcesTable)
      .where(
        and(
          eq(knowledgeSourcesTable.accountId, identity.id),
          eq(knowledgeSourcesTable.id, request.sourceId)
        )
      )
      .limit(1)
    if (!source)
      return {
        success: false as const,
        error: "This website is not in this identity's knowledge base."
      }
    return { success: true as const, label: source.label, url: source.url }
  }
  if (!isUuid(request.documentId))
    return { success: false as const, error: 'This page was not found.' }
  const [page] = await db
    .select({
      title: knowledgeDocumentsTable.title,
      url: knowledgeDocumentsTable.sourceUrl
    })
    .from(knowledgeDocumentsTable)
    .where(
      and(
        eq(knowledgeDocumentsTable.accountId, identity.id),
        eq(knowledgeDocumentsTable.id, request.documentId)
      )
    )
    .limit(1)
  if (!page)
    return {
      success: false as const,
      error: "This page is not in this identity's knowledge base."
    }
  return { success: true as const, title: page.title, url: page.url }
}
