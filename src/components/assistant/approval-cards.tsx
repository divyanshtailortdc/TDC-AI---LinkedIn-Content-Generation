'use client'

import { ASSISTANT_NAME } from '@/lib/assistant/name'
import {
  assistantPostsPreview,
  type PreviewItem
} from '@/app/(app)/assistant-actions'
import { Button } from '@/components/button'
import { PlatformMark } from '@/components/platform-mark'
import { FIELD_CLASS, TextArea } from '@/components/ui/field'
import { StatusChip } from '@/components/ui/status-chip'
import { FOCUS_RING, TONES } from '@/components/ui/tone'
import {
  encodeApprovalChoices,
  encodeRewriteChoice,
  MAX_REWRITE_CHARS
} from '@/lib/assistant/approval-choices'
import { MAX_CHANGE_CHARS } from '@/lib/assistant/tool-registry'
import { cn } from '@/lib/cn'
import { isPlatformId } from '@/lib/platforms'
import {
  AlertCircle,
  AlertTriangle,
  ArrowUpRight,
  CalendarClock,
  Check,
  CheckCheck,
  ChevronDown,
  CircleSlash,
  ExternalLink,
  Loader2,
  PenLine,
  Send,
  Zap,
  type LucideIcon
} from 'lucide-react'
import Link from 'next/link'
import { useEffect, useState, type ReactNode } from 'react'
import { FieldError, ProblemList, useGenerationCheck } from './generation-check'
import {
  Callout,
  Card,
  CheckBox,
  LINK_CLASS,
  Line,
  TextButton,
  ToggleChip,
  plural,
  record,
  strings,
  text,
  toolError,
  type ToolCardProps
} from './tool-line'

type Previews = Extract<
  Awaited<ReturnType<typeof assistantPostsPreview>>,
  { success: true }
>
type PreviewEntry = Previews['posts'][number]
type PostPreview = NonNullable<PreviewEntry['post']>

/** The browser's time zone: the one Kavi's times are in. */
export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

/** A moment as a datetime-local field holds it: YYYY-MM-DDTHH:mm, in the browser's zone. */
function localInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

const longTime = (iso: string) =>
  new Date(iso).toLocaleString(undefined, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    hour: 'numeric',
    minute: '2-digit'
  })

/** The posts as the server has them, for a card waiting on the user. */
function usePreviews(
  identityId: string,
  items: PreviewItem[],
  wanted: boolean,
  timezone?: string
) {
  const [previews, setPreviews] = useState<Previews>()
  const [problem, setProblem] = useState<string>()
  // The items as a value, so a new array with the same posts loads nothing.
  const key = JSON.stringify(items)
  useEffect(() => {
    if (!wanted || key === '[]') return
    let live = true
    assistantPostsPreview(identityId, JSON.parse(key) as PreviewItem[], timezone)
      .then(res => {
        if (!live) return
        if (res.success) setPreviews(res)
        else setProblem(res.error)
      })
      .catch(() => live && setProblem('The posts could not be loaded.'))
    return () => {
      live = false
    }
  }, [wanted, identityId, key, timezone])
  return { previews, problem }
}

/** A post's text runs past this many characters: it opens with Show full post. */
const LONG_POST = 260

/** The platform's logo, the format and the platform's name. */
function PostHead({ post, children }: { post: PostPreview; children?: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      {isPlatformId(post.platformId) && (
        <PlatformMark platform={post.platformId} className="h-4 w-4 shrink-0" />
      )}
      <span className="text-foreground text-[13px] font-semibold">
        {post.format}
      </span>
      {children && <span className="ml-auto flex items-center gap-1.5">{children}</span>}
    </div>
  )
}

