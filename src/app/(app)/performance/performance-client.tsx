'use client'

import { Button, buttonClassName } from '@/components/button'
import { PageHeader } from '@/components/page-header'
import { PlatformMark } from '@/components/platform-mark'
import { PostResultsForm, ResultsLine, resultsSummary } from '@/components/post-results'
import { markDataChanged } from '@/components/refresh-on-back'
import { showToast } from '@/components/toast-notification'
import { EmptyState } from '@/components/ui/empty-state'
import { FilterChips } from '@/components/ui/filter-chips'
import { SectionCard } from '@/components/ui/section-card'
import { StatTile } from '@/components/ui/stat-tile'
import { StatusChip } from '@/components/ui/status-chip'
import { TimeAgo } from '@/components/ui/time-ago'
import { FOCUS_RING } from '@/components/ui/tone'
import { cn } from '@/lib/cn'
import { formatAbsoluteDate } from '@/lib/format-date'
import { useHasMounted } from '@/lib/hooks/use-has-mounted'
import { compactNumber, round } from '@/lib/performance/numbers'
import { MoreLikeThisForm, type FormatOption } from './more-like-this'
import type { PlatformId } from '@/lib/platforms'
import type { PostResults } from '@/lib/performance/store'
import {
  LESSON_KIND_LABELS,
  type BucketStat,
  type LessonDirection,
  type LessonKind,
  type PerformanceStats,
  type PerformanceStatus,
  type PerformanceTier
} from '@/lib/performance/types'
import { PUBLISHED_PATH } from '@/lib/published-content'
import {
  BarChart3,
  Clock,
  DownloadCloud,
  Lightbulb,
  ListOrdered,
  RefreshCw,
  Send,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
  TrendingUp
} from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useId, useState } from 'react'
import { fetchResultsNow, learnAgain, setLessonFollowed } from './actions'

export type PostView = {
  id: string
  hook: string
  postType: 'text' | 'image' | 'carousel' | 'video'
  postedAt: string
  /** Against the platform's usual; null while its results settle. */
  relative: number | null
  tier: PerformanceTier | null
  results: PostResults | null
}

export type LessonView = {
  id: string
  kind: LessonKind
  direction: LessonDirection
  lesson: string
  why: string
  off: boolean
  evidence: Array<{ id: string; hook: string }>
}

export type PlatformView = {
  platform: PlatformId
  label: string
  status: PerformanceStatus | null
  error: string | null
  learnedAt: string | null
  summary: string | null
  stats: PerformanceStats | null
  lessons: LessonView[]
  ranked: PostView[]
  settling: PostView[]
  unmeasured: Array<{ id: string; hook: string; postedAt: string; results: PostResults | null }>
  /** Posts with results still needed before anything can be learned. */
  toLearn: number
  /** When this platform's posts do best (src/lib/performance/timing.ts); null until clear. */
  bestTime: BestTimeView | null
}

export type BestTimeView = {
  /** "Tuesdays or Thursdays around 9 PM". */
  text: string
  /** "Evening posts did 1.8× the usual (4 posts)." */
  basis: string
  timeZone: string
}

const POST_TYPE_LABELS: Record<PostView['postType'], string> = {
  text: 'Text',
  image: 'Image',
  carousel: 'Carousel',
  video: 'Video'
}

