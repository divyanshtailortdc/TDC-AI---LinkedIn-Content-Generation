'use client'

import { Button } from '@/components/button'
import { FIELD_CLASS, TextArea } from '@/components/ui/field'
import type { BlogKind } from '@/lib/blogs/types'
import {
  BLOG_VIDEO_LIMITS,
  videoClock,
  type BlogVideoReference
} from '@/lib/blogs/video'
import { cn } from '@/lib/cn'
import { CheckCircle2, Film, Link2, Loader2, Upload, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { postJson, putFile } from '~/lib/media-upload/browser-upload'
import {
  UPLOAD_MAX_BYTES,
  uploadTypeOf,
  validateUploadFile
} from '~/lib/media-upload/rules'

/**
 * The New blog form's video: upload one or paste a link to it (a Google
 * Drive, Dropbox or OneDrive share link works, as on Create from media),
 * then the server reads it (/api/blogs/video): its frames, and what is said
 * in it. What it found shows here and goes into the brief.
 */

type Phase = 'idle' | 'uploading' | 'reading'

type Uploaded = {
  uploadId: string
  kind: 'image' | 'video'
  mediaType: string
  fileName: string | null
}

const megabytes = (bytes: number) => `${Math.round(bytes / (1024 * 1024))} MB`
const words = (text: string) => (text.trim() ? text.trim().split(/\s+/).length : 0)

export function VideoReference({
  kind,
  available,
  transcriptionAvailable,
  value,
  onChange,
  onBusyChange
}: {
  kind: BlogKind
  /** File storage is set up: a video can be uploaded. */
  available: boolean
  transcriptionAvailable: boolean
  value: BlogVideoReference | null
  onChange: (video: BlogVideoReference | null) => void
  onBusyChange: (busy: boolean) => void
}) {
  const [phase, setPhase] = useState<Phase>('idle')
  const [progress, setProgress] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [link, setLink] = useState('')
  const [notes, setNotes] = useState('')
  const [dragging, setDragging] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const abort = useRef<AbortController | null>(null)

  // The form as it is when the video is read, not as it was when it started.
  const latestOnChange = useRef(onChange)
  useEffect(() => {
    latestOnChange.current = onChange
  })
  useEffect(() => onBusyChange(phase !== 'idle'), [phase, onBusyChange])
  // Leaving the page stops the upload or the reading.
  useEffect(() => () => abort.current?.abort(), [])

  const begin = () => {
    abort.current?.abort()
    const controller = new AbortController()
    abort.current = controller
    setError(null)
    setProgress(0)
    return controller
  }

  const fail = (controller: AbortController, err: unknown, fallback: string) => {
    if (controller.signal.aborted) return
    setError(err instanceof Error ? err.message : fallback)
    setPhase('idle')
  }

  /** The uploaded video read by the server: its frames and its speech. */
  const read = async (uploaded: Uploaded, controller: AbortController) => {
    if (uploaded.kind !== 'video') {
      setError('That is an image. A blog is written from a video: use an MP4 or MOV file.')
      setPhase('idle')
      return
    }
    setPhase('reading')
    const { video } = await postJson<{ video: BlogVideoReference }>(
      '/api/blogs/video',
      {
        uploadId: uploaded.uploadId,
        kind,
        fileName: uploaded.fileName ?? '',
        notes
      },
      controller.signal
    )
    if (controller.signal.aborted) return
    setPhase('idle')
    setShowAll(false)
    latestOnChange.current(video)
  }

  const takeFile = async (file: File) => {
    const type = uploadTypeOf(file.type)
    if (type?.kind !== 'video') {
      setError('Choose a video: an MP4 or MOV file.')
      return
    }
    const problem = validateUploadFile(file)
    if (problem) {
      setError(problem)
      return
    }
    const controller = begin()
    setPhase('uploading')
    try {
      const { upload } = await postJson<{
        upload: Uploaded & { uploadUrl: string }
      }>(
        '/api/media-posts/upload',
        { mediaType: type.mediaType, size: file.size, fileName: file.name },
        controller.signal
      )
      await putFile(upload.uploadUrl, file, upload.mediaType, setProgress, controller.signal)
      await read({ ...upload, fileName: file.name }, controller)
    } catch (err) {
      fail(controller, err, 'The video could not be uploaded. Try again.')
    }
  }

  const takeLink = async () => {
    const shared = link.trim()
    if (!shared) return
    const controller = begin()
    setPhase('uploading')
    try {
      const { upload } = await postJson<{ upload: Uploaded }>(
        '/api/media-posts/upload',
        { link: shared },
        controller.signal
      )
      await read(upload, controller)
    } catch (err) {
      fail(controller, err, 'That link could not be used.')
    }
  }

  const stop = () => {
    abort.current?.abort()
    setPhase('idle')
  }

  if (value) {
    const points = showAll ? value.points : value.points.slice(0, 4)
    const heard = words(value.transcript)
    return (
      <div className="border-brand/25 bg-brand/5 space-y-3 rounded-xl border p-3.5">
        <div className="flex items-start gap-3">
          <span className="bg-brand/10 text-brand flex h-8 w-8 shrink-0 items-center justify-center rounded-lg">
            <Film aria-hidden className="h-4 w-4" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-foreground truncate text-sm font-medium">
              {value.fileName || 'Your video'}
            </p>
            <p className="text-muted text-xs">
              {[
                videoClock(value.durationSeconds),
                heard > 0
                  ? `transcript of ${heard.toLocaleString('en-US')} words`
                  : value.transcriptNote || 'read from its frames'
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          </div>
          <Button type="button" variant="secondary" size="sm" onClick={() => onChange(null)}>
            <X aria-hidden className="h-4 w-4" />
            Remove
          </Button>
        </div>
        {heard > 0 && value.transcriptNote && (
          <p className="text-xs text-amber-800 dark:text-amber-300">{value.transcriptNote}</p>
        )}
        {value.summary && (
          <p className="text-foreground text-sm leading-relaxed">{value.summary}</p>
        )}
        {points.length > 0 && (
          <ul className="space-y-1.5">
            {points.map((p, i) => (
              <li key={i} className="text-muted flex gap-2 text-xs leading-relaxed">
                <CheckCircle2 aria-hidden className="text-brand mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  <span className="text-foreground font-medium">{p.point}</span>
                  {p.detail ? ` ${p.detail}` : ''}
                </span>
              </li>
            ))}
          </ul>
        )}
        {value.points.length > 4 && (
          <button
            type="button"
            onClick={() => setShowAll(!showAll)}
            className="text-brand text-xs font-medium hover:underline"
          >
            {showAll ? 'Show fewer' : `Show all ${value.points.length} points`}
          </button>
        )}
      </div>
    )
  }

  const busy = phase !== 'idle'
  return (
    <div className="space-y-3">
      <TextArea
        aria-label="What the AI should know about the video"
        rows={2}
        autoGrow={false}
        maxLength={BLOG_VIDEO_LIMITS.notes}
        value={notes}
        disabled={busy || !available}
        onChange={event => setNotes(event.target.value)}
        placeholder="Notes about the video (optional)"
      />
      <button
        type="button"
        disabled={!available || busy}
        onClick={() => fileInput.current?.click()}
        onDragOver={e => {
          e.preventDefault()
          setDragging(true)
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={e => {
          e.preventDefault()
          setDragging(false)
          const file = e.dataTransfer.files[0]
          if (file) void takeFile(file)
        }}
        className={cn(
          'border-border hover:border-brand/50 hover:bg-brand/5 focus-visible:ring-brand/30 flex w-full cursor-pointer flex-col items-center gap-1.5 rounded-xl border-2 border-dashed px-4 py-6 text-center transition-colors focus-visible:ring-3 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60',
          dragging && 'border-brand bg-brand/5'
        )}
      >
        {busy ? (
          <Loader2 aria-hidden className="text-brand h-6 w-6 animate-spin" />
        ) : (
          <Upload aria-hidden className="text-brand h-6 w-6" />
        )}
        <span className="text-foreground text-sm font-medium">
          {phase === 'uploading'
            ? progress > 0
              ? `Uploading… ${Math.round(progress * 100)}%`
              : 'Fetching the video…'
            : phase === 'reading'
              ? transcriptionAvailable
                ? 'Watching the video and transcribing what is said…'
                : 'Watching the video…'
              : 'Drop or choose a video'}
        </span>
        <span className="text-muted text-xs">
          {phase === 'reading'
            ? 'Usually under a minute'
            : `MP4 or MOV, up to ${megabytes(UPLOAD_MAX_BYTES.video)}`}
        </span>
      </button>
      {busy && (
        <div className="flex justify-center">
          <Button type="button" variant="secondary" size="sm" onClick={stop}>
            Stop
          </Button>
        </div>
      )}
      <input
        ref={fileInput}
        type="file"
        accept="video/mp4,video/quicktime"
        className="hidden"
        tabIndex={-1}
        onChange={e => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) void takeFile(file)
        }}
      />
      <div className="flex gap-2">
        <label className="relative min-w-0 flex-1">
          <span className="sr-only">
            Or paste a link to the video: Google Drive, Dropbox, OneDrive or a link to the file
          </span>
          <Link2
            aria-hidden
            className="text-muted pointer-events-none absolute top-1/2 left-2.5 h-4 w-4 -translate-y-1/2"
          />
          <input
            type="url"
            inputMode="url"
            value={link}
            onChange={e => setLink(e.target.value)}
            onKeyDown={e => {
              // Inside the blog form: Enter uses the link, not Generate.
              if (e.key === 'Enter') {
                e.preventDefault()
                void takeLink()
              }
            }}
            placeholder="Or paste a Google Drive, Dropbox or file link"
            disabled={!available || busy}
            className={cn(FIELD_CLASS, 'h-9 py-0 pl-8')}
          />
        </label>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="h-9"
          disabled={!available || busy || !link.trim()}
          onClick={() => void takeLink()}
        >
          Use link
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-xs text-rose-700 dark:text-rose-400">
          {error}
        </p>
      )}
      {!available && (
        <p className="text-muted text-xs">
          Uploading a video needs file storage (STORAGE_BUCKET).
        </p>
      )}
    </div>
  )
}