/** The post as it would go out: its opening, or all of it once opened. */
function PostBody({
  post,
  defaultOpen = false,
  compact = false
}: {
  post: PostPreview
  defaultOpen?: boolean
  /** A shorter opening: the post is not what the card is about. */
  compact?: boolean
}) {
  const limit = compact ? LONG_POST / 2 : LONG_POST
  const long =
    post.text.length > limit || post.text.split('\n').length > (compact ? 3 : 5)
  const [open, setOpen] = useState(defaultOpen || !long)
  const tags = post.hashtags.map(h => (h.startsWith('#') ? h : `#${h}`)).join(' ')
  return (
    <div className="mt-2">
      <div className="border-border bg-surface relative overflow-hidden rounded-lg border">
        <div
          className={cn(
            'text-foreground p-3 text-[13px] leading-relaxed break-words whitespace-pre-wrap',
            open
              ? 'max-h-72 overflow-y-auto'
              : compact
                ? 'max-h-20 overflow-hidden'
                : 'max-h-32 overflow-hidden'
          )}
        >
          {post.text}
          {tags && <span className="text-brand-strong mt-2 block">{tags}</span>}
        </div>
        {!open && (
          <span
            aria-hidden
            className="from-surface pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-linear-to-t to-transparent"
          />
        )}
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-x-1 gap-y-0.5">
        {long && (
          <TextButton onClick={() => setOpen(v => !v)} className="-ml-1.5">
            {open ? 'Show less' : 'Show full post'}
            <ChevronDown
              aria-hidden
              className={cn('h-3 w-3 transition-transform', open && 'rotate-180')}
            />
          </TextButton>
        )}
        <Link
          href={`/posts/${post.id}`}
          className={cn(
            'text-muted hover:text-foreground inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px] font-medium transition-colors',
            FOCUS_RING,
            !long && '-ml-1.5'
          )}
        >
          Edit it yourself
          <ArrowUpRight aria-hidden className="h-3 w-3" />
        </Link>
      </div>
    </div>
  )
}

/** What the app's checks found, as a chip: they decide whether a post is ready, not Kavi. */
function ChecksChip({ post }: { post: PostPreview }) {
  if (post.problems.length > 0)
    return (
      <StatusChip tone="warning" icon={AlertTriangle}>
        {plural(post.problems.length, 'problem')}
      </StatusChip>
    )
  return (
    <StatusChip
      tone="success"
      icon={Check}
      title={
        post.warnings.length > 0
          ? post.warnings.join('\n')
          : 'Passed the app\u2019s checks'
      }
    >
      Passes checks
      {post.warnings.length > 0 && ` · ${plural(post.warnings.length, 'note')}`}
    </StatusChip>
  )
}

/** The problems the checks still find, listed. */
function Problems({ post }: { post: PostPreview }) {
  if (post.problems.length === 0) return null
  return (
    <Callout
      tone="warning"
      icon={AlertTriangle}
      title={`The checks still find ${plural(post.problems.length, 'problem')}:`}
      className="mt-2"
    >
      <ul className="mt-1 list-disc space-y-0.5 pl-4">
        {post.problems.map(p => (
          <li key={p}>{p}</li>
        ))}
      </ul>
    </Callout>
  )
}

function Loading({ children }: { children: ReactNode }) {
  return (
    <Line icon={Loader2} spin>
      {children}
    </Line>
  )
}

type Decision = 'approve' | 'change' | 'skip'

const DECISIONS: Array<{
  id: Decision
  icon: LucideIcon
  on: string
}> = [
  {
    id: 'approve',
    icon: Check,
    on: cn(TONES.success.soft, TONES.success.text, 'ring-1 ring-emerald-500/30')
  },
  {
    id: 'change',
    icon: PenLine,
    on: cn(TONES.brand.soft, TONES.brand.text, 'ring-brand/30 ring-1')
  },
  {
    id: 'skip',
    icon: CircleSlash,
    on: 'bg-surface-hover text-foreground ring-border ring-1'
  }
]

