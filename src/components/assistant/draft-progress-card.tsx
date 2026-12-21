'use client'

import { assistantDraftProgress } from '@/app/(app)/assistant-actions'
import { AlertCircle, Check, FileText, Loader2 } from 'lucide-react'
import Link from 'next/link'
import { useEffect, useRef } from 'react'
import { draftIdeaSettled, draftProgressSettled } from '@/lib/assistant/progress'
import {
  Card,
  Line,
  record,
  strings,
  text,
  type ToolCardProps
} from './tool-line'
import { usePoll } from './use-poll'

type WrittenPost = {
  postId: string
  format: string
  opening: string
  problems: string[]
}

/**
 * Follows the posts writePosts started. It waits until each idea has a post
 * or a reported failure, then gives the results to Robin to review.
 */
export function DraftProgressCard({
  part,
  identityId,
  isNewest,
  busy,
  onOutput
}: ToolCardProps) {
  const ideaIds = strings(record(part.input).ideaIds)
  const idsKey = ideaIds.join(',')
  const open = part.state === 'input-available' && isNewest
  const answered = useRef(false)
  // When the card first saw each idea approved with no error, so it stops
  // waiting on one whose error never comes (draftIdeaSettled).
  const approvedSince = useRef(new Map<string, number>())
  const { value: progress, problem } = usePoll({
    // Only once the reply has finished: Robin can call the work and this
    // card in one step, and a check made before the work has started
    // would read it as already over.
    active: open && !busy,
    key: idsKey,
    load: async () => {
      const res = await assistantDraftProgress(
        identityId,
        idsKey.split(',').filter(Boolean)
      )
      if (!res.success) return res
      const now = Date.now()
      const since = approvedSince.current
      return {
        ...res,
        ideas: res.ideas.map(idea => {
          if (idea.status !== 'approved' || idea.error) {
            since.delete(idea.id)
            return idea
          }
          const first = since.get(idea.id) ?? now
          since.set(idea.id, first)
          return { ...idea, approvedForMs: now - first }
        })
      }
    },
    done: res => draftProgressSettled(res.ideas)
  })
  const done =
    progress !== undefined && draftProgressSettled(progress.ideas)

  useEffect(() => {
    if (!open || busy || !done || answered.current || !progress) return
    answered.current = true
    const found = new Map(progress.ideas.map(idea => [idea.id, idea]))
    onOutput(part.toolCallId, 'waitForPosts', {
      posts: progress.posts.slice(0, 40),
      failed: idsKey
        .split(',')
        .filter(Boolean)
        .filter(id => !progress.posts.some(p => p.ideaId === id))
        .map(id => ({
          ideaId: id,
          error:
            found.get(id)?.error ??
            (found.has(id)
              ? 'It could not be written.'
              : 'This idea was not found.')
        }))
    })
  }, [open, busy, done, progress, idsKey, onOutput, part.toolCallId])

  if (part.state === 'input-streaming')
    return (
      <Line icon={Loader2} spin>
        Following the writing…
      </Line>
    )

  if (part.state === 'output-available') {
    const output = record(part.output)
    const posts = (Array.isArray(output.posts) ? output.posts : []).map(
      p => record(p) as unknown as WrittenPost
    )
    const failed = Array.isArray(output.failed) ? output.failed.length : 0
    return (
      <div className="space-y-1">
        <Line
          icon={posts.length ? Check : AlertCircle}
          tone={posts.length ? 'done' : 'error'}
        >
          {posts.length === 0
            ? 'No post could be written.'
            : `${posts.length} ${posts.length === 1 ? 'post' : 'posts'} written${failed ? `; ${failed} ${failed === 1 ? 'idea' : 'ideas'} could not be written` : ''}`}
        </Line>
        {posts.length > 0 && (
          <ul className="border-border ml-1.5 space-y-1 border-l pl-3 text-xs">
            {posts.map(p => (
              <li
                key={p.postId}
                className="flex min-w-0 items-baseline gap-1.5"
              >
                <FileText
                  aria-hidden
                  className="text-muted h-3 w-3 shrink-0 self-center"
                />
                <Link
                  href={`/posts/${p.postId}`}
                  className="text-brand-strong min-w-0 truncate hover:underline"
                >
                  {text(p.format)}: {text(p.opening)}
                </Link>
                {Array.isArray(p.problems) && p.problems.length > 0 && (
                  <span className="shrink-0 text-amber-700 dark:text-amber-300">
                    {p.problems.length}{' '}
                    {p.problems.length === 1 ? 'problem' : 'problems'}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    )
  }

  if (part.state !== 'input-available') return null
  if (!isNewest) return <Line icon={FileText}>Not followed to the end.</Line>
  if (problem)
    return (
      <Line icon={AlertCircle} tone="error">
        {problem}
      </Line>
    )

  const finished = progress
    ? progress.ideas.filter(draftIdeaSettled).length
    : 0
  return (
    <Card label="Writing posts">
      <p className="text-foreground flex items-center gap-1.5 font-medium">
        <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" />
        Writing posts
        {progress
          ? `: ${finished} of ${progress.ideas.length} ${progress.ideas.length === 1 ? 'idea' : 'ideas'} done`
          : '…'}
      </p>
      <p className="text-muted mt-1">
        Each post is written from its idea and checked against the
        platform&apos;s rules. This takes a minute or two per idea.
      </p>
    </Card>
  )
}
