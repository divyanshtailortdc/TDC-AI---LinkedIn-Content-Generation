'use client'

import { Button, buttonClassName } from '@/components/button'
import { FormAlert } from '@/components/form-alert'
import { PageHeader } from '@/components/page-header'
import { PlatformMark } from '@/components/platform-mark'
import { SkillPicker } from '@/components/skills/skill-picker'
import { showToast } from '@/components/toast-notification'
import { Select, TextArea } from '@/components/ui/field'
import {
  ShortVideoEditor,
  type UploadedMusic
} from '@/components/video/short-video-editor'
import { cn } from '@/lib/cn'
import type { PlatformId } from '@/lib/platforms'
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Clapperboard,
  Film,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  Send,
  Sparkles,
  Upload,
  X
} from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MediaAnalysis } from '~/lib/ai/skills/media-post/schema'
import { postJson, putFile } from '~/lib/media-upload/browser-upload'
import {
  fetchCurrentJob,
  fetchJob,
  JOB_POLL_MISSES,
  JOB_POLL_MS,
  jobAction,
  saveJobEdits,
  SHORT_VIDEO_WATCH_LABELS,
  stopBackgroundWatch,
  watchJobInBackground,
  type ShortVideoJobView
} from '~/lib/media-upload/job-client'
import {
  captionOf,
  withRewrittenPart,
  type MediaPostDraft,
  type MediaPostPart
} from '~/lib/media-upload/drafts'
import {
  SHORT_VIDEO_MAX_FILES,
  SHORT_VIDEO_MAX_TOTAL_BYTES,
  UPLOAD_NOTES_MAX_CHARS,
  uploadFormatOf,
  uploadTypeOf,
  validateShortVideoFiles,
  type UploadKind
} from '~/lib/media-upload/rules'
import {
  aspectsFor,
  defaultAspectFor,
  EDIT_ASPECTS,
  planProblem,
  planSeconds,
  type CaptionColors,
  type EditAspect,
  type EditPlan,
  type EditSource
} from '~/lib/video/edit/plan'
import type { CreatedShortVideoPost } from '~/lib/video/edit/service'
import {
  AnalysisCard,
  FOCUS_RING,
  knownGoal,
  LABEL,
  MediaGoalField,
  PostEditor,
  type GoalChoice,
  type PlatformChoice
} from '../create-from-media-client'
import { createShortVideo } from './actions'

/**
 * Short video: add several clips and photos; the AI looks at them together,
 * writes a caption per platform and plans the video's moments; trim, reorder
 * and caption them, pick the shape and music, and preview it; then the
 * posts are saved with their videos made on the server, to watch and
 * approve on each post. Uploads go straight to storage, as Create from
 * media's do. The planning runs on the server as a job
 * (src/lib/media-upload/jobs.ts): it carries on when the user leaves the
 * page, and the files, the edit and the captions are there on return.
 */

type FileItem = {
  key: string
  name: string
  kind: UploadKind
  byteSize: number
  localUrl: string
  uploadId: string | null
  progress: number
  error: string | null
}