export function PerformanceClient({
  accountId,
  identityName,
  platforms,
  canFetch,
  automaticError,
  minPosts,
  formats
}: {
  accountId: string
  identityName: string
  platforms: PlatformView[]
  canFetch: boolean
  automaticError: string | null
  minPosts: number
  /** The formats the identity writes for: where "More like this" can go. */
  formats: FormatOption[]
}) {
  const router = useRouter()
  const [picked, setPicked] = useState<PlatformId | null>(null)
  const [busy, setBusy] = useState<'fetch' | 'learn' | null>(null)
  const current = platforms.find(p => p.platform === picked) ?? platforms[0] ?? null

  const done = () => {
    markDataChanged()
    router.refresh()
  }

  const fetchNow = async () => {
    setBusy('fetch')
    const res = await fetchResultsNow(accountId)
    setBusy(null)
    if (!res.success) {
      showToast({ type: 'error', title: 'Could not read the results', message: res.error })
      return
    }
    showToast({
      type: res.refused > 0 && res.saved === 0 ? 'info' : 'success',
      title:
        res.checked === 0
          ? 'Results are up to date'
          : res.saved > 0
            ? `Read the results of ${res.saved} post${res.saved === 1 ? '' : 's'}`
            : 'No new results',
      message:
        res.refused > 0
          ? 'Buffer did not share some results: see the note at the top of the page.'
          : res.checked === 0
            ? 'Posts are read once a day, from about 12 hours after they go out until about a month later.'
            : undefined
    })
    done()
  }

  const learn = async () => {
    setBusy('learn')
    const res = await learnAgain(accountId, current?.platform ?? null)
    setBusy(null)
    if (!res.success) {
      showToast({ type: 'error', title: 'Could not learn from the results', message: res.error })
      return
    }
    showToast({
      type: res.note ? 'info' : 'success',
      title: res.note ? 'Nothing to learn yet' : `${res.lessons} lesson${res.lessons === 1 ? '' : 's'} learned`,
      message: res.note ?? undefined
    })
    done()
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader
        title="Performance"
        description={`What the results of ${identityName}'s published posts say about its audience`}
        wrapActions
        actions={
          platforms.length > 0 && (
            <>
              {canFetch && (
                <Button size="sm" variant="secondary" loading={busy === 'fetch'} disabled={busy !== null} onClick={fetchNow}>
                  {busy !== 'fetch' && <DownloadCloud aria-hidden className="h-3.5 w-3.5" />}
                  Fetch results
                </Button>
              )}
              <Button size="sm" variant="secondary" loading={busy === 'learn'} disabled={busy !== null} onClick={learn}>
                {busy !== 'learn' && <RefreshCw aria-hidden className="h-3.5 w-3.5" />}
                Learn again
              </Button>
            </>
          )
        }
      />
      <div className="clear-help-button relative min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
        <div className="mx-auto max-w-5xl space-y-4">
          {platforms.length === 0 || !current ? (
            <EmptyState
              icon={TrendingUp}
              title="Nothing published yet"
              description={`Once posts are published or marked as posted, add their results (or let Buffer read them) and this page shows what works with ${identityName}'s audience. New ideas and posts then follow what it learns.`}
              action={
                <Link href="/posts" className={buttonClassName({ variant: 'secondary', size: 'sm' })}>
                  Social Media Posts
                </Link>
              }
            />
          ) : (
            <>
              {automaticError && (
                <p className="border-border bg-surface text-muted rounded-xl border px-4 py-3 text-sm">
                  {automaticError}
                </p>
              )}
              {platforms.length > 1 && (
                <FilterChips
                  label="Show one platform"
                  options={platforms.map(p => ({
                    value: p.platform,
                    label: (
                      <span className="flex items-center gap-1.5">
                        <PlatformMark platform={p.platform} className="h-3.5 w-3.5" />
                        {p.label}
                      </span>
                    ),
                    count: p.ranked.length + p.settling.length + p.unmeasured.length
                  }))}
                  value={current.platform}
                  onChange={setPicked}
                />
              )}
              <PlatformPanel
                key={current.platform}
                accountId={accountId}
                view={current}
                minPosts={minPosts}
                formats={formats}
              />
            </>
          )}
        </div>
      </div>
    </div>
  )
}

