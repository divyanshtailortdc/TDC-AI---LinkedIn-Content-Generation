'use client'

import { assistantRevisionProgress } from '@/app/(app)/assistant-actions'
import type { RevisionState } from '@/lib/assistant/progress'
import { ProgressBar } from '@/components/ui/meter'
import { StatusChip } from '@/components/ui/status-chip'
import { AlertCircle, Check, Loader2, PenLine, RefreshCw } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { FixChoice, fixSummary } from './fix-choice'
import {
  Card,
  Line,
  PostLinks,
  plural,
  record,
  strings,
  text,
  type ToolCardProps
} from './tool-line'
import { FAST_POLL_MS, usePoll } from './use-poll'

const stillRunning = (posts: RevisionState[]) =>
  posts.some(post => post.state === 'running')

/** waitForRevisions' result: the posts rewritten, the rewrites that failed, and the posts to fix again. */
function rewriteResult(posts: RevisionState[], fix: string[]) {
  return {
    posts: posts.flatMap(p =>
      p.state === 'done'
        ? [{ postId: p.postId, opening: p.opening, problems: p.problems }]
        : []
    ),
    failed: posts.flatMap(p =>
      p.state === 'failed' ? [{ postId: p.postId, error: p.error }] : []
    ),
    fix
  }
}

/**
 * Follows the rewrites revisePost started in the background. Once none is
 * still running, the posts with what the checks still find in each, and the
 * rewrites that failed, are the tool's result. If problems are left, the
 * user ticks the posts to fix again first (nothing is ticked for them).
 */
export function RevisionProgressCard({
  part,
  identityId,
  chatId,
  isNewest,
  busy,
  onOutput
}: ToolCardProps) {
  const postIds = strings(record(part.input).postIds)
  const idsKey = postIds.join(',')
  const open = part.state === 'input-available' && isNewest
  const answered = useRef(false)
  const { value: progress, problem } = usePoll({
    // Only once the reply has finished: Kavi can call the work and this
    // card in one step, and a check made before the work has started
    // would read it as already over.
    active: open && !busy,
    key: idsKey,
    load: () =>
      assistantRevisionProgress(
        identityId,
        chatId,
        idsKey.split(',').filter(Boolean)
      ),
    done: res => !stillRunning(res.posts),
    everyMs: FAST_POLL_MS
  })
  const done = progress !== undefined && !stillRunning(progress.posts)

  const flagged = (progress?.posts ?? []).flatMap(p =>
    p.state === 'done' && p.problems.length > 0 ? [p] : []
  )
  const answer = (fix: string[]) => {
    if (!progress || answered.current) return
    answered.current = true
    onOutput(part.toolCallId, 'waitForRevisions', rewriteResult(progress.posts, fix))
  }

  // Nothing to decide: no problems left in any post rewritten.
  useEffect(() => {
    if (!open || busy || !done || answered.current || !progress) return
    if (progress.posts.some(p => p.state === 'done' && p.problems.length > 0))
      return
    answered.current = true
    onOutput(part.toolCallId, 'waitForRevisions', rewriteResult(progress.posts, []))
  }, [open, busy, done, progress, onOutput, part.toolCallId])

  if (part.state === 'input-streaming')
    return (
      <Line icon={Loader2} spin>
        Following the rewrites…
      </Line>
    )

  if (part.state === 'output-available') {
    const output = record(part.output)
    const posts = Array.isArray(output.posts) ? output.posts.map(record) : []
    const failed = Array.isArray(output.failed) ? output.failed.length : 0
    const fixing = fixSummary(strings(output.fix))
    return (
      <div>
        <Line
          icon={posts.length ? Check : AlertCircle}
          tone={posts.length ? 'done' : 'error'}
        >
          {posts.length === 0
            ? 'No post could be rewritten.'
            : `Rewrote ${plural(posts.length, 'post')}${failed ? `; ${failed} could not be rewritten` : ''}`}
          {fixing && ` · ${fixing} again`}
        </Line>
        <PostLinks
          posts={posts.map(p => {
            const left = strings(p.problems).length
            return {
              postId: text(p.postId),
              label: text(p.opening) || 'The post',
              note: left
                ? `${plural(left, 'problem')} left`
                : 'Passes checks',
              noteTone: left ? 'warning' : 'success'
            }
          })}
        />
      </div>
    )
  }

  if (part.state !== 'input-available') return null
  if (!isNewest) return <Line icon={PenLine}>Not followed to the end.</Line>
  if (problem)
    return (
      <Line icon={AlertCircle} tone="error">
        {problem}
      </Line>
    )

  if (done && flagged.length > 0)
    return (
      <FixChoice
        title={postIds.length === 1 ? 'Post rewritten' : `${plural(postIds.length, 'post')} rewritten`}
        posts={flagged.map(p => ({
          postId: p.postId,
          label: p.opening || 'The post',
          problems: p.problems
        }))}
        passing={progress.posts.filter(p => p.state === 'done').length - flagged.length}
        busy={busy}
        onAnswer={answer}
      />
    )

  const finished = progress
    ? progress.posts.filter(p => p.state !== 'running').length
    : 0
  return (
    <Card
      label="Rewriting posts"
      icon={RefreshCw}
      title={postIds.length === 1 ? 'Rewriting the post' : 'Rewriting posts'}
      subtitle="Each post is rewritten and checked again. This takes a minute or so."
      status={
        <StatusChip tone="brand" spinning>
          {progress && postIds.length > 1
            ? `${finished} of ${postIds.length} done`
            : 'Working'}
        </StatusChip>
      }
    >
      <ProgressBar
        value={finished}
        max={Math.max(postIds.length, 1)}
        indeterminate={!progress || finished === 0}
        label="How many posts are rewritten"
      />
    </Card>
  )
}
