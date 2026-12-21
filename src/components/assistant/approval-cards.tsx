'use client'

import {
  assistantPostsPreview,
  type PreviewItem
} from '@/app/(app)/assistant-actions'
import { Button } from '@/components/button'
import { FIELD_CLASS } from '@/components/ui/field'
import { encodeApprovalChoices } from '@/lib/assistant/approval-choices'
import { MAX_CHANGE_CHARS } from '@/lib/assistant/tool-registry'
import { cn } from '@/lib/cn'
import {
  AlertCircle,
  CalendarClock,
  Check,
  CircleSlash,
  ExternalLink,
  Loader2,
  Send
} from 'lucide-react'
import Link from 'next/link'
import { useEffect, useState, type ReactNode } from 'react'
import {
  Card,
  Line,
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

/** The browser's time zone: the one Robin's times are in. */
export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

const longTime = (iso: string) =>
  new Date(iso).toLocaleString(undefined, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    hour: 'numeric',
    minute: '2-digit'
  })

const plural = (n: number, one: string, many = `${one}s`) =>
  `${n} ${n === 1 ? one : many}`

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

function PostText({ post }: { post: PostPreview }) {
  return (
    <div className="border-border bg-surface mt-2 max-h-56 overflow-y-auto rounded-lg border p-2.5 text-[13px] leading-relaxed whitespace-pre-wrap">
      {post.text}
      {post.hashtags.length > 0 && (
        <span className="text-muted mt-2 block">
          {post.hashtags.map(h => (h.startsWith('#') ? h : `#${h}`)).join(' ')}
        </span>
      )}
    </div>
  )
}

/** What the app's checks found: they decide whether a post is ready, not Robin. */
function Checks({ post }: { post: PostPreview }) {
  if (post.problems.length === 0)
    return (
      <p className="mt-2 flex items-center gap-1.5 text-emerald-700 dark:text-emerald-300">
        <Check aria-hidden className="h-3.5 w-3.5" />
        Passed the checks
        {post.warnings.length > 0 && ` (${plural(post.warnings.length, 'note')})`}
      </p>
    )
  return (
    <div className="mt-2 rounded-lg border border-amber-300 bg-amber-50 p-2 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
      <p className="font-medium">
        The checks still find {plural(post.problems.length, 'problem')}:
      </p>
      <ul className="mt-1 list-disc space-y-0.5 pl-4">
        {post.problems.map(p => (
          <li key={p}>{p}</li>
        ))}
      </ul>
    </div>
  )
}

function Loading({ children }: { children: ReactNode }) {
  return (
    <Line icon={Loader2} spin>
      {children}
    </Line>
  )
}

/** A post in a list: its format and opening, opened to its text and checks. */
function PostSummary({
  post,
  open,
  children
}: {
  post: PostPreview
  open?: boolean
  children?: ReactNode
}) {
  return (
    <details open={open} className="min-w-0">
      <summary className="cursor-pointer">
        <span className="text-foreground font-medium">{post.format}</span>
        <span className="text-muted">
          {' · '}
          {post.text.replace(/\s+/g, ' ').slice(0, 70)}
          {post.text.length > 70 ? '…' : ''}
        </span>
      </summary>
      <PostText post={post} />
      {children}
      <p className="text-muted mt-1.5">
        <Link
          href={`/posts/${post.id}`}
          className="text-brand-strong underline underline-offset-2"
        >
          Open the post
        </Link>{' '}
        to edit it yourself.
      </p>
    </details>
  )
}

type Decision = 'approve' | 'change' | 'skip'

function ChoiceButton({
  on,
  disabled,
  onClick,
  children
}: {
  on: boolean
  disabled: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'rounded-full border px-2.5 py-1 transition-colors disabled:opacity-50',
        on
          ? 'border-accent bg-accent text-background'
          : 'border-border text-foreground hover:bg-surface-hover'
      )}
    >
      {children}
    </button>
  )
}

