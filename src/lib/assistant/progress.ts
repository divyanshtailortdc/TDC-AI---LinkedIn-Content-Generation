import type { AgentActionStatus } from '@/db/schema'
import { ACTIVE_RUN_STATUSES } from '@/lib/run-status'

/**
 * How Kavi's cards decide that background work is over (the pick card's
 * idea run, the rewrite card's rewrites), including work that never will be:
 * a server stopped mid-run leaves it "in progress" until something gives up
 * on it. Pure, so the server actions behind the cards stay thin.
 */

/** An idea run takes a few minutes; past this the pick card stops waiting. */
export const ASSISTANT_RUN_WAIT_MS = 20 * 60_000

/** A rewrite takes a minute or so; one running this long has stopped. */
export const REVISION_STALE_MS = 10 * 60_000

export interface RunWait {
  /** Still being worked on, and worth waiting for. */
  running: boolean
  /** Still marked in progress, but for longer than any run takes. */
  timedOut: boolean
}

/** Whether the pick card should keep waiting for a run. */
export function runWait(
  run: { status: string; createdAt: Date },
  now: number = Date.now()
): RunWait {
  const active = (ACTIVE_RUN_STATUSES as readonly string[]).includes(run.status)
  const timedOut = active && now - run.createdAt.getTime() > ASSISTANT_RUN_WAIT_MS
  return { running: active && !timedOut, timedOut }
}

/**
 * How long the writing card waits on an idea that is approved with no error.
 * Past this its error is not coming: it was kept by another server or lost
 * in a restart (drafting errors live in one process's memory), or the user
 * stopped the writing on the page, answered by another server.
 */
export const DRAFT_HANDBACK_WAIT_MS = 2 * 60_000

export interface DraftIdeaProgress {
  status: string
  error?: string | null
  /** The user stopped its writing, here or on the Ideas page. */
  stopped?: boolean
  /** How long the card has seen it approved with no error. */
  approvedForMs?: number
}

/**
 * An approved idea without an error may have just been handed back between
 * a failed attempt and its error being reported. Keep polling in that state
 * for a while; otherwise the card can tell Kavi drafting failed while a
 * retry is still about to start. Past DRAFT_HANDBACK_WAIT_MS it counts as
 * not written, so the card never waits forever.
 */
export function draftIdeaSettled(idea: DraftIdeaProgress): boolean {
  if (idea.stopped) return true
  if (idea.status === 'drafting') return false
  if (idea.status === 'approved')
    return (
      Boolean(idea.error) ||
      (idea.approvedForMs ?? 0) > DRAFT_HANDBACK_WAIT_MS
    )
  return true
}

/** Whether every selected idea has a completed post or a reported failure. */
export const draftProgressSettled = (
  ideas: readonly DraftIdeaProgress[]
): boolean => ideas.every(draftIdeaSettled)

/** A revisePost call as agent_actions has it. */
export interface RevisionAction {
  input: unknown
  status: AgentActionStatus
  result: unknown
  error: string | null
  createdAt: Date
}

export type RevisionState =
  | { postId: string; state: 'running' }
  | { postId: string; state: 'done'; opening: string; problems: string[] }
  | { postId: string; state: 'failed'; error: string }

const postIdOf = (input: unknown): string | null => {
  const id = (input as { postId?: unknown } | null)?.postId
  return typeof id === 'string' ? id : null
}

const stringsOf = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((v): v is string => typeof v === 'string')
    : []

/**
 * Where each post's latest rewrite in this chat stands. `actions` may hold
 * several per post; the newest counts. A post with none was never sent for
 * a rewrite, and one running past REVISION_STALE_MS has stopped.
 */
export function revisionProgress(
  actions: readonly RevisionAction[],
  postIds: readonly string[],
  now: number = Date.now()
): RevisionState[] {
  const newest = new Map<string, RevisionAction>()
  for (const action of actions) {
    const postId = postIdOf(action.input)
    if (!postId) continue
    const seen = newest.get(postId)
    if (!seen || seen.createdAt < action.createdAt) newest.set(postId, action)
  }
  return postIds.map((postId): RevisionState => {
    const action = newest.get(postId)
    if (!action)
      return {
        postId,
        state: 'failed',
        error: 'No rewrite was started for this post.'
      }
    if (action.status === 'running') {
      return now - action.createdAt.getTime() > REVISION_STALE_MS
        ? {
            postId,
            state: 'failed',
            error: 'The rewrite did not finish. Try again.'
          }
        : { postId, state: 'running' }
    }
    if (action.status === 'done') {
      const result = (action.result ?? {}) as {
        opening?: unknown
        problems?: unknown
      }
      return {
        postId,
        state: 'done',
        opening: typeof result.opening === 'string' ? result.opening : '',
        problems: stringsOf(result.problems)
      }
    }
    // Cut to what waitForRevisions' outputSchema takes.
    const error = action.error ?? 'The rewrite did not work.'
    return {
      postId,
      state: 'failed',
      error: error.length > 500 ? `${error.slice(0, 499)}…` : error
    }
  })
}

/** Where a post still being written is: its text, the checks, its picture. */
export type DraftStage = 'writing' | 'checking' | 'picture'

/** A model call made while writing a post, as ai_usage records it. */
export interface DraftCall {
  draftId: string
  stage: string
  createdAt: Date
}

/**
 * A call is recorded when it ends, so no gap between a post's calls is longer
 * than a picture and its retry. A post whose last call is older than this
 * failed or was stopped.
 */
export const DRAFT_CALL_STALE_MS = 4 * 60_000

const pictureStage = (stage: string) =>
  stage.startsWith('image') || stage.startsWith('media') || stage.startsWith('video')

/**
 * Where a post stands after the calls it has made, oldest first. The text is
 * written first ('drafting'); then it is checked and, when that finds
 * problems, revised ('linting'); a carousel's slide text is written next
 * (another 'drafting'), then the picture is made and reviewed. Calls that say
 * nothing about the stage (embeddings for the checks) are passed over.
 */
export function draftStageOf(stages: readonly string[]): DraftStage {
  let stage: DraftStage = 'writing'
  let checked = false
  for (const s of stages) {
    if (pictureStage(s)) return 'picture'
    if (s === 'linting') {
      checked = true
      stage = 'checking'
    } else if (s === 'drafting') {
      // The slide text, after the checks: the picture is next.
      stage = checked ? 'picture' : 'checking'
    }
  }
  return stage
}

/**
 * The posts still being written, each at its stage: the calls grouped by the
 * post they are for, leaving out posts already saved and ones that went quiet
 * (DRAFT_CALL_STALE_MS).
 */
export function draftStages(
  calls: readonly DraftCall[],
  savedIds: ReadonlySet<string>,
  now: number = Date.now()
): DraftStage[] {
  const byDraft = new Map<string, DraftCall[]>()
  for (const call of calls) {
    if (savedIds.has(call.draftId)) continue
    const list = byDraft.get(call.draftId) ?? []
    list.push(call)
    byDraft.set(call.draftId, list)
  }
  const stages: DraftStage[] = []
  for (const list of byDraft.values()) {
    list.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    if (now - list[list.length - 1]!.createdAt.getTime() > DRAFT_CALL_STALE_MS)
      continue
    stages.push(draftStageOf(list.map(c => c.stage)))
  }
  return stages
}