/** Approve, Change it or Leave out, for one post: one of the three is on. */
function DecisionControl({
  decision,
  hasProblems,
  disabled,
  onChange
}: {
  decision: Decision
  hasProblems: boolean
  disabled: boolean
  onChange: (decision: Decision) => void
}) {
  return (
    <div
      role="group"
      aria-label="What to do with this post"
      className="border-border bg-surface mt-3 flex gap-0.5 rounded-lg border p-0.5"
    >
      {DECISIONS.map(({ id, icon, on }) => {
        // Approving a post the checks flag: the warning sign says "anyway"
        // where the words do not fit.
        const Icon = id === 'approve' && hasProblems ? AlertTriangle : icon
        return (
          <button
            key={id}
            type="button"
            aria-pressed={decision === id}
            disabled={disabled}
            onClick={() => onChange(id)}
            title={id === 'approve' && hasProblems ? 'Approve anyway' : undefined}
            className={cn(
              'flex h-8 min-w-0 flex-auto items-center justify-center gap-1 rounded-md px-2 text-xs font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-50',
              FOCUS_RING,
              decision === id
                ? on
                : 'text-muted hover:bg-surface-hover hover:text-foreground'
            )}
          >
            <Icon aria-hidden className="h-3.5 w-3.5 shrink-0" />
            {id === 'approve' ? (
              hasProblems ? (
                <>
                  <span className="sm:hidden">Approve</span>
                  <span className="hidden sm:inline">Approve anyway</span>
                </>
              ) : (
                'Approve'
              )
            ) : id === 'change' ? (
              'Change it'
            ) : (
              'Leave out'
            )}
          </button>
        )
      })}
    </div>
  )
}

/**
 * "User approves the posts": each post as the server has it, with what the
 * checks found, and for each, Approve, Change it (with what to change) or
 * Leave out. One click answers the card: the approval runs approvePosts for
 * the posts approved, and the changes go back to Kavi to have them
 * rewritten. Not now leaves every post as it is.
 */
