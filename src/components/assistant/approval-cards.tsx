'use client'

import { assistantPostPreview } from '@/app/(app)/assistant-actions'
import { Button } from '@/components/button'
import { FIELD_CLASS } from '@/components/ui/field'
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
  text,
  toolError,
  type ToolCardProps
} from './tool-line'

type Preview = Extract<
  Awaited<ReturnType<typeof assistantPostPreview>>,
  { success: true }
>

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

/** The post as the server has it, for a card waiting on the user. */
function usePreview(
  identityId: string,
  postId: string,
  wanted: boolean,
  publish?: { when: string; timezone: string }
) {
  const [preview, setPreview] = useState<Preview>()
  const [problem, setProblem] = useState<string>()
  const when = publish?.when
  const zone = publish?.timezone
  useEffect(() => {
    if (!wanted || !postId) return
    let live = true
    assistantPostPreview(
      identityId,
      postId,
      when !== undefined && zone ? { when, timezone: zone } : undefined
    )
      .then(res => {
        if (!live) return
        if (res.success) setPreview(res)
        else setProblem(res.error)
      })
      .catch(() => live && setProblem('The post could not be loaded.'))
    return () => {
      live = false
    }
  }, [wanted, identityId, postId, when, zone])
  return { preview, problem }
}

function PostText({ post }: { post: Preview['post'] }) {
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
function Checks({ post }: { post: Preview['post'] }) {
  if (post.problems.length === 0)
    return (
      <p className="mt-2 flex items-center gap-1.5 text-emerald-700 dark:text-emerald-300">
        <Check aria-hidden className="h-3.5 w-3.5" />
        Passed the checks
        {post.warnings.length > 0 &&
          ` (${post.warnings.length} ${post.warnings.length === 1 ? 'note' : 'notes'})`}
      </p>
    )
  return (
    <div className="mt-2 rounded-lg border border-amber-300 bg-amber-50 p-2 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
      <p className="font-medium">
        The checks still find {post.problems.length}{' '}
        {post.problems.length === 1 ? 'problem' : 'problems'}:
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

/**
 * "User clicks Approve on the post?": the post and what the checks found,
 * from the server. Approve runs approvePost; Change it sends back what to
 * change, and Robin has the post rewritten and asks again.
 */
export function PostApprovalCard({
  part,
  identityId,
  isNewest,
  busy,
  onRespond
}: ToolCardProps) {
  const postId = text(record(part.input).postId)
  const asking = part.state === 'approval-requested'
  const { preview, problem } = usePreview(
    identityId,
    postId,
    asking && isNewest
  )
  const [changing, setChanging] = useState(false)
  const [change, setChange] = useState('')
  const canRespond = isNewest && !busy

  if (part.state === 'input-streaming' || part.state === 'input-available')
    return <Loading>Getting the post ready for your approval…</Loading>

  if (asking) {
    if (!isNewest)
      return (
        <Line icon={CircleSlash}>Not answered: the post was not approved.</Line>
      )
    if (problem)
      return (
        <Line icon={AlertCircle} tone="error">
          {problem}
        </Line>
      )
    if (!preview) return <Loading>Loading the post…</Loading>
    const { post } = preview
    const approvalId = part.approval.id
    return (
      <Card label="Approve this post">
        <p className="text-foreground font-medium">
          Approve this {post.format}?
        </p>
        <PostText post={post} />
        <Checks post={post} />
        <p className="text-muted mt-1.5">
          <Link
            href={`/posts/${post.id}`}
            className="text-brand-strong underline underline-offset-2"
          >
            Open the post
          </Link>{' '}
          to edit it yourself.
        </p>
        {changing ? (
          <form
            className="mt-2.5 space-y-2"
            onSubmit={e => {
              e.preventDefault()
              const reason = change.trim()
              if (reason) onRespond(approvalId, false, `Change it: ${reason}`)
            }}
          >
            <label htmlFor={`change-${part.toolCallId}`} className="sr-only">
              What should change?
            </label>
            <textarea
              id={`change-${part.toolCallId}`}
              autoFocus
              rows={2}
              maxLength={900}
              value={change}
              onChange={e => setChange(e.target.value)}
              placeholder="What should change? For example: shorter, and end with a question."
              className={cn(FIELD_CLASS, 'min-h-14 w-full resize-none text-xs')}
            />
            <div className="flex gap-2">
              <Button
                type="submit"
                size="sm"
                disabled={!canRespond || !change.trim()}
              >
                Rewrite it
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => setChanging(false)}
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
              disabled={!canRespond}
              onClick={() => onRespond(approvalId, true)}
            >
              {post.problems.length > 0 ? 'Approve anyway' : 'Approve'}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={!canRespond}
              onClick={() => setChanging(true)}
            >
              Change it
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

  const reason =
    part.state === 'approval-responded' || part.state === 'output-denied'
      ? part.approval.reason
      : undefined
  if (part.state === 'approval-responded' && part.approval.approved)
    return <Loading>Approving the post…</Loading>
  if (part.state === 'approval-responded' || part.state === 'output-denied')
    return (
      <Line icon={CircleSlash}>
        {reason
          ? `You asked for a change: ${reason.replace(/^Change it:\s*/, '')}`
          : 'Left the post for later'}
      </Line>
    )
  const error = toolError(part)
  if (error)
    return (
      <Line icon={AlertCircle} tone="error">
        Approving failed: {error}
      </Line>
    )
  return (
    <Line icon={Check} tone="done">
      Approved{' '}
      <Link
        href={`/posts/${postId}`}
        className="text-brand-strong underline underline-offset-2"
      >
        the post
      </Link>
    </Line>
  )
}

/**
 * "User clicks Approve to schedule or publish?": the post, the account it
 * goes out on and the time, all from the server. Approve runs publishPost
 * through Buffer; until then nothing is sent.
 */
export function PublishApprovalCard({
  part,
  identityId,
  isNewest,
  busy,
  onRespond
}: ToolCardProps) {
  const input = record(part.input)
  const postId = text(input.postId)
  const when = text(input.when)
  const asking = part.state === 'approval-requested'
  const [zone] = useState(browserTimeZone)
  const { preview, problem } = usePreview(
    identityId,
    postId,
    asking && isNewest,
    { when, timezone: zone }
  )
  const canRespond = isNewest && !busy
  const now = when.trim().toLowerCase() === 'now'

  if (part.state === 'input-streaming' || part.state === 'input-available')
    return <Loading>Getting the post ready to publish…</Loading>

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
    if (!preview?.publish) return <Loading>Loading the post…</Loading>
    const { post, publish } = preview
    const approvalId = part.approval.id
    const notApproved = post.status !== 'approved'
    const blocked = notApproved || publish.badTime || !publish.account.ready
    return (
      <Card label={now ? 'Publish this post' : 'Schedule this post'}>
        <p className="text-foreground font-medium">
          {now ? 'Publish' : 'Schedule'} this {post.format}
          {now ? ' now?' : '?'}
        </p>
        <dl className="mt-1.5 space-y-0.5">
          <div className="flex gap-1.5">
            <dt className="text-muted">On</dt>
            <dd className="text-foreground">
              {post.platform}
              {publish.account.name ? ` as ${publish.account.name}` : ''},
              through Buffer
            </dd>
          </div>
          <div className="flex gap-1.5">
            <dt className="text-muted">When</dt>
            <dd className="text-foreground">
              {now
                ? 'Right away'
                : publish.at
                  ? longTime(publish.at)
                  : 'A time that could not be read'}
            </dd>
          </div>
        </dl>
        {publish.account.problem && (
          <p className="mt-1.5 text-rose-700 dark:text-rose-300">
            {publish.account.problem}
          </p>
        )}
        {notApproved && (
          <p className="mt-1.5 text-rose-700 dark:text-rose-300">
            This post is not approved yet, so it cannot be published.
          </p>
        )}
        {publish.badTime && (
          <p className="mt-1.5 text-rose-700 dark:text-rose-300">
            Ask Robin again with the date and time you want.
          </p>
        )}
        <details className="mt-1.5">
          <summary className="text-brand-strong cursor-pointer">
            Show the post
          </summary>
          <PostText post={post} />
        </details>
        <div className="mt-2.5 flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            disabled={!canRespond || blocked}
            onClick={() => onRespond(approvalId, true)}
          >
            {now ? (
              <Send aria-hidden className="h-3.5 w-3.5" />
            ) : (
              <CalendarClock aria-hidden className="h-3.5 w-3.5" />
            )}
            {now ? 'Publish now' : 'Schedule'}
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
    return <Loading>{now ? 'Publishing…' : 'Scheduling…'}</Loading>
  if (part.state === 'approval-responded' || part.state === 'output-denied')
    return <Line icon={CircleSlash}>Not published</Line>
  const error = toolError(part)
  if (error)
    return (
      <Line icon={AlertCircle} tone="error">
        {now ? 'Publishing' : 'Scheduling'} failed: {error}
      </Line>
    )
  const output = record(part.output)
  const status = text(output.status)
  const postUrl = text(output.postUrl)
  if (status === 'published')
    return (
      <Line icon={Check} tone="done">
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
  if (status === 'scheduled' && text(output.scheduledAt))
    return (
      <Line icon={CalendarClock} tone="done">
        Scheduled for {longTime(text(output.scheduledAt))}
      </Line>
    )
  return (
    <Line icon={Send} tone="done">
      Sent to Buffer: it is being published
    </Line>
  )
}