function PlatformPanel({
  accountId,
  view,
  minPosts,
  formats
}: {
  accountId: string
  view: PlatformView
  minPosts: number
  formats: FormatOption[]
}) {
  const followed = view.lessons.filter(l => !l.off)
  const off = view.lessons.filter(l => l.off)
  const best = view.ranked[0]
  const stats = view.stats
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile
          label="Posts with results"
          value={view.ranked.length}
          hint={
            [
              view.settling.length > 0 ? `${view.settling.length} still settling` : null,
              view.unmeasured.length > 0 ? `${view.unmeasured.length} waiting for results` : null
            ]
              .filter(Boolean)
              .join(' · ') || `on ${view.label}`
          }
          icon={ListOrdered}
        />
        <StatTile
          label="Usual result"
          value={
            stats?.medianRate != null
              ? `${round(stats.medianRate, stats.medianRate >= 1 ? 1 : 2)}%`
              : stats?.medianInteractions != null
                ? compactNumber(stats.medianInteractions)
                : '—'
          }
          hint={stats?.medianRate != null ? 'engagement rate, median post' : 'interactions, median post'}
          icon={BarChart3}
        />
        <StatTile
          label="Best post"
          value={best?.relative != null ? `${best.relative}×` : '—'}
          hint="the usual result"
          icon={TrendingUp}
          tone={best?.tier === 'top' ? 'success' : 'neutral'}
        />
        <StatTile
          label="Lessons followed"
          value={followed.length}
          hint="in new ideas and posts"
          icon={Lightbulb}
          tone={followed.length > 0 ? 'success' : 'neutral'}
        />
      </div>

      <StatusNote view={view} minPosts={minPosts} />

      <LessonsCard accountId={accountId} platform={view.platform} followed={followed} off={off} />

      {stats && <ComparisonsCard stats={stats} bestTime={view.bestTime} />}

      <PostsCard accountId={accountId} view={view} formats={formats} />
    </div>
  )
}

function StatusNote({ view, minPosts }: { view: PlatformView; minPosts: number }) {
  const mounted = useHasMounted()
  let text: string
  let tone: 'neutral' | 'danger' | 'success' = 'neutral'
  if (view.status === 'failed' && view.error) {
    text = `The last attempt to learn failed: ${view.error} The lessons below are from before.`
    tone = 'danger'
  } else if (view.toLearn > 0) {
    text = `Add results for ${view.toLearn} more ${view.label} post${view.toLearn === 1 ? '' : 's'} (posted at least two days ago) to learn what works. Lessons need at least ${minPosts}.`
  } else if (view.status === 'ready' && view.summary) {
    text = view.summary
    tone = 'success'
  } else if (view.status === 'not_enough') {
    text = 'The results are too even so far to tell what sets posts apart. Lessons appear once some posts do clearly better, and some clearly worse, than the usual.'
  } else {
    text = 'Lessons are drawn from these results within the hour, or click Learn again.'
  }
  return (
    <div
      className={cn(
        'rounded-xl border px-4 py-3 text-sm',
        tone === 'danger'
          ? 'border-rose-300 bg-rose-50 text-rose-900 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-100'
          : 'border-border bg-surface text-foreground'
      )}
    >
      <p>{text}</p>
      {view.learnedAt && mounted && (
        <p className="text-muted mt-1 text-xs">
          <TimeAgo value={view.learnedAt} prefix="Learned " />
        </p>
      )}
    </div>
  )
}

