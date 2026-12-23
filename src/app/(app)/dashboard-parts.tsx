'use client'

import { ASSISTANT_NAME } from '@/lib/assistant/name'
import { openAssistant } from '@/components/assistant/open-assistant'
import { PlatformMark } from '@/components/platform-mark'
import { FOCUS_RING } from '@/components/ui/tone'
import { StatusChip } from '@/components/ui/status-chip'
import { localDay } from '@/lib/calendar'
import { cn } from '@/lib/cn'
import { useHasMounted } from '@/lib/hooks/use-has-mounted'
import { PLATFORMS } from '@/lib/platforms'
import { ChevronRight, Sparkles } from 'lucide-react'
import { IntentLink } from '@/components/intent-link'
import type { UpNextPost } from './dashboard-data'
import { clockTime, shiftDay, STAGES } from './schedule/post-stage'

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'
]

/** "Thu 19 Dec" for a YYYY-MM-DD day, the same on the server and in the browser. */
function shortDay(day: string): string {
  const date = new Date(`${day}T00:00:00Z`)
  return `${WEEKDAYS[date.getUTCDay()]} ${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`
}

/**
 * The posts planned for the coming days, soonest first, each opening the
 * post. "Today", "Tomorrow" and a missed day are read on the viewer's clock,
 * so they appear once the page is mounted; until then the date shows.
 */
export function UpNextList({ posts }: { posts: UpNextPost[] }) {
  const mounted = useHasMounted()
  const today = mounted ? localDay() : null
  return (
    <ul className="divide-border divide-y">
      {posts.map(post => {
        const missed = today !== null && post.plannedFor < today
        const when =
          today === null
            ? shortDay(post.plannedFor)
            : post.plannedFor === today
              ? 'Today'
              : post.plannedFor === shiftDay(today, 1)
                ? 'Tomorrow'
                : shortDay(post.plannedFor)
        const stage = STAGES[post.stage]
        return (
          <li key={post.id}>
            <IntentLink
              href={`/posts/${post.id}`}
              className={cn(
                'hover:bg-surface-hover group flex items-center gap-3 px-5 py-3 transition-colors',
                FOCUS_RING
              )}
            >
              <div className="w-20 shrink-0">
                <p
                  className={cn(
                    'text-xs font-semibold',
                    missed ? 'text-red-600 dark:text-red-400' : 'text-foreground'
                  )}
                >
                  {when}
                </p>
                <p className="text-muted text-[11px] tabular-nums">
                  {missed
                    ? 'Missed its day'
                    : mounted && post.queuedAt
                      ? `at ${clockTime(post.queuedAt)}`
                      : ' '}
                </p>
              </div>
              <PlatformMark
                platform={post.platform}
                className="h-4 w-4 shrink-0"
              />
              <span className="sr-only">{PLATFORMS[post.platform]?.name}:</span>
              <p className="text-foreground min-w-0 flex-1 truncate text-sm">
                {post.hook}
              </p>
              <StatusChip tone={stage.tone} size="xs" className="hidden sm:inline-flex">
                {stage.label}
              </StatusChip>
              <ChevronRight
                aria-hidden
                className="text-muted h-4 w-4 shrink-0 transition-transform group-hover:translate-x-0.5"
              />
            </IntentLink>
          </li>
        )
      })}
    </ul>
  )
}

/** Quick action that opens the assistant at the side of the page. */
export function AskAssistantAction({ className }: { className?: string }) {
  return (
    <button
      type="button"
      onClick={openAssistant}
      className={cn(className, 'w-full text-left')}
    >
      <span className="bg-brand/10 text-brand flex h-9 w-9 shrink-0 items-center justify-center rounded-lg">
        <Sparkles aria-hidden className="h-4 w-4" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="text-foreground block text-sm font-medium">
          Ask {ASSISTANT_NAME}
        </span>
        <span className="text-muted block text-xs">
          Tell the assistant what you need, in your own words
        </span>
      </span>
      <ChevronRight aria-hidden className="text-muted h-4 w-4 shrink-0" />
    </button>
  )
}
