import { cn } from '@/lib/cn'
import type { DynamicToolUIPart, ToolUIPart } from 'ai'
import type { LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'

/** The pieces every tool card in Robin's chat shares. */

export type Part = ToolUIPart | DynamicToolUIPart

export interface ToolCardProps {
  part: Part
  /** The identity the chat is for. */
  identityId: string
  /** The chat the card is in. */
  chatId: string
  /** The newest message: only its cards can still be answered. */
  isNewest: boolean
  /** Robin is answering right now. */
  busy: boolean
  /** Answers an approval card; a reason with a refusal says what to change. */
  onRespond: (approvalId: string, approved: boolean, reason?: string) => void
  /** Gives a browser-answered tool (pickIdeas, waitForPosts, waitForRevisions) its result. */
  onOutput: (toolCallId: string, tool: string, output: unknown) => void
}

export const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
export const text = (value: unknown) => (typeof value === 'string' ? value : '')
export const strings = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((v): v is string => typeof v === 'string')
    : []

/** The error a tool returned to the model ("not found", a bad address), if any. */
export function toolError(part: Part): string | null {
  if (part.state === 'output-error') return part.errorText
  if (part.state !== 'output-available') return null
  return text(record(part.output).error) || null
}

/** A one-line note in an answer: what Robin looked up or did. */
export function Line({
  icon: Icon,
  spin,
  tone,
  children
}: {
  icon: LucideIcon
  spin?: boolean
  tone?: 'done' | 'error'
  children: ReactNode
}) {
  return (
    <p
      className={cn(
        'flex items-start gap-1.5 text-xs',
        tone === 'error'
          ? 'text-rose-700 dark:text-rose-300'
          : tone === 'done'
            ? 'text-foreground'
            : 'text-muted'
      )}
    >
      <Icon
        aria-hidden
        className={cn('mt-px h-3.5 w-3.5 shrink-0', spin && 'animate-spin')}
      />
      <span className="min-w-0">{children}</span>
    </p>
  )
}

/** The frame of a card that asks the user something. */
export function Card({
  label,
  children
}: {
  label: string
  children: ReactNode
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="border-border bg-background rounded-xl border p-3 text-xs"
    >
      {children}
    </div>
  )
}