function LessonsCard({
  accountId,
  platform,
  followed,
  off
}: {
  accountId: string
  platform: PlatformId
  followed: LessonView[]
  off: LessonView[]
}) {
  const router = useRouter()
  const [busyId, setBusyId] = useState<string | null>(null)
  const toggle = async (lesson: LessonView) => {
    setBusyId(lesson.id)
    const res = await setLessonFollowed(accountId, platform, lesson.id, lesson.off)
    setBusyId(null)
    if (!res.success) {
      showToast({ type: 'error', title: 'Could not change the lesson', message: res.error })
      return
    }
    markDataChanged()
    router.refresh()
  }
  const groups: Array<{ direction: LessonDirection; title: string; icon: typeof ThumbsUp }> = [
    { direction: 'do', title: 'Do more of this', icon: ThumbsUp },
    { direction: 'avoid', title: 'Do less of this', icon: ThumbsDown }
  ]
  return (
    <SectionCard
      title="What works"
      icon={Lightbulb}
      description="Drawn from the posts that did clearly better and clearly worse than the usual. New ideas and posts for this platform follow them, after your own preferences. Turn off any that do not fit."
    >
      {followed.length === 0 ? (
        <p className="text-muted pb-4 text-sm">No lessons yet.</p>
      ) : (
        <div className="grid gap-4 pb-4 md:grid-cols-2">
          {groups.map(group => {
            const items = followed.filter(l => l.direction === group.direction)
            if (items.length === 0) return null
            return (
              <div key={group.direction} className="space-y-2">
                <h3 className="text-foreground flex items-center gap-1.5 text-xs font-semibold tracking-wide uppercase">
                  <group.icon aria-hidden className="text-muted h-3.5 w-3.5" />
                  {group.title}
                </h3>
                <ul className="space-y-2">
                  {items.map(lesson => (
                    <li key={lesson.id} className="border-border bg-background rounded-xl border p-3">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <StatusChip tone="neutral" size="xs">
                            {LESSON_KIND_LABELS[lesson.kind]}
                          </StatusChip>
                          <p className="text-foreground mt-1.5 text-sm font-medium">{lesson.lesson}</p>
                          {lesson.why && <p className="text-muted mt-1 text-xs">{lesson.why}</p>}
                        </div>
                        <Button
                          size="sm"
                          variant="secondary"
                          className="shrink-0"
                          loading={busyId === lesson.id}
                          disabled={busyId !== null}
                          onClick={() => toggle(lesson)}
                        >
                          Turn off
                        </Button>
                      </div>
                      {lesson.evidence.length > 0 && (
                        <ul className="mt-2 space-y-0.5">
                          {lesson.evidence.slice(0, 4).map(post => (
                            <li key={post.id} className="truncate text-xs">
                              <Link
                                href={`/posts/${post.id}`}
                                className={cn('text-muted hover:text-foreground rounded underline-offset-2 hover:underline', FOCUS_RING)}
                              >
                                {post.hook || 'Untitled post'}
                              </Link>
                            </li>
                          ))}
                        </ul>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )
          })}
        </div>
      )}
      {off.length > 0 && (
        <details className="border-border border-t py-3">
          <summary className="text-muted cursor-pointer text-xs font-medium">
            Turned off ({off.length})
          </summary>
          <ul className="mt-2 space-y-2">
            {off.map(lesson => (
              <li key={lesson.id} className="flex items-center justify-between gap-3 text-sm">
                <span className="text-muted min-w-0">{lesson.lesson}</span>
                <Button
                  size="sm"
                  variant="secondary"
                  className="shrink-0"
                  loading={busyId === lesson.id}
                  disabled={busyId !== null}
                  onClick={() => toggle(lesson)}
                >
                  Turn on
                </Button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </SectionCard>
  )
}

const DIMENSIONS: Array<{ key: keyof Pick<PerformanceStats, 'byType' | 'byLength' | 'byOpening' | 'byWeekday' | 'byTime'>; title: string }> = [
  { key: 'byType', title: 'Post type' },
  { key: 'byLength', title: 'Length' },
  { key: 'byOpening', title: 'Opening' },
  { key: 'byWeekday', title: 'Day posted' },
  { key: 'byTime', title: 'Time posted' }
]

function ComparisonsCard({ stats, bestTime }: { stats: PerformanceStats; bestTime: BestTimeView | null }) {
  const shown = DIMENSIONS.filter(d => stats[d.key].length > 0)
  return (
    <SectionCard
      title="Compared with the usual"
      icon={BarChart3}
      description={`Each group's median post against this platform's median post (1×), measured in code over ${stats.postsWithResults} posts with results. Groups of one post are left out.`}
      footer={
        shown.length > 0 && (
          <div className="text-muted flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5 text-xs sm:px-5">
            <span className="flex items-center gap-1.5">
              <span aria-hidden className="bg-perf-better h-2.5 w-2.5 rounded-sm" />
              Better than usual
            </span>
            <span className="flex items-center gap-1.5">
              <span aria-hidden className="bg-perf-worse h-2.5 w-2.5 rounded-sm" />
              Worse than usual
            </span>
          </div>
        )
      }
    >
      {bestTime && (
        <div className="border-border bg-surface mb-4 flex items-start gap-3 rounded-xl border px-3.5 py-3">
          <Clock aria-hidden className="text-brand-strong mt-0.5 h-4 w-4 shrink-0" />
          <div className="min-w-0">
            <p className="text-foreground text-sm font-medium">Best time to post: {bestTime.text}</p>
            <p className="text-muted mt-0.5 text-xs">
              {bestTime.basis} Times are in {bestTime.timeZone}. Schedule offers this time for new posts.
            </p>
          </div>
        </div>
      )}
      {shown.length === 0 ? (
        <p className="text-muted pb-4 text-sm">
          Comparisons appear once at least two groups (two post types, say) have two or more posts each.
        </p>
      ) : (
        <div className="grid gap-x-8 gap-y-5 pb-4 md:grid-cols-2">
          {shown.map(d => (
            <DivergingList key={d.key} title={d.title} buckets={stats[d.key]} />
          ))}
        </div>
      )}
    </SectionCard>
  )
}

/** Half the bar's track covers this many doublings (4× or a quarter). */
const TRACK_DOUBLINGS = 2

/**
 * Groups as diverging bars from the usual (1×): right and blue when better,
 * left and red when worse, on a log scale so 2× and ½× are the same length.
 * The figure beside each bar says the same in words, so colour is never the
 * only cue, and the list doubles as its own table.
 */
function DivergingList({ title, buckets }: { title: string; buckets: BucketStat[] }) {
  const headingId = useId()
  return (
    <div>
      <h3 id={headingId} className="text-foreground mb-2 text-xs font-semibold tracking-wide uppercase">
        {title}
      </h3>
      <ul aria-labelledby={headingId} className="space-y-1.5">
        {buckets.map(b => {
          const doublings = Math.log2(Math.max(b.lift, 0.01))
          const half = Math.min(Math.abs(doublings) / TRACK_DOUBLINGS, 1) * 50
          const better = b.lift >= 1
          const words = `${b.label}: ${b.lift}× the usual, from ${b.posts} posts`
          return (
            <li key={b.key} title={words} className="grid grid-cols-[minmax(0,7.5rem)_1fr_4.5rem] items-center gap-2 text-xs sm:grid-cols-[minmax(0,9rem)_1fr_5rem]">
              <span className="text-foreground truncate">{b.label}</span>
              <span aria-hidden className="relative h-2.5">
                <span className="bg-border absolute inset-y-[-3px] left-1/2 w-px" />
                {half > 0.5 && (
                  <span
                    className={cn(
                      'absolute inset-y-0',
                      better ? 'bg-perf-better left-1/2 rounded-r' : 'bg-perf-worse right-1/2 rounded-l'
                    )}
                    style={{ width: `${half}%` }}
                  />
                )}
              </span>
              <span className="text-foreground text-right tabular-nums">
                {b.lift}×<span className="text-muted"> · {b.posts}</span>
                <span className="sr-only">: {words}</span>
              </span>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function PostsCard({
  accountId,
  view,
  formats
}: {
  accountId: string
  view: PlatformView
  formats: FormatOption[]
}) {
  return (
    <SectionCard
      title="Posts"
      icon={Send}
      description="Best first, each against the usual result here. Results are compared two days after a post goes out."
      flush
    >
      {view.ranked.length + view.settling.length + view.unmeasured.length === 0 ? (
        <div className="px-4 pb-4 sm:px-5">
          <p className="text-muted text-sm">Nothing published on {view.label} yet.</p>
        </div>
      ) : (
        <ul className="divide-border border-border mt-3 divide-y border-t">
          {view.ranked.map((post, i) => (
            <PostRow
              key={post.id}
              accountId={accountId}
              post={post}
              rank={i + 1}
              platform={view.platform}
              formats={formats}
            />
          ))}
          {view.settling.map(post => (
            <PostRow key={post.id} accountId={accountId} post={post} note="Still settling" />
          ))}
          {view.unmeasured.map(post => (
            <PostRow
              key={post.id}
              accountId={accountId}
              post={{ ...post, postType: null, relative: null, tier: null }}
              note="No results yet"
            />
          ))}
        </ul>
      )}
      {view.unmeasured.length > 0 && (
        <div className="border-border text-muted border-t px-4 py-3 text-xs sm:px-5">
          Results can also be added from{' '}
          <Link href={PUBLISHED_PATH} className={cn('text-foreground rounded underline underline-offset-2', FOCUS_RING)}>
            Published Content
          </Link>
          .
        </div>
      )}
    </SectionCard>
  )
}

function PostRow({
  accountId,
  post,
  rank,
  note,
  platform,
  formats
}: {
  accountId: string
  post: Omit<PostView, 'postType'> & { postType: PostView['postType'] | null }
  rank?: number
  note?: string
  /** With formats: offers "More like this" when the post did better than usual. */
  platform?: PlatformId
  formats?: FormatOption[]
}) {
  const mounted = useHasMounted()
  const [open, setOpen] = useState<'results' | 'more' | null>(null)
  const formId = useId()
  const moreId = useId()
  const canRepeat = post.tier === 'top' && !!platform && !!formats && formats.length > 0
  return (
    <li className="px-4 py-3 sm:px-5">
      <div className="flex items-center gap-3">
        <span aria-hidden className="text-muted w-6 shrink-0 text-right text-xs tabular-nums">
          {rank}
        </span>
        <div className="min-w-0 flex-1">
          <Link
            href={`/posts/${post.id}`}
            className={cn('text-foreground hover:text-brand-strong block truncate rounded text-sm font-medium', FOCUS_RING)}
          >
            {post.hook || 'Untitled post'}
          </Link>
          <p className="text-muted mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs">
            {post.tier === 'top' && <StatusChip tone="success" size="xs">Better than usual</StatusChip>}
            {post.tier === 'bottom' && <StatusChip tone="danger" size="xs">Below usual</StatusChip>}
            {post.relative !== null && <span className="text-foreground tabular-nums">{post.relative}× the usual</span>}
            {note && <span>{note}</span>}
            {post.postType && (
              <>
                <span aria-hidden>·</span>
                <span>{POST_TYPE_LABELS[post.postType]}</span>
              </>
            )}
            {mounted && (
              <>
                <span aria-hidden>·</span>
                <time dateTime={post.postedAt}>{formatAbsoluteDate(post.postedAt)}</time>
              </>
            )}
          </p>
          {post.results && <ResultsLine results={post.results} className="mt-0.5 block" />}
        </div>
        {canRepeat && (
          <button
            type="button"
            aria-expanded={open === 'more'}
            aria-controls={moreId}
            onClick={() => setOpen(o => (o === 'more' ? null : 'more'))}
            className={buttonClassName({ variant: 'secondary', size: 'sm', className: cn('shrink-0', FOCUS_RING) })}
          >
            <Sparkles aria-hidden className="h-3.5 w-3.5" />
            <span className="max-sm:sr-only">More like this</span>
          </button>
        )}
        <button
          type="button"
          aria-expanded={open === 'results'}
          aria-controls={formId}
          onClick={() => setOpen(o => (o === 'results' ? null : 'results'))}
          className={buttonClassName({ variant: 'secondary', size: 'sm', className: cn('shrink-0', FOCUS_RING) })}
        >
          <BarChart3 aria-hidden className="h-3.5 w-3.5" />
          <span className="max-sm:sr-only">{post.results && resultsSummary(post.results.values) ? 'Edit results' : 'Add results'}</span>
        </button>
      </div>
      {open === 'results' && (
        <div id={formId} className="border-border mt-3 border-t pt-3 sm:ml-9">
          <PostResultsForm
            accountId={accountId}
            postId={post.id}
            results={post.results}
            onDone={() => setOpen(null)}
          />
        </div>
      )}
      {open === 'more' && canRepeat && (
        <div id={moreId} className="border-border mt-3 border-t pt-3 sm:ml-9">
          <MoreLikeThisForm
            accountId={accountId}
            postId={post.id}
            platform={platform!}
            formats={formats!}
            onDone={() => setOpen(null)}
          />
        </div>
      )}
    </li>
  )
}