/**
 * "User approves the posts": each post as the server has it, with what the
 * checks found, and for each, Approve, Change it (with what to change) or
 * Leave out. One click answers the card: the approval runs approvePosts for
 * the posts approved, and the changes go back to Robin to have them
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

    return (
      <Card label="Approve posts">
        <p className="text-foreground font-medium">
          {only ? `Approve this ${only.format}?` : `Approve these ${rows.length} posts?`}
        </p>
        <ul className="mt-2 space-y-2">
          {rows.map(({ entry, decision }) => (
            <li
              key={entry.postId}
              className="border-border rounded-lg border p-2"
            >
              {entry.post ? (
                <>
                  <PostSummary post={entry.post} open={rows.length === 1}>
                    <Checks post={entry.post} />
                  </PostSummary>
                  {rows.length > 1 && entry.post.problems.length > 0 && (
                    <p className="mt-1 text-amber-700 dark:text-amber-300">
                      The checks find {plural(entry.post.problems.length, 'problem')}.
                    </p>
                  )}
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {(['approve', 'change', 'skip'] as const).map(choice => (
                      <ChoiceButton
                        key={choice}
                        on={decision === choice}
                        disabled={!canRespond}
                        onClick={() =>
                          setDecisions(now => ({
                            ...now,
                            [entry.postId]: choice
                          }))
                        }
                      >
                        {choice === 'approve'
                          ? entry.post!.problems.length
                            ? 'Approve anyway'
                            : 'Approve'
                          : choice === 'change'
                            ? 'Change it'
                            : 'Leave out'}
                      </ChoiceButton>
                    ))}
                  </div>
                  {decision === 'change' && (
                    <>
                      <label
                        htmlFor={`change-${part.toolCallId}-${entry.postId}`}
                        className="sr-only"
                      >
                        What should change?
                      </label>
                      <textarea
                        id={`change-${part.toolCallId}-${entry.postId}`}
                        autoFocus
                        rows={2}
                        maxLength={MAX_CHANGE_CHARS}
                        value={changes[entry.postId] ?? ''}
                        onChange={e =>
                          setChanges(now => ({
                            ...now,
                            [entry.postId]: e.target.value
                          }))
                        }
                        placeholder="What should change? For example: shorter, and end with a question."
                        className={cn(
                          FIELD_CLASS,
                          'mt-2 min-h-14 w-full resize-none text-xs'
                        )}
                      />
                    </>
                  )}
                </>
              ) : (
                <p className="text-rose-700 dark:text-rose-300">
                  {entry.error}
                </p>
              )}
            </li>
          ))}
        </ul>
        <div className="mt-2.5 flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            disabled={
              !canRespond || unfinished || (!approving && !changing.length)
            }
            onClick={submit}
          >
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
        </div>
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
          <Link
            href={`/posts/${approved[0]}`}
            className="text-brand-strong underline underline-offset-2"
          >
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
 * Change the plan sends their words back to Robin; nothing is sent until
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
      const reasons = [
        entry.error,
        entry.post && entry.post.status !== 'approved'
          ? 'This post is not approved yet, so it cannot be published.'
          : null,
        entry.publish?.account.problem,
        entry.publish?.badTime
          ? 'Its time could not be read: ask Robin again with the date and time you want.'
          : null
      ].filter((r): r is string => Boolean(r))
      const blocked = reasons.length > 0 || !entry.publish
      return {
        entry,
        reasons,
        blocked,
        included: !blocked && !left.includes(entry.postId)
      }
    })
    const going = rows.filter(r => r.included)
    const now = going.filter(r => r.entry.publish?.now).length
    const label =
      going.length === 0
        ? 'Publish'
        : now === going.length
          ? `Publish ${going.length === 1 ? 'now' : `${going.length} now`}`
          : now === 0
            ? `Schedule ${going.length === 1 ? '' : going.length}`.trim()
            : `Publish and schedule ${going.length}`
    const provider = previews.provider ?? 'your publishing service'

    return (
      <Card label="Publish or schedule posts">
        <p className="text-foreground font-medium">
          {rows.length === 1
            ? rows[0]!.entry.publish?.now
              ? 'Publish this post now?'
              : 'Schedule this post?'
            : `Publish or schedule these ${rows.length} posts?`}
          <span className="text-muted font-normal"> Through {provider}.</span>
        </p>
        <ul className="mt-2 space-y-2">
          {rows.map(({ entry, reasons, blocked, included }) => (
            <li
              key={entry.postId}
              className="border-border rounded-lg border p-2"
            >
              <label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  checked={included}
                  disabled={!canRespond || blocked}
                  onChange={() =>
                    setLeft(now =>
                      now.includes(entry.postId)
                        ? now.filter(id => id !== entry.postId)
                        : [...now, entry.postId]
                    )
                  }
                  className="accent-brand mt-0.5 shrink-0"
                  aria-label="Include this post"
                />
                <dl className="min-w-0 space-y-0.5">
                  <div className="flex gap-1.5">
                    <dt className="text-muted">On</dt>
                    <dd className="text-foreground">
                      {entry.post?.platform ?? 'Unknown'}
                      {entry.publish?.account.name
                        ? ` as ${entry.publish.account.name}`
                        : ''}
                    </dd>
                  </div>
                  <div className="flex gap-1.5">
                    <dt className="text-muted">When</dt>
                    <dd className="text-foreground">
                      {entry.publish?.now
                        ? 'Right away'
                        : entry.publish?.at
                          ? longTime(entry.publish.at)
                          : 'A time that could not be read'}
                    </dd>
                  </div>
                </dl>
              </label>
              {reasons.map(reason => (
                <p
                  key={reason}
                  className="mt-1 text-rose-700 dark:text-rose-300"
                >
                  {reason}
                </p>
              ))}
              {entry.post && (
                <div className="mt-1.5">
                  <PostSummary post={entry.post} />
                </div>
              )}
            </li>
          ))}
        </ul>
        {replanning ? (
          <form
            className="mt-2.5 space-y-2"
            onSubmit={e => {
              e.preventDefault()
              const reason = plan.trim()
              if (reason)
                onRespond(approvalId, false, `Change the plan: ${reason}`)
            }}
          >
            <label htmlFor={`plan-${part.toolCallId}`} className="sr-only">
              What should change in the plan?
            </label>
            <textarea
              id={`plan-${part.toolCallId}`}
              autoFocus
              rows={2}
              maxLength={MAX_CHANGE_CHARS}
              value={plan}
              onChange={e => setPlan(e.target.value)}
              placeholder="What should change? For example: the second one on Thursday at 10:00."
              className={cn(FIELD_CLASS, 'min-h-14 w-full resize-none text-xs')}
            />
            <div className="flex gap-2">
              <Button
                type="submit"
                size="sm"
                disabled={!canRespond || !plan.trim()}
              >
                Send
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => setReplanning(false)}
              >
                Back
              </Button>
            </div>
          </form>
        ) : (
          <div className="mt-2.5 flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              disabled={!canRespond || going.length === 0}
              onClick={() =>
                onRespond(
                  approvalId,
                  true,
                  encodeApprovalChoices({
                    skip: rows
                      .filter(r => !r.included)
                      .map(r => r.entry.postId),
                    change: []
                  })
                )
              }
            >
              {now === going.length ? (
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
          </div>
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
                    className="text-brand-strong inline-flex items-center gap-0.5 underline underline-offset-2"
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
