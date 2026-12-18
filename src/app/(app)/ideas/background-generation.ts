import { markDataChanged } from '@/components/refresh-on-back'
import { showToast } from '@/components/toast-notification'
import { ACTIVE_RUN_STATUSES } from '@/lib/run-status'
import { pollRunProgress } from '../runs/actions'
import { fetchIdeaStatuses } from './actions'
import type { IdeaStatus } from './use-drafting-poll'

/**
 * Idea generation (a run) and post generation (ideas being drafted) that the
 * reviewer started, followed outside the pages that show them, so going
 * elsewhere in the app neither hides nor stalls them. The work runs on the
 * server either way; following it here
 *  - resumes a drafting batch whose Vercel function ended: there, only
 *    something polling the ideas picks it up again (resumeAbandonedDrafting);
 *  - lets the Ideas page, opened again, show the batch still running, with
 *    Stop, and open the posts once it is done, as if the reviewer had stayed;
 *  - says with a toast how a run or a batch went when it ends while no page
 *    that follows it is open.
 *
 * While the Ideas page or a run's page is open, that page polls and this
 * waits. Reloading or closing the tab forgets all of it; the server work
 * carries on, and those pages pick it up again from the server's statuses.
 */

const POLL_INTERVAL_MS = 5000

export type DraftingBatch = {
  /** Whose ideas these are; another identity's Ideas page leaves them alone. */
  identityId: string
  ids: string[]
  /** How many posts each idea had when it was queued, to count the new ones. */
  postsBefore: Record<string, number>
}

let drafting: DraftingBatch | null = null
const runs = new Set<string>()
let pagesOpen = 0
let timer: ReturnType<typeof setInterval> | undefined
let ticking = false

/** Follows a run just started, until it has made its ideas or failed. */
export function followRun(runId: string) {
  runs.add(runId)
  startPolling()
}

/** Stops following a run: it has ended, and a page has said so. */
export function forgetRun(runId: string) {
  runs.delete(runId)
  stopWhenIdle()
}

/**
 * Follows ideas just queued for drafting, with any batch of the same
 * identity still followed: one batch, as the Ideas page shows it.
 */
export function followDrafting(
  identityId: string,
  ids: string[],
  postsBefore: Record<string, number>
) {
  if (ids.length === 0) return
  const same = drafting?.identityId === identityId ? drafting : null
  drafting = {
    identityId,
    ids: [...new Set([...(same?.ids ?? []), ...ids])],
    postsBefore: { ...same?.postsBefore, ...postsBefore }
  }
  startPolling()
}

/** The batch being drafted for this identity, if one is followed. */
export function currentDrafting(identityId: string): DraftingBatch | null {
  return drafting?.identityId === identityId ? drafting : null
}

/** Stops following these ideas: done or stopped, and a page has said so. */
export function forgetDrafting(ids: string[]) {
  if (!drafting) return
  const left = drafting.ids.filter(id => !ids.includes(id))
  drafting = left.length > 0 ? { ...drafting, ids: left } : null
  stopWhenIdle()
}

/** Counts an open page that follows these itself; the returned function uncounts it. */
export function trackGenerationPage(): () => void {
  pagesOpen++
  return () => {
    pagesOpen--
  }
}

function startPolling() {
  timer ??= setInterval(() => void tick(), POLL_INTERVAL_MS)
}

function stopWhenIdle() {
  if (runs.size > 0 || drafting) return
  clearInterval(timer)
  timer = undefined
}

async function tick() {
  if (ticking || pagesOpen > 0) return
  ticking = true
  try {
    await Promise.all([...[...runs].map(checkRun), checkDrafting()])
  } finally {
    ticking = false
  }
}

async function checkRun(runId: string) {
  const res = await pollRunProgress(runId, false).catch(() => null)
  // A page opened meanwhile says how it went.
  if (!res || !runs.has(runId) || pagesOpen > 0) return
  if (!res.success) {
    // Deleted, say; anything else may pass, so it is asked again.
    if (res.error === 'Run not found') forgetRun(runId)
    return
  }
  if (ACTIVE_RUN_STATUSES.includes(res.run.status)) return
  forgetRun(runId)
  markDataChanged()
  announceRunEnd(res.run)
}

async function checkDrafting() {
  const batch = drafting
  if (!batch) return
  const res = await fetchIdeaStatuses(batch.ids).catch(() => null)
  // Ideas queued meanwhile, or a page opened: the next look, or the page, has it.
  if (!res?.success || drafting !== batch || pagesOpen > 0) return
  if (res.ideas.some(idea => idea.status === 'drafting')) return
  drafting = null
  stopWhenIdle()
  // None found: another identity is chosen now, so there is nothing to say.
  if (res.ideas.length === 0) return
  markDataChanged()
  const { postCount, notDrafted, reason } = summarizeDrafting(
    res.ideas,
    batch.postsBefore
  )
  if (postCount === 0) {
    showToast({
      type: 'error',
      title: 'Drafting failed',
      message: `No post could be drafted. The ideas are as they were; try again from Ideas.${
        reason ? ` Reason: ${reason}` : ''
      }`
    })
    return
  }
  showToast({
    type: 'success',
    title: 'Posts generated',
    message: `${postCount} post${postCount === 1 ? '' : 's'} drafted and ready for review in Posts.${
      notDrafted > 0
        ? ` ${notDrafted} idea${notDrafted === 1 ? '' : 's'} got no new post.`
        : ''
    }`
  })
}

/**
 * How a finished batch went: the posts it made (an idea drafted again for
 * more platforms ends "drafted" whether or not it got a new one), the ideas
 * that got none, and why one failed when the server knows.
 */
export function summarizeDrafting(
  rows: IdeaStatus[],
  postsBefore: Record<string, number>
) {
  const newPosts = (r: IdeaStatus) =>
    r.status === 'drafted'
      ? Math.max(0, (r.posts ?? 0) - (postsBefore[r.id] ?? 0))
      : 0
  const made = rows.filter(r => newPosts(r) > 0)
  return {
    made,
    postCount: made.reduce((n, r) => n + newPosts(r), 0),
    notDrafted: rows.length - made.length,
    reason: rows.find(r => r.error)?.error
  }
}

/** Says how a run that has stopped running went; nothing for one stopped by hand. */
export function announceRunEnd(run: { status: string; error?: string | null }) {
  if (run.status === 'stopped') return
  if (run.status === 'failed') {
    showToast({
      type: 'error',
      title: 'Idea generation failed',
      message: run.error || 'The run could not make ideas. Start a new run.'
    })
    return
  }
  showToast({
    type: 'success',
    title: 'Ideas ready',
    message: 'Your new ideas are waiting for review in Ideas.'
  })
}
