'use client'

import { Button, buttonClassName } from '@/components/button'
import { markDataChanged } from '@/components/refresh-on-back'
import {
  BLOG_CANCELLED_ERROR,
  BLOG_GENERATION_STAGES,
  BLOG_LENGTH_SPECS,
  BLOG_STAGE_LABELS,
  BLOG_STYLE_LABELS,
  isBlogCancelled,
  type BlogBrief,
  type BlogGenerationStage,
  type BlogGenerationStatus
} from '@/lib/blogs/types'
import { cn } from '@/lib/cn'
import { useHasMounted } from '@/lib/hooks/use-has-mounted'
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  Circle,
  Loader2,
  Plus,
  RotateCcw,
  Square
} from 'lucide-react'
import Link from 'next/link'
import { useEffect, useState, useTransition } from 'react'
import {
  cancelBlogGeneration,
  fetchBlogStatus,
  retryBlogGeneration
} from '../actions'

/** How often the page asks where a generation stands. */
const POLL_MS = 3000

type Progress = {
  status: BlogGenerationStatus
  stage: BlogGenerationStage | null
  error: string | null
  stale: boolean
}

/**
 * A blog being written: its stages as they pass, the time so far, and once
 * it is done, `onReady`. A failed or stopped generation can be tried again
 * from here.
 */