export function PostsApprovalCard({
  part,
  identityId,
  isNewest,
  busy,
  onRespond
}: ToolCardProps) {
  const postIds = strings(record(part.input).postIds)
  const asking = part.state === 'approval-requested'
  const { previews, problem } = usePreviews(
    identityId,
    postIds.map(postId => ({ postId })),
    asking && isNewest
  )
  const [decisions, setDecisions] = useState<Record<string, Decision>>({})
  const [changes, setChanges] = useState<Record<string, string>>({})
  const canRespond = isNewest && !busy

  if (part.state === 'input-streaming' || part.state === 'input-available')
    return <Loading>Getting the posts ready for your approval…</Loading>

  if (asking) {
    if (!isNewest)
      return (
        <Line icon={CircleSlash}>Not answered: no post was approved.</Line>
      )
    if (problem)
      return (
        <Line icon={AlertCircle} tone="error">
          {problem}
        </Line>
      )
    if (!previews) return <Loading>Loading the posts…</Loading>

    const approvalId = part.approval.id
    const rows = previews.posts.map(entry => ({
      entry,
      decision: entry.post ? (decisions[entry.postId] ?? 'approve') : 'skip',
      change: (changes[entry.postId] ?? '').trim()
    }))
    const approving = rows.filter(r => r.decision === 'approve').length
    const changing = rows.filter(r => r.decision === 'change' && r.change)
    const unfinished = rows.some(r => r.decision === 'change' && !r.change)
    const label =
      approving && changing.length
        ? `Approve ${approving}, change ${changing.length}`
        : approving
          ? approving === 1
            ? 'Approve'
            : `Approve ${approving} posts`
          : changing.length
            ? `Ask for ${plural(changing.length, 'change')}`
            : 'Approve'
    const submit = () =>
      onRespond(
        approvalId,
        true,
        encodeApprovalChoices({
          skip: rows.filter(r => r.decision === 'skip').map(r => r.entry.postId),
          change: changing.map(r => ({
            postId: r.entry.postId,
            request: r.change
          }))
        })
      )
    const only = rows.length === 1 ? rows[0]!.entry.post : null
    const flagged = rows.filter(r => (r.entry.post?.problems.length ?? 0) > 0)
    const skipping = rows.filter(r => r.decision === 'skip').length
    const summary = [
      approving > 0 && `${approving} to approve`,
      rows.some(r => r.decision === 'change') &&
        `${rows.filter(r => r.decision === 'change').length} to change`,
      skipping > 0 && `${skipping} left out`
    ].filter(Boolean)

    return (
      <Card
        label="Approve posts"
        icon={CheckCheck}
        title={
          only
            ? `Approve this ${only.format}?`
            : `Approve these ${rows.length} posts?`
        }
        subtitle="Approve each post, ask for a change, or leave it out."
        status={
          flagged.length > 0 ? (
            <StatusChip tone="warning" icon={AlertTriangle}>
              {flagged.length === rows.length && rows.length === 1
                ? 'Needs a look'
                : `${flagged.length} need a look`}
            </StatusChip>
          ) : rows.length > 1 ? (
            <StatusChip tone="neutral">{plural(rows.length, 'post')}</StatusChip>
          ) : undefined
        }
        footer={
          <>
            <Button
              type="button"
              size="sm"
              disabled={
                !canRespond || unfinished || (!approving && !changing.length)
              }
              onClick={submit}
            >
              <CheckCheck aria-hidden className="h-3.5 w-3.5" />
              {label}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={!canRespond}
              onClick={() => onRespond(approvalId, false)}
            >
              Not now
            </Button>
            <span className="text-muted ml-auto text-[11px]">
              {unfinished
                ? 'Say what to change first.'
                : rows.length > 1
                  ? summary.join(' · ')
                  : null}
            </span>
          </>
        }
      >
        <ul className="space-y-2.5">
          {rows.map(({ entry, decision }) => (
            <li
              key={entry.postId}
              className={cn(
                'bg-background/60 rounded-lg border p-3 transition-colors',
                decision === 'skip' && entry.post
                  ? 'border-border opacity-70'
                  : decision === 'change'
                    ? 'border-brand/40'
                    : 'border-border'
              )}
            >
              {entry.post ? (
                <>
                  <PostHead post={entry.post}>
                    <ChecksChip post={entry.post} />
                  </PostHead>
                  <PostBody post={entry.post} defaultOpen={rows.length === 1} />
                  <Problems post={entry.post} />
                  <DecisionControl
                    decision={decision}
                    hasProblems={entry.post.problems.length > 0}
                    disabled={!canRespond}
                    onChange={choice =>
                      setDecisions(now => ({
                        ...now,
                        [entry.postId]: choice
                      }))
                    }
                  />
                  {decision === 'change' && (
                    <>
                      <label
                        htmlFor={`change-${part.toolCallId}-${entry.postId}`}
                        className="text-foreground mt-2.5 mb-1 block text-xs font-medium"
                      >
                        What should change?
                      </label>
                      <TextArea
                        id={`change-${part.toolCallId}-${entry.postId}`}
                        autoFocus
                        rows={2}
                        maxRows={6}
                        maxLength={MAX_CHANGE_CHARS}
                        value={changes[entry.postId] ?? ''}
                        onChange={e =>
                          setChanges(now => ({
                            ...now,
                            [entry.postId]: e.target.value
                          }))
                        }
                        placeholder="For example: shorter, and end with a question."
                        className="text-xs"
                      />
                    </>
                  )}
                </>
              ) : (
                <p
                  className={cn('flex items-start gap-1.5', TONES.danger.text)}
                >
                  <AlertCircle aria-hidden className="mt-px h-3.5 w-3.5 shrink-0" />
                  {entry.error}
                </p>
              )}
            </li>
          ))}
        </ul>
      </Card>
    )
  }

  if (part.state === 'approval-responded' && part.approval.approved)
    return <Loading>Approving…</Loading>
  if (part.state === 'approval-responded' || part.state === 'output-denied')
    return <Line icon={CircleSlash}>Left the posts for later</Line>
  const error = toolError(part)
  if (error)
    return (
      <Line icon={AlertCircle} tone="error">
        Approving failed: {error}
      </Line>
    )
  const output = record(part.output)
  const approved = strings(output.approved)
  const changed = Array.isArray(output.changes) ? output.changes.length : 0
  const skipped = strings(output.skipped).length
  const failed = Array.isArray(output.failed) ? output.failed.length : 0
  const said = [
    approved.length > 0 && `Approved ${plural(approved.length, 'post')}`,
    changed > 0 && `asked for ${plural(changed, 'change')}`,
    skipped > 0 && `left out ${skipped}`,
    failed > 0 && `${failed} could not be approved`
  ].filter(Boolean)
  return (
    <Line icon={approved.length ? Check : CircleSlash} tone="done">
      {said.length ? said.join(', ') : 'Nothing was approved'}
      {approved.length === 1 && (
        <>
          {' · '}
          <Link href={`/posts/${approved[0]}`} className={LINK_CLASS}>
            the post
          </Link>
        </>
      )}
    </Line>
  )
}

