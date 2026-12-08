'use client'

import { Button } from '@/components/button'
import { showToast } from '@/components/toast-notification'
import {
  AlertTriangle,
  Clapperboard,
  Download,
  Loader2,
  Pencil,
  RefreshCw,
  X
} from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { PreviewVideo } from '@/components/variant-preview'
import type { EditedVideoState } from '~/lib/video/edit/edited-video'
import {
  planProblem,
  planSeconds,
  regeneratedPlan,
  type EditPlan
} from '~/lib/video/edit/plan'
import { ShortVideoEditor, type UploadedMusic } from './short-video-editor'

/** How often the panel asks while a video is being made. */
const POLL_MS = 4000

const clock = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, '0')}`

/** The post's edited video as the server has it now. */
async function fetchState(
  postId: string,
  signal?: AbortSignal
): Promise<EditedVideoState> {
  const res = await fetch(`/api/posts/${postId}/edited-video`, {
    cache: 'no-store',
    signal
  })
  const data = await res.json().catch(() => null)
  if (!res.ok || !data?.success)
    throw new Error(data?.error || 'The video could not be loaded.')
  return data.state as EditedVideoState
}

/**
 * A post's short video edited from the user's files (Create from media →
 * Short video): the video as made, and its edit to change and make again.
 * The video made before stays until the new one is ready.
 */
export function EditedVideoPanel({
  postId,
  locked,
  onPreviewVideo
}: {
  postId: string
  /** Why the post can no longer change (published, posted); null when it can. */
  locked: string | null
  /** Tells the page the video to play in the post's preview, where its image goes. */
  onPreviewVideo?: (postId: string, video: PreviewVideo | null) => void
}) {
  const [state, setState] = useState<EditedVideoState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState<EditPlan | null>(null)
  const [music, setMusic] = useState<UploadedMusic | null>(null)
  const [saving, setSaving] = useState(false)
  const [regenerating, setRegenerating] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const titleId = useId()

  // The editor is a dialog: the page behind must not act on its keys.
  useEffect(() => {
    if (!editing) return
    const onKey = (e: KeyboardEvent) => {
      e.stopPropagation()
      if (e.key === 'Escape' && !saving) setEditing(false)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [editing, saving])

  const load = useCallback(
    (signal?: AbortSignal) =>
      fetchState(postId, signal).then(
        next => {
          setState(next)
          setError(null)
        },
        (err: unknown) => {
          if (signal?.aborted) return
          setError(
            err instanceof Error
              ? err.message
              : 'The video could not be loaded.'
          )
        }
      ),
    [postId]
  )

  useEffect(() => {
    const controller = new AbortController()
    void load(controller.signal)
    return () => controller.abort()
  }, [load])

  // The preview plays the ready video; the one before stays while a new one is made.
  useEffect(() => {
    if (!onPreviewVideo) return
    if (error) {
      onPreviewVideo(postId, { id: null, url: null, note: error })
      return
    }
    if (!state) return
    const ready = state.ready
    onPreviewVideo(
      postId,
      ready?.videoUrl
        ? { id: ready.id, url: ready.videoUrl }
        : state.running
          ? { id: null, url: null, note: 'Making your video… usually a minute or two.' }
          : state.failed
            ? { id: null, url: null, note: 'The video could not be made.' }
            : null
    )
  }, [state, error, postId, onPreviewVideo])

  // Asked again while the video is being made.
  const running = Boolean(state?.running)
  useEffect(() => {
    if (!running) return
    timer.current = setTimeout(() => void load(), POLL_MS)
    return () => {
      if (timer.current) clearTimeout(timer.current)
    }
  }, [running, state, load])

  const startEditing = () => {
    if (!state) return
    setDraft(state.plan)
    setMusic(null)
    setEditing(true)
  }

  /** Asks the server to make the video; true once it has started. */
  const start = async (body: Record<string, unknown>): Promise<boolean> => {
    try {
      const res = await fetch(`/api/posts/${postId}/edited-video`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      })
      const data = await res.json().catch(() => null)
      if (!res.ok || !data?.success)
        throw new Error(data?.error || 'The video could not be started.')
      showToast({
        type: 'success',
        title: 'Making the video',
        message: 'It is ready in a minute or two.'
      })
      await load()
      return true
    } catch (err) {
      showToast({
        type: 'error',
        title: 'Video not started',
        message:
          err instanceof Error ? err.message : 'The video could not be started.'
      })
      return false
    }
  }

  const make = async (plan: EditPlan) => {
    setSaving(true)
    const started = await start({
      plan,
      music:
        plan.music.custom && music
          ? { uploadId: music.uploadId, fileName: music.fileName }
          : null
    })
    if (started) {
      setEditing(false)
      setMusic(null)
    }
    setSaving(false)
  }

  /** The same edit made again, rendered anew with the latest layout. */
  const regenerate = async () => {
    setRegenerating(true)
    await start({ regenerate: true })
    setRegenerating(false)
  }

  const ready = state?.ready
  const failed = state?.failed
  const canEdit = Boolean(state) && !locked && !state?.unavailable
  // Regenerate zooms the clips when this edit crops away most of them.
  const refits = state
    ? regeneratedPlan(state.plan).fit !== state.plan.fit
    : false

  return (
    <div className="border-border bg-surface space-y-3 rounded-2xl border p-4 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-foreground flex items-center gap-2 text-sm font-semibold">
          <Clapperboard aria-hidden className="text-accent h-4 w-4" />
          Short video
          {state && (
            <span className="text-muted font-normal">
              · {state.plan.aspect} · {state.plan.segments.length} moments · ~
              {Math.round(planSeconds(state.plan))} s
            </span>
          )}
        </p>
        {canEdit && !editing && (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void regenerate()}
              loading={regenerating}
              disabled={running || regenerating}
              title="Make this video again with the latest layout"
            >
              {!regenerating && (
                <RefreshCw aria-hidden className="h-3.5 w-3.5" />
              )}
              Regenerate video
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={startEditing}
              disabled={running || regenerating}
            >
              <Pencil aria-hidden className="h-3.5 w-3.5" />
              Edit video
            </Button>
          </div>
        )}
      </div>

      {error ? (
        <p className="text-sm text-rose-700 dark:text-rose-300" role="alert">
          {error}
        </p>
      ) : !state ? (
        <div className="text-muted flex h-40 items-center justify-center gap-2 text-sm">
          <Loader2 aria-hidden className="h-4 w-4 animate-spin" />
          Loading the video…
        </div>
      ) : (
        <>
          {state.running && (
            <p
              className="bg-accent/5 text-foreground flex items-center gap-2 rounded-xl px-3 py-2 text-sm"
              role="status"
            >
              <Loader2
                aria-hidden
                className="text-accent h-4 w-4 animate-spin"
              />
              Making the video… usually a minute or two.
              {ready ? ' The one below stays until it is ready.' : ''}
            </p>
          )}
          {refits && canEdit && !state.running && (
            <p className="flex items-start gap-2 rounded-xl bg-amber-500/10 px-3 py-2 text-sm text-amber-800 dark:text-amber-200">
              <AlertTriangle aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                Your clips are wider than this video, so only their middle
                third shows, enlarged and soft. Regenerate video shows more of
                each clip, sharp, across the middle of the frame, with the words
                above it.
              </span>
            </p>
          )}
          {failed && !state.running && (
            <div className="flex flex-wrap items-start gap-2 rounded-xl bg-rose-500/10 px-3 py-2 text-sm text-rose-700 dark:text-rose-300">
              <AlertTriangle aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
              <span className="min-w-0 flex-1">
                {failed.error ?? 'The video could not be made.'}
              </span>
              {canEdit && (
                <Button
                  variant="secondary"
                  size="sm"
                  loading={saving}
                  onClick={() => void make(state.plan)}
                >
                  {!saving && <RefreshCw aria-hidden className="h-3.5 w-3.5" />}
                  Try again
                </Button>
              )}
            </div>
          )}
          {ready?.videoUrl ? (
            <>
              <video
                key={ready.id}
                src={ready.videoUrl}
                controls
                playsInline
                preload="metadata"
                className="max-h-[28rem] w-full rounded-xl bg-black object-contain"
              />
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-muted">
                  Version {ready.version}
                  {ready.completedAt
                    ? ` · made ${new Date(ready.completedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`
                    : ''}
                </span>
                {ready.downloadUrl && (
                  <a
                    href={ready.downloadUrl}
                    className="border-border bg-surface text-foreground hover:bg-surface-hover inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-[13px] font-medium"
                  >
                    <Download aria-hidden className="h-3.5 w-3.5" />
                    Download
                  </a>
                )}
              </div>
            </>
          ) : (
            !state.running &&
            !failed && <p className="text-muted text-sm">No video yet.</p>
          )}
          <p className="text-muted text-xs">
            {locked
              ? `${locked}.`
              : 'This post goes out with this video. Watch it before you approve; edit it to change the moments, words, shape or music.'}
          </p>
        </>
      )}

      {editing &&
        draft &&
        state &&
        createPortal(
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs motion-safe:animate-[overlay-in_150ms_ease-out]"
            onClick={e => {
              if (e.target === e.currentTarget && !saving) setEditing(false)
            }}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby={titleId}
              className="border-border bg-surface flex max-h-[calc(100dvh-2rem)] w-full max-w-6xl flex-col rounded-2xl border shadow-xl motion-safe:animate-[dialog-in_200ms_cubic-bezier(0.16,1,0.3,1)]"
            >
              <div className="border-border flex items-center justify-between gap-2 border-b px-5 py-3">
                <h2
                  id={titleId}
                  className="text-foreground flex items-center gap-2 text-sm font-semibold"
                >
                  <Clapperboard aria-hidden className="text-accent h-4 w-4" />
                  Edit video
                </h2>
                <button
                  type="button"
                  aria-label="Close"
                  disabled={saving}
                  onClick={() => setEditing(false)}
                  className="text-muted hover:text-foreground hover:bg-surface-hover inline-flex h-8 w-8 items-center justify-center rounded-md disabled:opacity-40"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
                <ShortVideoEditor
                  plan={draft}
                  onChange={setDraft}
                  sourceUrls={state.sourceUrls}
                  aspects={state.aspects}
                  customMusic={
                    music
                      ? { name: music.fileName, url: music.url }
                      : state.plan.music.custom
                        ? {
                            name: state.plan.music.custom.name,
                            url: state.customMusicUrl
                          }
                        : null
                  }
                  onCustomMusic={setMusic}
                  captionColors={state.captionColors}
                  disabled={saving}
                />
              </div>
              <div className="border-border flex flex-wrap items-center gap-2 border-t px-5 py-3">
                <Button
                  onClick={() => void make(draft)}
                  loading={saving}
                  disabled={saving || Boolean(planProblem(draft)) || running}
                >
                  {!saving && <Clapperboard aria-hidden className="h-4 w-4" />}
                  Make video ({clock(planSeconds(draft))})
                </Button>
                <Button
                  variant="secondary"
                  onClick={() => setEditing(false)}
                  disabled={saving}
                >
                  <X aria-hidden className="h-4 w-4" />
                  Cancel
                </Button>
                {planProblem(draft) && (
                  <span className="text-xs text-amber-700 dark:text-amber-300">
                    {planProblem(draft)}
                  </span>
                )}
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  )
}