/** A file's size: small files in KB, so a 46 KB photo doesn't read "0 MB". */
const megabytes = (bytes: number) =>
  bytes < 100 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${Math.round((bytes / (1024 * 1024)) * 10) / 10} MB`
const seconds1 = (n: number) => `${Math.round(n)} s`
const without = <T extends object, K extends keyof T>(record: T, key: K) => {
  const { [key]: _, ...rest } = record
  return rest as Omit<T, K>
}

export function ShortVideoClient({
  platforms,
  goals,
  storageReady,
  identityName,
  captionColors
}: {
  platforms: PlatformChoice[]
  /** The identity's active goals, newest first. */
  goals: GoalChoice[]
  storageReady: boolean
  identityName: string
  /** The words on screen's colours, from the brand, for the preview. */
  captionColors: CaptionColors
}) {
  const router = useRouter()
  const [files, setFiles] = useState<FileItem[]>([])
  const [fileError, setFileError] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const uploads = useRef(new Map<string, AbortController>())

  const [notes, setNotes] = useState('')
  // The goal the posts serve; '' is "No specific goal".
  const [goalId, setGoalId] = useState('')
  // The skills the posts and the edit are planned with (SkillChoice): null
  // until the picker reads the identity's skills, then the ids ticked.
  const [skillIds, setSkillIds] = useState<string[] | null>(null)
  // The skills the posts were last written with, saved as "Written with":
  // ticks changed after writing apply to the next writing, not to these.
  const writtenWith = useRef<string[] | null>(null)
  const [selected, setSelected] = useState<PlatformId[]>(() => {
    const mine = platforms.filter(p => p.postsHere).map(p => p.id)
    return mine.length > 0 ? mine : platforms.slice(0, 1).map(p => p.id)
  })
  const [aspects, setAspects] = useState<
    Partial<Record<PlatformId, EditAspect>>
  >({})

  const [analyzing, setAnalyzing] = useState(false)
  const [analyzeError, setAnalyzeError] = useState<string | null>(null)
  const analyzeAbort = useRef<AbortController | null>(null)
  // The planning on the server, and the poll following it while it runs.
  const jobRef = useRef<string | null>(null)
  const [jobStarted, setJobStarted] = useState(false)
  const following = useRef<{
    id: string
    timer: ReturnType<typeof setTimeout> | null
  } | null>(null)
  // The user added files before the open job was loaded: theirs win.
  const touched = useRef(false)
  // Changes waiting to be kept on the job.
  const pendingEdits = useRef<{
    id: string
    body: Parameters<typeof saveJobEdits>[1]
  } | null>(null)
  const editTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [generated, setGenerated] = useState<{
    sources: EditSource[]
    analysis: MediaAnalysis
    warnings: Partial<Record<PlatformId, string>>
  } | null>(null)
  const [storedPlan, setPlan] = useState<EditPlan | null>(null)
  const [music, setMusic] = useState<UploadedMusic | null>(null)
  const [drafts, setDrafts] = useState<
    Partial<Record<PlatformId, MediaPostDraft>>
  >({})
  const [generation, setGeneration] = useState(0)
  const [rewriting, setRewriting] = useState<
    Partial<Record<PlatformId, MediaPostPart>>
  >({})

  const [busy, setBusy] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [problems, setProblems] = useState<Partial<Record<PlatformId, string>>>(
    {}
  )
  const [results, setResults] = useState<CreatedShortVideoPost[] | null>(null)

  const aspectOf = useCallback(
    (id: PlatformId) => {
      const wanted = aspects[id]
      return wanted && aspectsFor(id).includes(wanted)
        ? wanted
        : defaultAspectFor(id)
    },
    [aspects]
  )
  // The shapes the picked platforms need: the editor previews any of them.
  const previewAspects = useMemo(() => {
    const needed = new Set(selected.map(aspectOf))
    const list = EDIT_ASPECTS.filter(a => needed.has(a))
    return list.length > 0 ? list : (['9:16'] as EditAspect[])
  }, [selected, aspectOf])

  // Previewed in a shape one of the picked platforms needs.
  const plan =
    storedPlan && !previewAspects.includes(storedPlan.aspect)
      ? { ...storedPlan, aspect: previewAspects[0]! }
      : storedPlan

  /** Keeps the changes waiting on the job now; `keepalive` as the page goes. */
  const flushEdits = useCallback(async (keepalive = false) => {
    if (editTimer.current) clearTimeout(editTimer.current)
    editTimer.current = null
    const pending = pendingEdits.current
    pendingEdits.current = null
    if (pending) await saveJobEdits(pending.id, pending.body, keepalive)
  }, [])

  // Object URLs are let go with the page. The planning on the server goes
  // on, followed from outside the page, and the changes are kept.
  const urls = useRef(new Set<string>())
  useEffect(
    () => () => {
      for (const url of urls.current) URL.revokeObjectURL(url)
      for (const c of uploads.current.values()) c.abort()
      analyzeAbort.current?.abort()
      const running = following.current
      if (running?.timer) clearTimeout(running.timer)
      following.current = null
      if (running) watchJobInBackground(running.id, SHORT_VIDEO_WATCH_LABELS)
      void flushEdits(true)
    },
    [flushEdits]
  )

  const stopFollowing = useCallback(() => {
    const running = following.current
    if (running?.timer) clearTimeout(running.timer)
    following.current = null
  }, [])

  /** Shows a finished job: the edit, the music, and the captions over any kept. */
  const applyResult = useCallback((job: ShortVideoJobView) => {
    if (!job.result || !job.plan) return
    setGenerated({
      sources: job.result.sources,
      analysis: job.result.analysis,
      warnings: job.result.warnings
    })
    setPlan(job.plan)
    setMusic(job.music)
    if (Object.keys(job.aspects).length > 0) setAspects(job.aspects)
    setDrafts(prev => ({ ...prev, ...(job.drafts ?? {}) }))
    setGeneration(g => g + 1)
  }, [])

  /** Follows a running job until it is done, failed or stopped. */
  const follow = useCallback(
    (id: string) => {
      stopFollowing()
      stopBackgroundWatch()
      const mine = { id, timer: null as ReturnType<typeof setTimeout> | null }
      following.current = mine
      let misses = 0
      const tick = async () => {
        if (following.current !== mine) return
        let job: ShortVideoJobView
        try {
          job = await fetchJob<ShortVideoJobView>(id)
          misses = 0
        } catch (err) {
          if (following.current !== mine) return
          if (++misses >= JOB_POLL_MISSES) {
            following.current = null
            setAnalyzing(false)
            setAnalyzeError(
              err instanceof Error
                ? err.message
                : 'The planning could not be followed. Reload the page.'
            )
            return
          }
          mine.timer = setTimeout(() => void tick(), JOB_POLL_MS)
          return
        }
        if (following.current !== mine) return
        if (job.status === 'running') {
          mine.timer = setTimeout(() => void tick(), JOB_POLL_MS)
          return
        }
        following.current = null
        setAnalyzing(false)
        if (job.status === 'done') applyResult(job)
        else if (job.status === 'failed')
          setAnalyzeError(job.error ?? 'The short video could not be planned.')
      }
      mine.timer = setTimeout(() => void tick(), JOB_POLL_MS)
    },
    [applyResult, stopFollowing]
  )

  // Back on the page: the planning left running or finished here is picked
  // up again, with the files, the notes, the edit and the captions.
  useEffect(() => {
    const controller = new AbortController()
    stopBackgroundWatch()
    fetchCurrentJob<ShortVideoJobView>('short_video', controller.signal)
      .then(job => {
        if (!job || touched.current || controller.signal.aborted) return
        jobRef.current = job.id
        setJobStarted(true)
        setFiles(
          job.files.map(f => ({
            key: f.uploadId,
            name: f.fileName ?? (f.kind === 'video' ? 'Clip' : 'Photo'),
            kind: f.kind,
            byteSize: f.byteSize,
            localUrl: f.url ?? '',
            uploadId: f.uploadId,
            progress: 1,
            error: null
          }))
        )
        setNotes(job.notes)
        setGoalId(knownGoal(goals, job.goalId))
        setSkillIds(job.skillIds)
        writtenWith.current = job.skillIds
        setSelected(
          platforms.filter(p => job.selected.includes(p.id)).map(p => p.id)
        )
        if (job.status === 'running') {
          setAnalyzing(true)
          follow(job.id)
        } else if (job.status === 'done') {
          applyResult(job)
        } else if (job.status === 'failed') {
          setAnalyzeError(job.error)
        }
      })
      .catch(() => {})
    return () => controller.abort()
  }, [applyResult, follow, platforms, goals])

  // The captions and the edit as changed are kept on the job, a moment
  // after each change.
  useEffect(() => {
    const id = jobRef.current
    if (!id || !generated || results || analyzing) return
    pendingEdits.current = {
      id,
      body: {
        drafts: Object.values(drafts).filter((d): d is MediaPostDraft => Boolean(d)),
        platforms: selected,
        plan: storedPlan,
        aspects,
        music: music ? { uploadId: music.uploadId, fileName: music.fileName } : null
      }
    }
    if (editTimer.current) clearTimeout(editTimer.current)
    editTimer.current = setTimeout(() => void flushEdits(), 800)
  }, [drafts, selected, storedPlan, aspects, music, generated, results, analyzing, flushEdits])

  // Files not yet planned are lost to a reload; once planning has started,
  // the job keeps them.
  const unsaved = files.length > 0 && !results && !jobStarted
  useEffect(() => {
    if (!unsaved) return
    const warn = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [unsaved])

  const uploadOne = useCallback(async (item: FileItem, file: File) => {
    const controller = new AbortController()
    uploads.current.set(item.key, controller)
    const patch = (p: Partial<FileItem>) =>
      setFiles(prev => prev.map(f => (f.key === item.key ? { ...f, ...p } : f)))
    try {
      const type = uploadTypeOf(file.type)!
      const { upload } = await postJson<{
        upload: { uploadId: string; uploadUrl: string; mediaType: string }
      }>(
        '/api/media-posts/upload',
        { mediaType: type.mediaType, size: file.size, fileName: file.name },
        controller.signal
      )
      await putFile(
        upload.uploadUrl,
        file,
        upload.mediaType,
        progress => patch({ progress }),
        controller.signal
      )
      patch({ uploadId: upload.uploadId, progress: 1 })
    } catch (err) {
      if (controller.signal.aborted) return
      patch({
        error: err instanceof Error ? err.message : 'The upload failed.'
      })
    } finally {
      uploads.current.delete(item.key)
    }
  }, [])

  const addFiles = useCallback(
    (list: File[]) => {
      if (list.length === 0) return
      touched.current = true
      const problem = validateShortVideoFiles([
        ...files.map(f => ({
          type: f.kind === 'video' ? 'video/mp4' : 'image/jpeg',
          size: f.byteSize
        })),
        ...list.map(f => ({ type: f.type, size: f.size }))
      ])
      if (problem) {
        setFileError(problem)
        return
      }
      setFileError(null)
      const items = list.map(file => {
        const url = URL.createObjectURL(file)
        urls.current.add(url)
        return {
          key: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
          name: file.name,
          kind: uploadTypeOf(file.type)!.kind,
          byteSize: file.size,
          localUrl: url,
          uploadId: null,
          progress: 0,
          error: null
        } satisfies FileItem
      })
      setFiles(prev => [...prev, ...items])
      items.forEach((item, i) => void uploadOne(item, list[i]!))
    },
    [files, uploadOne]
  )

  // Pasted files are taken like dropped ones.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null
      if (target?.closest('input, textarea, [contenteditable="true"]')) return
      const pasted = [...(e.clipboardData?.files ?? [])]
      if (pasted.length && !analyzing && !busy && !generated) {
        e.preventDefault()
        addFiles(pasted)
      }
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [addFiles, analyzing, busy, generated])

  const removeFile = (key: string) => {
    uploads.current.get(key)?.abort()
    setFiles(prev => prev.filter(f => f.key !== key))
  }

  const uploading = files.some(f => !f.uploadId && !f.error)
  const ready = files.length > 0 && files.every(f => f.uploadId) && !uploading

  /**
   * Starts the planning on the server and follows it; it goes on if the
   * user leaves. Planning again replaces the job before it, keeping its
   * captions.
   */
  const analyze = async () => {
    if (!ready || selected.length === 0) return
    analyzeAbort.current?.abort()
    stopFollowing()
    const controller = new AbortController()
    analyzeAbort.current = controller
    touched.current = true
    setAnalyzing(true)
    setAnalyzeError(null)
    setSubmitError(null)
    setProblems({})
    try {
      await flushEdits()
      writtenWith.current = skillIds
      const { job } = await postJson<{ job: ShortVideoJobView }>(
        '/api/media-posts/short-video',
        {
          files: files.map(f => ({ uploadId: f.uploadId, fileName: f.name })),
          platforms: selected,
          notes,
          goalId: goalId || null,
          skillIds
        },
        controller.signal
      )
      if (controller.signal.aborted) return
      jobRef.current = job.id
      setJobStarted(true)
      follow(job.id)
    } catch (err) {
      if (controller.signal.aborted) return
      setAnalyzeError(
        err instanceof Error
          ? err.message
          : 'The short video could not be planned.'
      )
      setAnalyzing(false)
    }
  }

  const stopAnalyzing = () => {
    analyzeAbort.current?.abort()
    stopFollowing()
    if (jobRef.current) void jobAction(jobRef.current, 'stop')
    setAnalyzing(false)
  }

  const rewrite = async (platform: PlatformId, part: MediaPostPart) => {
    const current = drafts[platform]
    if (!generated || !current || rewriting[platform]) return
    setRewriting(prev => ({ ...prev, [platform]: part }))
    try {
      const { formatId: _, ...draft } = current
      writtenWith.current = skillIds
      const { draft: next } = await postJson<{ draft: MediaPostDraft }>(
        '/api/media-posts/rewrite',
        {
          kind: 'video',
          part,
          analysis: generated.analysis,
          notes,
          goalId: goalId || null,
          draft,
          skillIds
        }
      )
      setDrafts(prev => {
        const latest = prev[platform]
        return latest
          ? { ...prev, [platform]: withRewrittenPart(latest, next, part) }
          : prev
      })
      setProblems(prev => without(prev, platform))
      if (part === 'post') setGeneration(g => g + 1)
    } catch (err) {
      showToast({
        type: 'error',
        title: 'Not regenerated',
        message:
          err instanceof Error
            ? err.message
            : 'The new text could not be written.'
      })
    } finally {
      setRewriting(prev => without(prev, platform))
    }
  }

  const togglePlatform = (id: PlatformId) => {
    setSelected(prev => {
      const next = prev.includes(id)
        ? prev.filter(p => p !== id)
        : [...prev, id]
      if (!prev.includes(id) && generated && !drafts[id]) {
        const formatId = uploadFormatOf('video', id)
        if (formatId) {
          setDrafts(d => ({
            ...d,
            [id]: {
              platform: id,
              formatId,
              hook: '',
              body: '',
              cta: '',
              hashtags: [],
              firstComment: '',
              title: '',
              altText: ''
            }
          }))
        }
      }
      return platforms.filter(p => next.includes(p.id)).map(p => p.id)
    })
  }

  const shownDrafts = selected
    .map(id => drafts[id])
    .filter((d): d is MediaPostDraft => Boolean(d))
  const choiceOf = (id: PlatformId) => platforms.find(p => p.id === id)!
  const sourceUrls = useMemo(() => {
    const map: Record<string, string> = {}
    for (const source of generated?.sources ?? []) {
      const file = files.find(f => f.uploadId === source.ref)
      if (file) map[source.id] = file.localUrl
    }
    return map
  }, [generated, files])
  const planIssue = plan ? planProblem(plan) : null
  const length = plan ? planSeconds(plan) : 0

  const submit = async () => {
    if (!generated || !plan || shownDrafts.length === 0) return
    setBusy(true)
    setSubmitError(null)
    setProblems({})
    try {
      const outcome = await createShortVideo({
        sources: generated.sources.map(s => ({
          id: s.id,
          kind: s.kind,
          ref: s.ref,
          fileName: s.fileName,
          width: s.width,
          height: s.height,
          durationSeconds: s.durationSeconds,
          hasAudio: s.hasAudio
        })),
        plan,
        aspects: Object.fromEntries(selected.map(id => [id, aspectOf(id)])),
        music:
          plan.music.custom && music
            ? { uploadId: music.uploadId, fileName: music.fileName }
            : null,
        summary: generated.analysis.summary,
        analysis: generated.analysis,
        notes,
        goalId: goalId || null,
        posts: shownDrafts.map(({ formatId: _, ...post }) => post),
        jobId: jobRef.current ?? undefined,
        skillIds: writtenWith.current ?? skillIds
      })
      if (!outcome.success) {
        setSubmitError(outcome.error)
        setProblems(outcome.problems ?? {})
        return
      }
      // Saved: the server closed the planning; nothing more to keep there.
      if (editTimer.current) clearTimeout(editTimer.current)
      pendingEdits.current = null
      jobRef.current = null
      setResults(outcome.results)
      showToast({
        type: 'success',
        title: 'Posts saved',
        message: 'Your videos are being made.'
      })
      const [only] = outcome.results
      if (outcome.results.length === 1 && only && !only.videoError)
        router.push(`/posts/${only.draftId}`)
    } catch {
      setSubmitError(
        'The posts could not be saved. Check your connection and try again.'
      )
    } finally {
      setBusy(false)
    }
  }

  const reset = () => {
    for (const c of uploads.current.values()) c.abort()
    analyzeAbort.current?.abort()
    stopFollowing()
    // Starting over: the planning kept for these files is let go.
    if (editTimer.current) clearTimeout(editTimer.current)
    pendingEdits.current = null
    if (jobRef.current) void jobAction(jobRef.current, 'close')
    jobRef.current = null
    setJobStarted(false)
    setAnalyzing(false)
    setFiles([])
    setGenerated(null)
    setPlan(null)
    setMusic(null)
    setDrafts({})
    setResults(null)
    setSubmitError(null)
    setAnalyzeError(null)
    setProblems({})
  }

  return (
    <div className="flex min-h-full flex-col">
      <PageHeader
        title="Short video"
        preTitle={
          <Link
            href="/posts/new"
            aria-label="Back to Create from media"
            className={cn(
              'text-muted hover:text-foreground hover:bg-surface-hover inline-flex h-8 w-8 items-center justify-center rounded-lg',
              FOCUS_RING
            )}
          >
            <ArrowLeft className="h-4 w-4" />
          </Link>
        }
        description="Turn your clips and photos into a Reel or Short. AI picks the key moments, writes the words on screen and a caption for each platform; trim, reorder and preview it before it is made."
      />

      <div className="mx-auto w-full max-w-7xl flex-1 px-4 py-5 sm:px-6">
        {!storageReady && (
          <FormAlert className="mb-4">
            Uploading media needs file storage, which is not set up on this
            server (STORAGE_BUCKET).
          </FormAlert>
        )}

        {results ? (
          <Results results={results} platforms={platforms} onAnother={reset} />
        ) : (
          <div className="grid gap-5 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
            <div className="flex min-w-0 flex-col gap-4 lg:sticky lg:top-4 lg:self-start">
              <section className="border-border bg-surface rounded-2xl border p-4 shadow-xs">
                <h2 className="text-foreground mb-3 flex items-center gap-2 text-sm font-semibold">
                  <Upload aria-hidden className="text-accent h-4 w-4" />
                  1. Your clips and photos
                </h2>
                {files.length > 0 && (
                  <ul className="mb-3 space-y-1.5">
                    {files.map(file => (
                      <li
                        key={file.key}
                        className="border-border flex items-center gap-2 rounded-lg border p-1.5"
                      >
                        <div className="bg-background h-10 w-10 shrink-0 overflow-hidden rounded-md">
                          {file.kind === 'video' ? (
                            <video
                              src={`${file.localUrl}#t=0.5`}
                              preload="metadata"
                              muted
                              playsInline
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={file.localUrl}
                              alt=""
                              className="h-full w-full object-cover"
                            />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-foreground flex items-center gap-1 truncate text-xs font-medium">
                            {file.kind === 'video' ? (
                              <Film aria-hidden className="h-3 w-3 shrink-0" />
                            ) : (
                              <ImageIcon
                                aria-hidden
                                className="h-3 w-3 shrink-0"
                              />
                            )}
                            <span className="truncate">{file.name}</span>
                          </p>
                          {file.error ? (
                            <p className="text-[11px] text-rose-700 dark:text-rose-300">
                              {file.error}
                            </p>
                          ) : file.uploadId ? (
                            <p className="text-muted text-[11px]">
                              {megabytes(file.byteSize)} · uploaded
                            </p>
                          ) : (
                            <div className="bg-border mt-1 h-1 overflow-hidden rounded-full">
                              <div
                                className="bg-accent h-full transition-[width]"
                                style={{
                                  width: `${Math.round(file.progress * 100)}%`
                                }}
                              />
                            </div>
                          )}
                        </div>
                        <button
                          type="button"
                          aria-label={`Remove ${file.name}`}
                          disabled={analyzing || busy || Boolean(generated)}
                          onClick={() => removeFile(file.key)}
                          className={cn(
                            'text-muted hover:text-foreground inline-flex h-7 w-7 items-center justify-center rounded-md disabled:opacity-40',
                            FOCUS_RING
                          )}
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {!generated && files.length < SHORT_VIDEO_MAX_FILES && (
                  <button
                    type="button"
                    disabled={!storageReady || analyzing}
                    onClick={() => fileInput.current?.click()}
                    onDragOver={e => {
                      e.preventDefault()
                      setDragging(true)
                    }}
                    onDragLeave={() => setDragging(false)}
                    onDrop={e => {
                      e.preventDefault()
                      setDragging(false)
                      addFiles([...e.dataTransfer.files])
                    }}
                    className={cn(
                      'border-border hover:border-accent/50 hover:bg-accent/5 flex w-full cursor-pointer flex-col items-center gap-2 rounded-xl border-2 border-dashed px-4 py-6 text-center transition-colors disabled:cursor-not-allowed disabled:opacity-60',
                      dragging && 'border-accent bg-accent/5',
                      FOCUS_RING
                    )}
                  >
                    <Upload aria-hidden className="text-accent h-6 w-6" />
                    <span className="text-foreground text-sm font-semibold">
                      {files.length
                        ? 'Add more'
                        : 'Drop, paste or choose files'}
                    </span>
                    <span className="text-muted text-xs">
                      Up to {SHORT_VIDEO_MAX_FILES} MP4/MOV clips and
                      JPEG/PNG/WebP photos,{' '}
                      {megabytes(SHORT_VIDEO_MAX_TOTAL_BYTES)} in all
                    </span>
                  </button>
                )}
                {generated && (
                  <button
                    type="button"
                    onClick={reset}
                    disabled={busy}
                    className={cn(
                      'text-muted hover:text-foreground inline-flex items-center gap-1 rounded text-xs font-medium',
                      FOCUS_RING
                    )}
                  >
                    <X aria-hidden className="h-3.5 w-3.5" /> Start over with
                    other files
                  </button>
                )}
                <input
                  ref={fileInput}
                  type="file"
                  multiple
                  accept="image/jpeg,image/png,image/webp,video/mp4,video/quicktime"
                  className="sr-only"
                  tabIndex={-1}
                  onChange={e => {
                    const list = [...(e.target.files ?? [])]
                    e.target.value = ''
                    addFiles(list)
                  }}
                />
                {fileError && (
                  <FormAlert className="mt-3">{fileError}</FormAlert>
                )}
                <div className="mt-4">
                  <label htmlFor="short-notes" className={LABEL}>
                    What should people know?{' '}
                    <span className="text-muted font-normal">(optional)</span>
                  </label>
                  <TextArea
                    id="short-notes"
                    value={notes}
                    onChange={e =>
                      setNotes(e.target.value.slice(0, UPLOAD_NOTES_MAX_CHARS))
                    }
                    rows={3}
                    maxRows={10}
                    placeholder="What it is, who is in it, the occasion… The AI only states what it can see or what you write here."
                  />
                </div>
                <MediaGoalField
                  id="short-goal"
                  goals={goals}
                  value={goalId}
                  onChange={setGoalId}
                />
                <SkillPicker
                  className="mt-3"
                  target={{ contentTypes: ['post', 'video'], platforms: selected }}
                  value={skillIds}
                  onChange={setSkillIds}
                  goalIds={goalId ? [goalId] : []}
                  disabled={analyzing}
                />
              </section>

              <section className="border-border bg-surface rounded-2xl border p-4 shadow-xs">
                <h2 className="text-foreground mb-1 flex items-center gap-2 text-sm font-semibold">
                  <Send aria-hidden className="text-accent h-4 w-4" />
                  2. Platforms and shape
                </h2>
                <p className="text-muted mb-3 text-xs">
                  Reels and Shorts are vertical. LinkedIn, X and Threads can be
                  square or wide.
                </p>
                <ul className="space-y-1.5">
                  {platforms.map(choice => {
                    const on = selected.includes(choice.id)
                    const options = aspectsFor(choice.id)
                    return (
                      <li
                        key={choice.id}
                        className={cn(
                          'border-border flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm',
                          on && 'border-accent/50 bg-accent/5'
                        )}
                      >
                        <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5">
                          <input
                            type="checkbox"
                            checked={on}
                            disabled={
                              analyzing || busy || Boolean(rewriting[choice.id])
                            }
                            onChange={() => togglePlatform(choice.id)}
                            className="accent-accent h-4 w-4"
                          />
                          <PlatformMark
                            platform={choice.id}
                            className="h-4 w-4 shrink-0"
                          />
                          <span className="text-foreground min-w-0 flex-1 truncate font-medium">
                            {choice.label}
                          </span>
                        </label>
                        {options.length > 1 ? (
                          <Select
                            aria-label={`${choice.label} shape`}
                            value={aspectOf(choice.id)}
                            disabled={!on || busy}
                            onChange={e =>
                              setAspects(prev => ({
                                ...prev,
                                [choice.id]: e.target.value as EditAspect
                              }))
                            }
                            wrapperClassName="w-24"
                            className="h-7 py-0 text-xs"
                          >
                            {options.map(a => (
                              <option key={a} value={a}>
                                {a}
                              </option>
                            ))}
                          </Select>
                        ) : (
                          <span className="text-muted text-[11px]">
                            {options[0]}
                          </span>
                        )}
                      </li>
                    )
                  })}
                </ul>
                <div className="mt-4 flex gap-2">
                  {analyzing ? (
                    <>
                      <Button disabled className="flex-1">
                        <Loader2 aria-hidden className="h-4 w-4 animate-spin" />
                        Watching your files…
                      </Button>
                      <Button variant="secondary" onClick={stopAnalyzing}>
                        Stop
                      </Button>
                    </>
                  ) : (
                    <Button
                      className="flex-1"
                      onClick={() => void analyze()}
                      disabled={!ready || selected.length === 0 || busy}
                    >
                      {generated ? (
                        <RefreshCw aria-hidden className="h-4 w-4" />
                      ) : (
                        <Sparkles aria-hidden className="h-4 w-4" />
                      )}
                      {generated ? 'Plan again' : 'Plan video with AI'}
                    </Button>
                  )}
                </div>
                {generated && !analyzing && (
                  <p className="text-muted mt-2 text-[11px]">
                    Plan again replaces the edit and every caption.
                  </p>
                )}
                {analyzeError && (
                  <FormAlert className="mt-3">{analyzeError}</FormAlert>
                )}
              </section>
            </div>

            <div className="flex min-w-0 flex-col gap-4">
              {!generated || !plan ? (
                <div className="border-border text-muted flex min-h-64 flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed p-8 text-center text-sm">
                  {analyzing ? (
                    <>
                      <Loader2
                        aria-hidden
                        className="text-accent h-6 w-6 animate-spin"
                      />
                      <p className="text-foreground font-medium">
                        Picking the moments and writing in {identityName}
                        &rsquo;s voice…
                      </p>
                      <p className="max-w-sm text-xs">
                        This takes up to a minute. You can leave this page:
                        the video keeps being planned, and it is here when you
                        come back.
                      </p>
                    </>
                  ) : (
                    <>
                      <Clapperboard
                        aria-hidden
                        className="text-accent h-6 w-6"
                      />
                      <p className="text-foreground font-medium">
                        Your video plan appears here
                      </p>
                      <p className="max-w-sm text-xs">
                        Add clips or photos, pick platforms and choose Plan
                        video with AI. You get the key moments with words on
                        screen, music and a caption for each platform, all
                        editable.
                      </p>
                    </>
                  )}
                </div>
              ) : (
                <>
                  <AnalysisCard analysis={generated.analysis} kind="video" />
                  <section className="border-border bg-surface rounded-2xl border p-4 shadow-xs">
                    <h2 className="text-foreground mb-3 flex items-center gap-2 text-sm font-semibold">
                      <Clapperboard
                        aria-hidden
                        className="text-accent h-4 w-4"
                      />
                      The video
                    </h2>
                    <ShortVideoEditor
                      plan={plan}
                      onChange={setPlan}
                      sourceUrls={sourceUrls}
                      aspects={previewAspects}
                      aspectLabel="Preview as"
                      customMusic={
                        music ? { name: music.fileName, url: music.url } : null
                      }
                      onCustomMusic={setMusic}
                      captionColors={captionColors}
                      disabled={busy}
                    />
                  </section>

                  {shownDrafts.map(draft => (
                    <PostEditor
                      key={`${draft.platform}-${generation}`}
                      draft={draft}
                      choice={choiceOf(draft.platform)}
                      kind="video"
                      warning={generated.warnings[draft.platform] ?? null}
                      problem={problems[draft.platform] ?? null}
                      disabled={analyzing || busy}
                      rewriting={rewriting[draft.platform] ?? null}
                      rewritten={null}
                      onRewrite={part => void rewrite(draft.platform, part)}
                      onUndo={() => {}}
                      onChange={next =>
                        setDrafts(prev => ({ ...prev, [draft.platform]: next }))
                      }
                    />
                  ))}

                  {shownDrafts.length > 0 && (
                    <section className="border-border bg-surface sticky bottom-3 z-10 rounded-2xl border p-4 shadow-md">
                      <h2 className="text-foreground mb-1 text-sm font-semibold">
                        3. Make the video{shownDrafts.length === 1 ? '' : 's'} (
                        {seconds1(length)})
                      </h2>
                      <p className="text-muted mb-3 text-xs">
                        Saves{' '}
                        {shownDrafts.length === 1
                          ? 'the post'
                          : `${shownDrafts.length} posts`}{' '}
                        as {shownDrafts.length === 1 ? 'a draft' : 'drafts'} and
                        makes{' '}
                        {shownDrafts.length === 1 ? 'its video' : 'each video'}{' '}
                        in its shape (
                        {selected
                          .map(id => `${choiceOf(id).label} ${aspectOf(id)}`)
                          .join(', ')}
                        ). Watch it on the post, change it if you like, then
                        approve and publish.
                      </p>
                      {submitError && (
                        <FormAlert className="mb-3">{submitError}</FormAlert>
                      )}
                      {planIssue && !submitError && (
                        <p className="mb-3 flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-300">
                          <AlertTriangle
                            aria-hidden
                            className="mt-0.5 h-3.5 w-3.5 shrink-0"
                          />
                          {planIssue}
                        </p>
                      )}
                      <Button
                        onClick={() => void submit()}
                        loading={busy}
                        disabled={
                          busy ||
                          analyzing ||
                          Boolean(planIssue) ||
                          Object.keys(rewriting).length > 0 ||
                          shownDrafts.some(d => !captionOf(d))
                        }
                      >
                        {!busy && (
                          <Clapperboard aria-hidden className="h-4 w-4" />
                        )}
                        Save and make video
                      </Button>
                    </section>
                  )}
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

function Results({
  results,
  platforms,
  onAnother
}: {
  results: CreatedShortVideoPost[]
  platforms: PlatformChoice[]
  onAnother: () => void
}) {
  return (
    <section className="border-border bg-surface mx-auto max-w-2xl rounded-2xl border p-5 shadow-xs">
      <h2 className="text-foreground mb-1 flex items-center gap-2 text-base font-semibold">
        <CheckCircle2
          aria-hidden
          className="h-5 w-5 text-emerald-600 dark:text-emerald-400"
        />
        Your posts are saved
      </h2>
      <p className="text-muted mb-4 text-sm">
        The videos are being made, usually in a minute or two. Open a post to
        watch its video, change it, then approve and publish.
      </p>
      <ul className="divide-border divide-y">
        {results.map(r => (
          <li
            key={r.draftId}
            className="flex flex-wrap items-center gap-3 py-3"
          >
            <PlatformMark platform={r.platform} className="h-5 w-5 shrink-0" />
            <div className="min-w-0 flex-1">
              <p className="text-foreground text-sm font-medium">
                {platforms.find(p => p.id === r.platform)?.label ?? r.platform}
              </p>
              <p
                className={cn(
                  'text-xs',
                  r.videoError
                    ? 'text-rose-700 dark:text-rose-300'
                    : 'text-muted'
                )}
              >
                {r.videoError ?? 'Draft saved · video being made'}
              </p>
            </div>
            <Link
              href={`/posts/${r.draftId}`}
              className={buttonClassName({ variant: 'secondary', size: 'sm' })}
            >
              Open post
            </Link>
          </li>
        ))}
      </ul>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button onClick={onAnother}>
          <Upload aria-hidden className="h-4 w-4" />
          Make another
        </Button>
        <Link
          href="/posts"
          className={buttonClassName({ variant: 'secondary' })}
        >
          All posts
        </Link>
      </div>
    </section>
  )
}