/**
 * "User approves the publishing plan": each post, the account it goes out
 * on through the identity's publishing service, and its time, all from the
 * server. The user can leave posts out; posts that cannot go out (not
 * approved, no account, a time that cannot be read) are left out for them.
 * Change the plan sends their words back to Kavi; nothing is sent until
 * they click.
 */
export function PublishPostsCard({
  part,
  identityId,
  isNewest,
  busy,
  onRespond
}: ToolCardProps) {
  const planned = record(part.input).posts
  const items: PreviewItem[] = (Array.isArray(planned) ? planned : []).map(
    p => ({ postId: text(record(p).postId), when: text(record(p).when) })
  )
  const asking = part.state === 'approval-requested'
  const [zone] = useState(browserTimeZone)
  const { previews, problem } = usePreviews(
    identityId,
    items,
    asking && isNewest,
    zone
  )
  const [left, setLeft] = useState<string[]>([])
  // Times the user set on the card, by post: "now" or YYYY-MM-DDTHH:mm.
  const [times, setTimes] = useState<Record<string, string>>({})
  const [editing, setEditing] = useState<string | null>(null)
  // When the card opened: times before it have passed (the server checks too).
  const [openedAt] = useState(() => Date.now())
  const [replanning, setReplanning] = useState(false)
  const [plan, setPlan] = useState('')
  const canRespond = isNewest && !busy

  if (part.state === 'input-streaming' || part.state === 'input-available')
    return <Loading>Getting the posts ready to publish…</Loading>

  if (asking) {
    if (!isNewest)
      return (
        <Line icon={CircleSlash}>Not answered: nothing was published.</Line>
      )
    if (problem)
      return (
        <Line icon={AlertCircle} tone="error">
          {problem}
        </Line>
      )
    if (!previews) return <Loading>Loading the posts…</Loading>

    const approvalId = part.approval.id
    const rows = previews.posts.map(entry => {
      const set = times[entry.postId]
      // The user's time, else Kavi's: right away, or a moment.
      const isNow = set ? set === 'now' : Boolean(entry.publish?.now)
      const at = set
        ? set === 'now'
          ? null
          : new Date(set).toISOString()
        : (entry.publish?.at ?? null)
      const past = !isNow && at !== null && new Date(at).getTime() < openedAt
      const reasons = [
        entry.error,
        entry.post && entry.post.status !== 'approved'
          ? 'This post is not approved yet, so it cannot be published.'
          : null,
        entry.publish?.account.problem,
        entry.publish?.badTime && !set
          ? 'Its time could not be read: change the time below.'
          : null,
        past ? 'This time has passed: pick a later one.' : null
      ].filter((r): r is string => Boolean(r))
      const blocked = reasons.length > 0 || !entry.publish
      return {
        entry,
        reasons,
        blocked,
        isNow,
        at,
        included: !blocked && !left.includes(entry.postId)
      }
    })
    const going = rows.filter(r => r.included)
    const now = going.filter(r => r.isNow).length
    const label =
      going.length === 0
        ? 'Publish'
        : now === going.length
          ? `Publish ${going.length === 1 ? 'now' : `${going.length} now`}`
          : now === 0
            ? `Schedule ${going.length === 1 ? '' : going.length}`.trim()
            : `Publish and schedule ${going.length}`
    const provider = previews.provider ?? 'your publishing service'

    const allNow = going.length > 0 && now === going.length
    const submit = () =>
      onRespond(
        approvalId,
        true,
        encodeApprovalChoices({
          skip: rows.filter(r => !r.included).map(r => r.entry.postId),
          change: [],
          times: going.flatMap(r => {
            const when = times[r.entry.postId]
            return when ? [{ postId: r.entry.postId, when }] : []
          })
        })
      )

    return (
      <Card
        label="Publish or schedule posts"
        icon={allNow ? Send : CalendarClock}
        title={
          rows.length === 1
            ? rows[0]!.isNow
              ? 'Publish this post now?'
              : 'Schedule this post?'
            : `Publish or schedule these ${rows.length} posts?`
        }
        subtitle={`Through ${provider}. The times are ${ASSISTANT_NAME}’s suggestions: change any, or untick a post to leave it out.`}
        status={
          rows.length > 1 ? (
            <StatusChip tone={going.length ? 'brand' : 'neutral'}>
              {going.length} of {rows.length} going
            </StatusChip>
          ) : undefined
        }
        footer={
          replanning ? (
            <>
              <Button
                type="submit"
                size="sm"
                form={`plan-form-${part.toolCallId}`}
                disabled={!canRespond || !plan.trim()}
              >
                <Send aria-hidden className="h-3.5 w-3.5" />
                Send to {ASSISTANT_NAME}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => setReplanning(false)}
              >
                Back
              </Button>
            </>
          ) : (
            <>
              <Button
                type="button"
                size="sm"
                disabled={!canRespond || going.length === 0}
                onClick={submit}
              >
                {allNow ? (
                  <Send aria-hidden className="h-3.5 w-3.5" />
                ) : (
                  <CalendarClock aria-hidden className="h-3.5 w-3.5" />
                )}
                {label}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={!canRespond}
                onClick={() => setReplanning(true)}
              >
                Change the plan
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={!canRespond}
                onClick={() => onRespond(approvalId, false)}
              >
                Not now
              </Button>
            </>
          )
        }
      >
        <ul className="space-y-2.5">
          {rows.map(({ entry, reasons, blocked, included, isNow, at }) => (
            <li
              key={entry.postId}
              className={cn(
                'bg-background/60 rounded-lg border transition-colors',
                blocked
                  ? TONES.danger.border
                  : included
                    ? 'border-brand/40'
                    : 'border-border opacity-70'
              )}
            >
              <label
                className={cn(
                  'flex items-start gap-3 p-3 pb-0',
                  blocked || !canRespond ? 'cursor-not-allowed' : 'cursor-pointer'
                )}
              >
                <CheckBox
                  checked={included}
                  disabled={!canRespond || blocked}
                  onChange={() =>
                    setLeft(now =>
                      now.includes(entry.postId)
                        ? now.filter(id => id !== entry.postId)
                        : [...now, entry.postId]
                    )
                  }
                  label="Include this post"
                />
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                    {entry.post && isPlatformId(entry.post.platformId) && (
                      <PlatformMark
                        platform={entry.post.platformId}
                        className="h-4 w-4 shrink-0"
                      />
                    )}
                    <span className="text-foreground text-[13px] font-semibold">
                      {entry.post?.platform ?? 'Unknown'}
                    </span>
                    {entry.publish?.account.name && (
                      <span className="text-muted min-w-0 truncate">
                        as {entry.publish.account.name}
                      </span>
                    )}
                    {entry.post && (
                      <span className="text-muted ml-auto text-[11px]">
                        {entry.post.format}
                      </span>
                    )}
                  </span>
                  <span
                    className={cn(
                      'mt-1.5 inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium',
                      isNow
                        ? cn(TONES.brand.soft, TONES.brand.text)
                        : at
                          ? 'bg-surface-hover text-foreground'
                          : cn(TONES.danger.soft, TONES.danger.text)
                    )}
                  >
                    {isNow ? (
                      <Zap aria-hidden className="h-3.5 w-3.5" />
                    ) : (
                      <CalendarClock aria-hidden className="h-3.5 w-3.5" />
                    )}
                    {isNow
                      ? 'Right away'
                      : at
                        ? longTime(at)
                        : 'A time that could not be read'}
                  </span>
                </span>
              </label>
              <div className="px-3 pb-3 pl-10">
                {entry.publish && (
                  <TextButton
                    disabled={!canRespond}
                    onClick={() =>
                      setEditing(now => (now === entry.postId ? null : entry.postId))
                    }
                    className="mt-1 -ml-1.5"
                  >
                    <CalendarClock aria-hidden className="h-3 w-3" />
                    {editing === entry.postId ? 'Done' : 'Change time'}
                  </TextButton>
                )}
                {editing === entry.postId && (
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                    <ToggleChip
                      on={isNow}
                      disabled={!canRespond}
                      onClick={() =>
                        setTimes(now => ({ ...now, [entry.postId]: 'now' }))
                      }
                    >
                      Right away
                    </ToggleChip>
                    <input
                      type="datetime-local"
                      aria-label="Publish at"
                      disabled={!canRespond}
                      min={localInput(new Date(openedAt))}
                      value={!isNow && at ? localInput(new Date(at)) : ''}
                      onChange={e => {
                        const value = e.target.value
                        if (value)
                          setTimes(now => ({ ...now, [entry.postId]: value }))
                      }}
                      className={cn(FIELD_CLASS, 'h-8 w-auto px-2 py-0 text-xs')}
                    />
                  </div>
                )}
                {reasons.length > 0 && (
                  <Callout tone="danger" icon={AlertCircle} className="mt-2">
                    {reasons.map(reason => (
                      <p key={reason}>{reason}</p>
                    ))}
                  </Callout>
                )}
                {entry.post && <PostBody post={entry.post} compact />}
              </div>
            </li>
          ))}
        </ul>
        {replanning && (
          <form
            id={`plan-form-${part.toolCallId}`}
            className="mt-3"
            onSubmit={e => {
              e.preventDefault()
              const reason = plan.trim()
              if (reason)
                onRespond(approvalId, false, `Change the plan: ${reason}`)
            }}
          >
            <label
              htmlFor={`plan-${part.toolCallId}`}
              className="text-foreground mb-1 block text-xs font-medium"
            >
              What should change in the plan?
            </label>
            <TextArea
              id={`plan-${part.toolCallId}`}
              autoFocus
              rows={2}
              maxRows={6}
              maxLength={MAX_CHANGE_CHARS}
              value={plan}
              onChange={e => setPlan(e.target.value)}
              placeholder="For example: the second one on Thursday at 10:00."
              className="text-xs"
            />
          </form>
        )}
      </Card>
    )
  }

  if (part.state === 'approval-responded' && part.approval.approved)
    return <Loading>Publishing…</Loading>
  if (part.state === 'approval-responded' || part.state === 'output-denied') {
    const reason = part.approval.reason?.replace(/^Change the plan:\s*/, '')
    return (
      <Line icon={CircleSlash}>
        {reason ? `You asked for a different plan: ${reason}` : 'Not published'}
      </Line>
    )
  }
  const error = toolError(part)
  if (error)
    return (
      <Line icon={AlertCircle} tone="error">
        Publishing failed: {error}
      </Line>
    )
  const output = record(part.output)
  const results = (Array.isArray(output.results) ? output.results : []).map(
    record
  )
  const skipped = strings(output.skipped).length
  return (
    <div className="space-y-1">
      {results.map(result => {
        const status = text(result.status)
        const postUrl = text(result.postUrl)
        const failure = text(result.error)
        const key = text(result.postId)
        if (failure)
          return (
            <Line key={key} icon={AlertCircle} tone="error">
              Not sent: {failure}
            </Line>
          )
        if (status === 'published')
          return (
            <Line key={key} icon={Check} tone="done">
              Published
              {postUrl && (
                <>
                  {' · '}
                  <a
                    href={postUrl}
                    target="_blank"
                    rel="noopener noreferrer nofollow"
                    className={cn(LINK_CLASS, 'inline-flex items-center gap-0.5')}
                  >
                    See it <ExternalLink aria-hidden className="h-3 w-3" />
                  </a>
                </>
              )}
            </Line>
          )
        if (status === 'scheduled' && text(result.scheduledAt))
          return (
            <Line key={key} icon={CalendarClock} tone="done">
              Scheduled for {longTime(text(result.scheduledAt))}
            </Line>
          )
        return (
          <Line key={key} icon={Send} tone="done">
            Sent: it is being published
          </Line>
        )
      })}
      {skipped > 0 && (
        <Line icon={CircleSlash}>Left out {plural(skipped, 'post')}</Line>
      )}
    </div>
  )
}

