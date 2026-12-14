/**
 * Create from media's writing and Short video's planning, from the browser:
 * the job the server runs (./jobs.ts) is followed by polling, picked up
 * again when the page opens, and kept up to date with the user's edits.
 * When the user leaves the page while it runs, a watcher outside the page
 * carries on and says when it is ready. Browser only.
 */

import { showToast } from '@/components/toast-notification'
import type { PlatformId } from '@/lib/platforms'
import type { MediaPostDraft } from './drafts'
import type { MediaJobKind, MediaPostJobView, ShortVideoJobView } from './jobs'

export type { MediaPostJobView, ShortVideoJobView }

type AnyJobView = MediaPostJobView | ShortVideoJobView

/** How often a page following a job asks where it stands. */
export const JOB_POLL_MS = 2_000
/** How often the watcher asks, once the user has left the page. */
const BACKGROUND_POLL_MS = 4_000
/** Failed asks in a row before the page stops following. */
export const JOB_POLL_MISSES = 10

async function readJson<T>(res: Response): Promise<T> {
  const data = await res.json().catch(() => null)
  if (!res.ok || !data?.success) {
    throw new Error(data?.error || `The request failed (${res.status}).`)
  }
  return data as T
}

/** One job, as it stands. */
export async function fetchJob<T extends AnyJobView = MediaPostJobView>(
  id: string,
  signal?: AbortSignal
): Promise<T> {
  const res = await fetch(`/api/media-posts/jobs/${id}`, {
    cache: 'no-store',
    signal
  })
  return (await readJson<{ job: T }>(res)).job
}

/** The identity's open job of a kind, or null. */
export async function fetchCurrentJob<T extends AnyJobView = MediaPostJobView>(
  kind: MediaJobKind,
  signal?: AbortSignal
): Promise<T | null> {
  const res = await fetch(`/api/media-posts/jobs?kind=${kind}`, {
    cache: 'no-store',
    signal
  })
  return (await readJson<{ job: T | null }>(res)).job
}

/** Stops a job, or closes it (the user started over). Failures are only logged. */
export async function jobAction(id: string, action: 'stop' | 'close') {
  try {
    await readJson(
      await fetch(`/api/media-posts/jobs/${id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
        keepalive: true
      })
    )
  } catch (err) {
    console.warn(`Could not ${action} the writing:`, err)
  }
}

/** What the page keeps on the job as the user changes it. */
export interface JobEditsBody {
  drafts: MediaPostDraft[]
  platforms: PlatformId[]
  /** Short video: the edit, the shape per platform, the user's own music. */
  plan?: unknown
  aspects?: Partial<Record<PlatformId, string>>
  music?: { uploadId: string; fileName: string | null } | null
}

/** Keeps the posts as edited on the job; `keepalive` lets it finish as the page closes. */
export async function saveJobEdits(
  id: string,
  edits: JobEditsBody,
  keepalive = false
) {
  try {
    await readJson(
      await fetch(`/api/media-posts/jobs/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(edits),
        keepalive
      })
    )
  } catch (err) {
    console.warn('Could not keep the edits:', err)
  }
}

// ------------------------------------------------------------------ watcher

let watched: { id: string; timer: ReturnType<typeof setTimeout> | null } | null =
  null

/** What the watcher says when the job ends. */
export interface WatchLabels {
  /** "Your 2 posts are written", from the finished job. */
  ready: (job: AnyJobView) => string
  /** Where they are waiting: "Create from media". */
  place: string
  /** When it failed: "The posts could not be written". */
  failed: string
}

export const POST_WATCH_LABELS: WatchLabels = {
  ready: job => {
    const n = job.drafts ? Object.keys(job.drafts).length : 0
    return n === 1 ? 'Your post is written' : `Your ${n} posts are written`
  },
  place: 'Create from media',
  failed: 'The posts could not be written'
}

export const SHORT_VIDEO_WATCH_LABELS: WatchLabels = {
  ready: () => 'Your short video is planned',
  place: 'Short video',
  failed: 'The short video could not be planned'
}

/**
 * Follows a job after the page that started it is left, and says when it
 * is done or failed. One at a time; the page stops it when it opens again.
 */
export function watchJobInBackground(id: string, labels: WatchLabels) {
  stopBackgroundWatch()
  const mine = { id, timer: null as ReturnType<typeof setTimeout> | null }
  watched = mine
  let misses = 0
  const tick = async () => {
    if (watched !== mine) return
    try {
      const job = await fetchJob<AnyJobView>(id)
      misses = 0
      if (watched !== mine) return
      if (job.status === 'done') {
        watched = null
        showToast({
          type: 'success',
          title: labels.ready(job),
          message: `It is waiting in ${labels.place}, to edit and publish.`,
          duration: 10_000
        })
        return
      }
      if (job.status === 'failed') {
        watched = null
        showToast({
          type: 'error',
          title: labels.failed,
          message: job.error ?? `Open ${labels.place} to try again.`,
          duration: 10_000
        })
        return
      }
      if (job.status === 'stopped') {
        watched = null
        return
      }
    } catch {
      // Gone (another identity, deleted) or unreachable: give up after a while.
      if (++misses >= JOB_POLL_MISSES) {
        watched = null
        return
      }
    }
    mine.timer = setTimeout(() => void tick(), BACKGROUND_POLL_MS)
  }
  mine.timer = setTimeout(() => void tick(), BACKGROUND_POLL_MS)
}

/** Stops the watcher, if one is running. */
export function stopBackgroundWatch() {
  if (watched?.timer) clearTimeout(watched.timer)
  watched = null
}
