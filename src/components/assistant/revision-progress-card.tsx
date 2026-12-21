'use client'

import { assistantRevisionProgress } from '@/app/(app)/assistant-actions'
import type { RevisionState } from '@/lib/assistant/progress'
import { AlertCircle, Check, FileText, Loader2, PenLine } from 'lucide-react'
import Link from 'next/link'
import { useEffect, useRef } from 'react'
import {
  Card,
  Line,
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
      <div className="space-y-1">
        <Line
          icon={posts.length ? Check : AlertCircle}
          tone={posts.length ? 'done' : 'error'}
        >
          {posts.length === 0
            ? 'No post could be rewritten.'
            : `Rewrote ${posts.length} ${posts.length === 1 ? 'post' : 'posts'}${failed ? `; ${failed} could not be rewritten` : ''}`}
        </Line>
        {posts.length > 0 && (
          <ul className="border-border ml-1.5 space-y-1 border-l pl-3 text-xs">
            {posts.map(p => {
              const left = strings(p.problems).length
              return (
                <li
                  key={text(p.postId)}
                  className="flex min-w-0 items-baseline gap-1.5"
                >
                  <FileText
                    aria-hidden
                    className="text-muted h-3 w-3 shrink-0 self-center"
                  />
                  <Link
                    href={`/posts/${text(p.postId)}`}
                    className="text-brand-strong min-w-0 truncate hover:underline"
                  >
                    {text(p.opening) || 'The post'}
                  </Link>
                  <span
                    className={
                      left
                        ? 'shrink-0 text-amber-700 dark:text-amber-300'
                        : 'text-muted shrink-0'
                    }
                  >
                    {left
                      ? `${left} ${left === 1 ? 'problem' : 'problems'} left`
                      : 'passes the checks'}
                  </span>
                </li>
              )
            })}
          </ul>
        )}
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
    <Card label="Rewriting posts">
      <p className="text-foreground flex items-center gap-1.5 font-medium">
        <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" />
        Rewriting {postIds.length === 1 ? 'the post' : 'posts'}
        {progress && postIds.length > 1
          ? `: ${finished} of ${postIds.length} done`
          : '…'}
      </p>
      <p className="text-muted mt-1">
        Each post is rewritten and checked again. This takes a minute or so.
      </p>
    </Card>
  )
}