export function BlogProgress({
  blogId,
  brief,
  initial,
  startedAt,
  onReady,
  onDismiss,
  onCancelled,
  onRetried,
  compact = false,
  sourcesReused = false
}: {
  blogId: string
  brief: BlogBrief
  initial: Progress
  startedAt: string | null
  onReady: () => void
  /**
   * For a regeneration of a blog that has text: leave a failed or stopped
   * run and go back to the text as it was.
   */
  onDismiss?: () => void
  /** Called once the user stops a running generation. */
  onCancelled?: () => void
  /** Called once the user starts a stopped/failed generation again. */
  onRetried?: () => void
  /** Inside the editor's column rather than alone on the page. */
  compact?: boolean
  /** A regeneration writing from the sources it found before: no research. */
  sourcesReused?: boolean
}) {
  const [progress, setProgress] = useState<Progress>(initial)
  const [since, setSince] = useState(startedAt)
  const [stoppedStage, setStoppedStage] = useState<BlogGenerationStage | null>(
    null
  )
  const [retryError, setRetryError] = useState<string | null>(null)
  const [cancelError, setCancelError] = useState<string | null>(null)
  const [retrying, startRetry] = useTransition()
  const [cancelling, startCancel] = useTransition()
  const running = progress.status === 'generating' && !progress.stale
  const cancelled =
    progress.status === 'failed' && isBlogCancelled(progress.error)

  useEffect(() => {
    if (!running) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      const result = await fetchBlogStatus(blogId).catch(() => null)
      if (cancelled) return
      if (result?.success) {
        const next = {
          status: result.status,
          stage: result.stage,
          error: result.error,
          stale: result.stale
        }
        setProgress(next)
        if (next.status === 'ready') {
          onReady()
          return
        }
        if (next.status !== 'generating' || next.stale) return
      }
      timer = setTimeout(poll, POLL_MS)
    }
    timer = setTimeout(poll, POLL_MS)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [running, blogId, onReady])

  const retry = () =>
    startRetry(async () => {
      setRetryError(null)
      setCancelError(null)
      setStoppedStage(null)
      const result = await retryBlogGeneration(blogId)
      if (!result.success) {
        setRetryError(result.error)
        return
      }
      markDataChanged()
      setSince(new Date().toISOString())
      setProgress({
        status: 'generating',
        stage: null,
        error: null,
        stale: false
      })
      onRetried?.()
    })

  const cancel = () =>
    startCancel(async () => {
      setCancelError(null)
      const result = await cancelBlogGeneration(blogId)
      if (!result.success) {
        setCancelError(result.error)
        const latest = await fetchBlogStatus(blogId).catch(() => null)
        if (latest?.success && latest.status === 'ready') {
          onReady()
        }
        return
      }
      markDataChanged()
      setStoppedStage(progress.stage)
      setProgress({
        status: 'failed',
        stage: null,
        error: BLOG_CANCELLED_ERROR,
        stale: false
      })
      onCancelled?.()
    })

  // Without web research, the research stage reads the author's links.
  const readsLinksOnly =
    !brief.research && (brief.referenceLinks?.length ?? 0) > 0
  const label = (stage: BlogGenerationStage) =>
    stage === 'research' && readsLinksOnly
      ? 'Reading your reference links'
      : BLOG_STAGE_LABELS[stage]
  const skipped = (stage: BlogGenerationStage) =>
    (stage === 'research' &&
      (sourcesReused || (!brief.research && !readsLinksOnly))) ||
    (stage === 'knowledge' && (sourcesReused || !brief.knowledge))
  const current = progress.stage
    ? BLOG_GENERATION_STAGES.indexOf(progress.stage)
    : -1

  return (
    <div className={compact ? '' : 'mx-auto max-w-xl py-10'}>
      <div className="border-border bg-surface rounded-2xl border p-6 shadow-xs">
        {running ? (
          <>
            <h2 className="text-foreground text-base font-semibold">
              {compact
                ? 'Writing a new version'
                : `Writing your ${brief.topic ? `piece on “${brief.topic}”` : 'blog'}`}
            </h2>
            <p className="text-muted mt-1 text-sm">
              This usually takes 1-3 minutes. You can leave this page; the blog
              keeps generating.
            </p>
            <ol className="mt-5 space-y-3" aria-live="polite">
              {BLOG_GENERATION_STAGES.map((stage, index) => {
                const state = skipped(stage)
                  ? 'skipped'
                  : index < current
                    ? 'done'
                    : index === current
                      ? 'current'
                      : 'waiting'
                return (
                  <li key={stage} className="flex items-center gap-3 text-sm">
                    {state === 'done' && (
                      <Check aria-hidden className="h-4 w-4 text-emerald-600" />
                    )}
                    {state === 'current' && (
                      <Loader2
                        aria-hidden
                        className="text-brand h-4 w-4 animate-spin"
                      />
                    )}
                    {(state === 'waiting' || state === 'skipped') && (
                      <Circle aria-hidden className="text-border h-4 w-4" />
                    )}
                    <span
                      className={cn(
                        state === 'current'
                          ? 'text-foreground font-medium'
                          : 'text-muted',
                        state === 'skipped' && 'line-through'
                      )}
                    >
                      {label(stage)}
                      {state === 'skipped'
                        ? sourcesReused
                          ? ' (reused)'
                          : ' (off)'
                        : ''}
                    </span>
                  </li>
                )
              })}
            </ol>
            {cancelError && (
              <p
                role="alert"
                className="mt-4 text-sm text-rose-700 dark:text-rose-400"
              >
                {cancelError}
              </p>
            )}
            <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
              <Elapsed since={since} />
              <Button
                variant="secondary"
                size="sm"
                onClick={cancel}
                loading={cancelling}
              >
                <Square aria-hidden className="h-3.5 w-3.5" />
                {cancelling ? 'Stopping…' : 'Cancel generation'}
              </Button>
            </div>
          </>
        ) : (
          <>
            <div className="flex items-start gap-3.5">
              <span
                className={cn(
                  'flex h-10 w-10 shrink-0 items-center justify-center rounded-xl',
                  cancelled || progress.stale
                    ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400'
                    : 'bg-rose-500/10 text-rose-600 dark:text-rose-400'
                )}
              >
                {cancelled ? (
                  <Square aria-hidden className="h-4 w-4" />
                ) : (
                  <AlertTriangle aria-hidden className="h-5 w-5" />
                )}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-foreground text-base font-semibold">
                    {progress.stale
                      ? 'Generation interrupted'
                      : cancelled
                        ? 'Generation stopped'
                        : 'Could not write this blog'}
                  </h2>
                  <span
                    className={cn(
                      'inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-semibold',
                      cancelled || progress.stale
                        ? 'bg-amber-500/15 text-amber-700 dark:text-amber-400'
                        : 'bg-rose-500/15 text-rose-700 dark:text-rose-400'
                    )}
                  >
                    {cancelled || progress.stale ? 'Stopped' : 'Failed'}
                  </span>
                </div>
                <p className="text-muted mt-1 text-sm leading-relaxed">
                  {progress.stale
                    ? 'The server stopped before it finished. Nothing was lost; you can start it again.'
                    : cancelled
                      ? 'You stopped the run before it finished. Any research completed so far is kept if you try again.'
                      : progress.error ||
                        'Something went wrong while writing it.'}
                </p>
              </div>
            </div>

            {!compact && (
              <div className="border-border bg-background/60 text-muted mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border px-3.5 py-2.5 text-xs">
                <span className="text-foreground font-medium">
                  {BLOG_STYLE_LABELS[brief.style]}
                </span>
                <span aria-hidden>·</span>
                <span>
                  {BLOG_LENGTH_SPECS[brief.length].label} (~
                  {BLOG_LENGTH_SPECS[brief.length].words.toLocaleString(
                    'en-US'
                  )}{' '}
                  words)
                </span>
                {brief.primaryKeyword && (
                  <>
                    <span aria-hidden>·</span>
                    <span className="truncate">
                      Keyword: {brief.primaryKeyword}
                    </span>
                  </>
                )}
                {stoppedStage && (
                  <>
                    <span aria-hidden>·</span>
                    <span>Stopped at: {label(stoppedStage)}</span>
                  </>
                )}
              </div>
            )}

            {retryError && (
              <p
                role="alert"
                className="mt-4 text-sm text-rose-700 dark:text-rose-400"
              >
                {retryError}
              </p>
            )}

            <div className="border-border mt-5 flex flex-wrap items-center justify-between gap-2 border-t pt-4">
              {!onDismiss ? (
                <Link
                  href="/blogs/new"
                  className="text-muted hover:text-foreground inline-flex items-center gap-1.5 text-xs font-medium transition-colors"
                >
                  <Plus aria-hidden className="h-3.5 w-3.5" />
                  New blog
                </Link>
              ) : (
                <div />
              )}
              <div className="flex flex-wrap items-center justify-end gap-2">
                {onDismiss ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={onDismiss}
                    disabled={retrying}
                  >
                    Back to the current version
                  </Button>
                ) : (
                  <Link
                    href="/blogs"
                    className={buttonClassName({
                      variant: 'secondary',
                      size: 'sm'
                    })}
                  >
                    <ArrowLeft aria-hidden className="h-3.5 w-3.5" />
                    Back to blogs
                  </Link>
                )}
                <Button size="sm" onClick={retry} loading={retrying}>
                  <RotateCcw aria-hidden className="h-3.5 w-3.5" />
                  Try again
                </Button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

function Elapsed({ since }: { since: string | null }) {
  const mounted = useHasMounted()
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  if (!mounted || !since) return null
  const seconds = Math.max(
    0,
    Math.floor((now - new Date(since).getTime()) / 1000)
  )
  return (
    <p className="text-muted text-xs tabular-nums">
      {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')} so far
    </p>
  )
}
