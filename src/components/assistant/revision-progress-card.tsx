'use client'

import { assistantRevisionProgress } from '@/app/(app)/assistant-actions'
import type { RevisionState } from '@/lib/assistant/progress'
import { ProgressBar } from '@/components/ui/meter'
import { StatusChip } from '@/components/ui/status-chip'
import { AlertCircle, Check, Loader2, PenLine, RefreshCw } from 'lucide-react'
import { useEffect, useRef } from 'react'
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
import { usePoll } from './use-poll'

const stillRunning = (posts: RevisionState[]) =>
  posts.some(post => post.state === 'running')

/**
 * Follows the rewrites revisePost started in the background. Once none is
 * still running, the posts with what the checks still find in each, and the
 * rewrites that failed, are the tool's result.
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
    // Only once the reply has finished: Robin can call the work and this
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
    done: res => !stillRunning(res.posts)
  })
  const done = progress !== undefined && !stillRunning(progress.posts)

  useEffect(() => {
    if (!open || busy || !done || answered.current || !progress) return
    answered.current = true
    onOutput(part.toolCallId, 'waitForRevisions', {
      posts: progress.posts.flatMap(p =>
        p.state === 'done'
          ? [{ postId: p.postId, opening: p.opening, problems: p.problems }]
          : []
      ),
      failed: progress.posts.flatMap(p =>
        p.state === 'failed' ? [{ postId: p.postId, error: p.error }] : []
      )
    })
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
    return (
      <div>
        <Line
          icon={posts.length ? Check : AlertCircle}
          tone={posts.length ? 'done' : 'error'}
        >
          {posts.length === 0
            ? 'No post could be rewritten.'
            : `Rewrote ${plural(posts.length, 'post')}${failed ? `; ${failed} could not be rewritten` : ''}`}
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