/**
 * "User approves a rewrite asked for in the chat": the post as the server
 * has it, and what will change, which the user can edit. Rewrite runs
 * revisePost with their words (encodeRewriteChoice); Not now leaves the post
 * as it is. A rewrite the user already said yes to on a card (Fix these,
 * Change it) runs without this card (src/lib/assistant/rewrite-approvals.ts).
 */
export function RewriteApprovalCard({
  part,
  identityId,
  isNewest,
  busy,
  onRespond
}: ToolCardProps) {
  const input = record(part.input)
  const postId = text(input.postId)
  const suggested = text(input.instruction).trim()
  const asking = part.state === 'approval-requested'
  const { previews, problem } = usePreviews(
    identityId,
    postId ? [{ postId }] : [],
    asking && isNewest
  )
  const [instruction, setInstruction] = useState(suggested)
  const canRespond = isNewest && !busy
  const [tried, setTried] = useState(false)
  const check = useGenerationCheck(identityId, {
    active: asking && isNewest,
    onOpen: { work: 'rewrite', postId }
  })

  if (part.state === 'approval-responded')
    return part.approval.approved ? (
      <Loading>Starting the rewrite…</Loading>
    ) : (
      <Line icon={CircleSlash}>Left the post as it is</Line>
    )
  if (part.state === 'output-denied')
    return <Line icon={CircleSlash}>Left the post as it is</Line>
  if (!asking) return null
  if (!isNewest)
    return <Line icon={CircleSlash}>Not answered: the post was not rewritten.</Line>
  if (problem)
    return (
      <Line icon={AlertCircle} tone="error">
        {problem}
      </Line>
    )
  if (!previews) return <Loading>Loading the post…</Loading>

  const entry = previews.posts[0]
  const said = instruction.trim()
  const approvalId = part.approval.id
  const wordsError =
    said.length < 3 ? 'Say what to change, in a few words.' : null
  const submit = async () => {
    setTried(true)
    if (wordsError || !entry?.post) return
    // Checked again now: it may have been published since the card opened.
    const found = await check.check({ work: 'rewrite', postId })
    if (found.some(p => p.blocks)) return
    onRespond(
      approvalId,
      true,
      said === suggested ? undefined : encodeRewriteChoice(said)
    )
  }

  return (
    <Card
      label="Approve a rewrite"
      icon={PenLine}
      title="Rewrite this post?"
      subtitle="The app’s writer rewrites it as you say below, and checks it again. The old text stays in its versions."
      footer={
        <>
          <Button
            type="button"
            size="sm"
            disabled={!canRespond || !entry?.post}
            loading={check.checking}
            onClick={() => void submit()}
          >
            <PenLine aria-hidden className="h-3.5 w-3.5" />
            Rewrite
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={!canRespond}
            onClick={() => onRespond(approvalId, false)}
          >
            Not now
          </Button>
        </>
      }
    >
      {entry?.post ? (
        <>
          <PostHead post={entry.post}>
            <ChecksChip post={entry.post} />
          </PostHead>
          <PostBody post={entry.post} compact />
        </>
      ) : (
        <p className={cn('flex items-start gap-1.5', TONES.danger.text)}>
          <AlertCircle aria-hidden className="mt-px h-3.5 w-3.5 shrink-0" />
          {entry?.error ?? 'This post was not found.'}
        </p>
      )}
      <label
        htmlFor={`rewrite-${part.toolCallId}`}
        className="text-foreground mt-3 mb-1 block text-xs font-medium"
      >
        What should change?
      </label>
      <TextArea
        id={`rewrite-${part.toolCallId}`}
        rows={2}
        maxRows={6}
        maxLength={MAX_REWRITE_CHARS}
        value={instruction}
        disabled={!canRespond}
        onChange={e => setInstruction(e.target.value)}
        placeholder="For example: shorter, and end with a question."
        aria-invalid={(tried && Boolean(wordsError)) || undefined}
        className="text-xs"
      />
      {tried && wordsError && <FieldError>{wordsError}</FieldError>}
      {entry?.post && <ProblemList problems={check.problems} />}
    </Card>
  )
}
