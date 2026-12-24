'use client'

import { ASSISTANT_NAME } from '@/lib/assistant/name'
import { Button } from '@/components/button'
import { StatusChip } from '@/components/ui/status-chip'
import { cn } from '@/lib/cn'
import { AlertTriangle, ArrowUpRight, Wrench } from 'lucide-react'
import Link from 'next/link'
import { useState } from 'react'
import { FieldError } from './generation-check'
import { Card, CheckBox, LINK_CLASS, TextButton, plural } from './tool-line'

export interface FixablePost {
  postId: string
  /** The format and the post's opening. */
  label: string
  problems: string[]
}

/**
 * The user decides which posts with problems Kavi fixes: nothing is ticked
 * for them. Fix sends the ticked posts as the card's `fix`; the server lets
 * Kavi rewrite exactly those, once each, with the problems the checks find
 * (src/lib/assistant/rewrite-approvals.ts). Keep as they are fixes none.
 */
export function FixChoice({
  title,
  posts,
  passing,
  busy,
  onAnswer
}: {
  title: string
  /** The posts the checks found problems in. */
  posts: FixablePost[]
  /** How many posts passed the checks. */
  passing: number
  busy: boolean
  onAnswer: (fix: string[]) => void
}) {
  const [ticked, setTicked] = useState<string[]>([])
  const [tried, setTried] = useState(false)
  const toggle = (id: string) =>
    setTicked(now =>
      now.includes(id) ? now.filter(x => x !== id) : [...now, id]
    )
  const all = ticked.length === posts.length

  return (
    <Card
      label="Choose posts to fix"
      icon={Wrench}
      tone="warning"
      title={title}
      subtitle={`The checks found problems in ${plural(posts.length, 'post')}${passing ? `; ${plural(passing, 'post')} passed` : ''}. Tick the ones ${ASSISTANT_NAME} should fix.`}
      status={
        <StatusChip tone={ticked.length ? 'brand' : 'neutral'}>
          {ticked.length} of {posts.length} to fix
        </StatusChip>
      }
      footer={
        <>
          <Button
            type="button"
            size="sm"
            disabled={busy}
            onClick={() =>
              ticked.length > 0 ? onAnswer(ticked) : setTried(true)
            }
          >
            <Wrench aria-hidden className="h-3.5 w-3.5" />
            {ticked.length > 0 ? `Fix ${plural(ticked.length, 'post')}` : 'Fix'}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={() => onAnswer([])}
          >
            Keep as they are
          </Button>
        </>
      }
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-muted text-[11px]">
          Fixing rewrites the post; the old text stays in its versions.
        </span>
        <TextButton
          disabled={busy}
          onClick={() => setTicked(all ? [] : posts.map(p => p.postId))}
        >
          {all ? 'Clear' : 'Tick all'}
        </TextButton>
      </div>
      <ul className="space-y-2">
        {posts.map(post => {
          const on = ticked.includes(post.postId)
          return (
            <li
              key={post.postId}
              className={cn(
                'rounded-lg border p-3 transition-colors',
                on ? 'border-brand/50 bg-brand/[0.06]' : 'border-border bg-background/60'
              )}
            >
              <label className="flex cursor-pointer gap-3">
                <CheckBox
                  checked={on}
                  disabled={busy}
                  onChange={() => toggle(post.postId)}
                  label="Fix this post"
                />
                <span className="min-w-0 flex-1">
                  <span className="text-foreground line-clamp-2 text-[13px] leading-snug font-medium">
                    {post.label}
                  </span>
                  <span className="text-muted mt-1.5 flex items-start gap-1.5 text-[11px] leading-snug">
                    <AlertTriangle
                      aria-hidden
                      className="mt-px h-3 w-3 shrink-0 text-amber-600 dark:text-amber-400"
                    />
                    <span>
                      {post.problems.slice(0, 3).join(' · ')}
                      {post.problems.length > 3 &&
                        ` · and ${post.problems.length - 3} more`}
                    </span>
                  </span>
                </span>
              </label>
              <Link
                href={`/posts/${post.postId}`}
                className={cn(LINK_CLASS, 'mt-1.5 ml-7 inline-flex items-center gap-0.5 text-[11px]')}
              >
                Open the post
                <ArrowUpRight aria-hidden className="h-3 w-3" />
              </Link>
            </li>
          )
        })}
      </ul>
      {tried && ticked.length === 0 && (
        <FieldError>Tick at least one post to fix, or keep them as they are.</FieldError>
      )}
    </Card>
  )
}

/** What the user chose on the fix card, once answered. */
export function fixSummary(fix: string[]): string | null {
  return fix.length > 0 ? `You chose to fix ${plural(fix.length, 'post')}` : null
}
