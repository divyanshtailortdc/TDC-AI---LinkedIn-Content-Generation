import { cn } from '@/lib/cn'
import { FOCUS_RING, TONES, type Tone } from '@/components/ui/tone'
import type { DynamicToolUIPart, ToolUIPart } from 'ai'
import { Check, ChevronRight, FileText, type LucideIcon } from 'lucide-react'
import Link from 'next/link'
import type { ChangeEvent, ReactNode } from 'react'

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

export const plural = (n: number, one: string, many = `${one}s`) =>
  `${n} ${n === 1 ? one : many}`

/** The error a tool returned to the model ("not found", a bad address), if any. */
export function toolError(part: Part): string | null {
  if (part.state === 'output-error') return part.errorText
  if (part.state !== 'output-available') return null
  return text(record(part.output).error) || null
}

/** A link inside a card or line, in the one style the chat uses. */
export const LINK_CLASS = cn(
  'text-brand-strong font-medium underline decoration-brand/40 underline-offset-2 transition-colors hover:decoration-brand',
  FOCUS_RING,
  'rounded-sm'
)

const LINE_TONES = {
  plain: { well: 'bg-surface-hover text-muted', text: 'text-muted' },
  done: {
    well: cn(TONES.success.soft, TONES.success.text),
    text: 'text-foreground'
  },
  error: {
    well: cn(TONES.danger.soft, TONES.danger.text),
    text: TONES.danger.text
  }
} as const

/** The small icon square at the start of a line. */
function LineIcon({
  icon: Icon,
  spin,
  tone = 'plain'
}: {
  icon: LucideIcon
  spin?: boolean
  tone?: keyof typeof LINE_TONES
}) {
  return (
    <span
      aria-hidden
      className={cn(
        'flex h-5 w-5 shrink-0 items-center justify-center rounded-md',
        LINE_TONES[tone].well
      )}
    >
      <Icon className={cn('h-3 w-3', spin && 'animate-spin')} />
    </span>
  )
}

/** A one-line note in an answer: what Robin looked up or did. */
export function Line({
  icon,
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
    <div
      className={cn(
        'flex items-start gap-2 text-xs leading-5',
        LINE_TONES[tone ?? 'plain'].text
      )}
    >
      <LineIcon icon={icon} spin={spin} tone={tone} />
      <span className="min-w-0 flex-1">{children}</span>
    </div>
  )
}

/** A line that opens to show more: the pages a search found, the goals read. */
export function LineDetails({
  icon,
  summary,
  children
}: {
  icon: LucideIcon
  summary: ReactNode
  children?: ReactNode
}) {
  if (!children) return <Line icon={icon}>{summary}</Line>
  return (
    <details className="group text-xs leading-5">
      <summary
        className={cn(
          'text-muted hover:text-foreground flex cursor-pointer list-none items-start gap-2 rounded-md transition-colors [&::-webkit-details-marker]:hidden',
          FOCUS_RING
        )}
      >
        <LineIcon icon={icon} />
        <span className="min-w-0 flex-1">{summary}</span>
        <ChevronRight
          aria-hidden
          className="mt-1 h-3.5 w-3.5 shrink-0 transition-transform group-open:rotate-90"
        />
      </summary>
      <div className="border-border mt-1.5 ml-2.5 border-l pl-4">{children}</div>
    </details>
  )
}

/**
 * The frame of a card in an answer: a header (an icon, a title, a line under
 * it and a status), the body, and a row of buttons at the bottom.
 */
export function Card({
  label,
  icon: Icon,
  tone = 'brand',
  title,
  subtitle,
  status,
  footer,
  children
}: {
  /** What the card is, for screen readers. */
  label: string
  icon: LucideIcon
  tone?: Tone
  title: ReactNode
  subtitle?: ReactNode
  /** A StatusChip at the end of the header. */
  status?: ReactNode
  /** The card's buttons. */
  footer?: ReactNode
  children?: ReactNode
}) {
  return (
    <section
      role="group"
      aria-label={label}
      className="border-border bg-surface overflow-hidden rounded-xl border text-xs shadow-sm"
    >
      <header className="flex items-start gap-2.5 px-3.5 pt-3 pb-2.5">
        <span
          aria-hidden
          className={cn(
            'flex h-7 w-7 shrink-0 items-center justify-center rounded-lg',
            TONES[tone].soft,
            TONES[tone].text
          )}
        >
          <Icon className="h-3.5 w-3.5" />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="text-foreground text-[13px] leading-snug font-semibold">
            {title}
          </h3>
          {subtitle && (
            <p className="text-muted mt-0.5 leading-snug">{subtitle}</p>
          )}
        </div>
        {status && <div className="shrink-0 pt-0.5">{status}</div>}
      </header>
      {children && <div className="px-3.5 pb-3.5">{children}</div>}
      {footer && (
        <footer className="border-border bg-background/50 flex flex-wrap items-center gap-2 border-t px-3.5 py-2.5">
          {footer}
        </footer>
      )}
    </section>
  )
}

/** A box of notes in a tone: what the checks found, why a post cannot go out. */
export function Callout({
  tone,
  icon: Icon,
  title,
  children,
  className
}: {
  tone: Tone
  icon: LucideIcon
  title?: ReactNode
  children?: ReactNode
  className?: string
}) {
  return (
    <div
      className={cn(
        'flex items-start gap-2 rounded-lg border px-2.5 py-2 leading-relaxed',
        TONES[tone].border,
        TONES[tone].soft,
        className
      )}
    >
      <Icon
        aria-hidden
        className={cn('mt-0.5 h-3.5 w-3.5 shrink-0', TONES[tone].text)}
      />
      <div className="text-foreground min-w-0 flex-1">
        {title && <p className="font-medium">{title}</p>}
        {children}
      </div>
    </div>
  )
}

/**
 * A checkbox in the chat's style. The real input sits on top, unseen, so the
 * keyboard, screen readers and the label around it all work as usual.
 */
export function CheckBox({
  checked,
  disabled,
  onChange,
  label
}: {
  checked: boolean
  disabled?: boolean
  onChange: (e: ChangeEvent<HTMLInputElement>) => void
  /** For screen readers, when no label wraps it. */
  label?: string
}) {
  return (
    <span className="relative mt-px flex h-4 w-4 shrink-0">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={onChange}
        aria-label={label}
        className="peer absolute inset-0 z-10 m-0 cursor-pointer opacity-0 disabled:cursor-not-allowed"
      />
      <span
        aria-hidden
        className={cn(
          'flex h-4 w-4 items-center justify-center rounded-[5px] border transition-colors',
          'peer-focus-visible:ring-brand/40 peer-focus-visible:ring-2 peer-focus-visible:ring-offset-1 peer-focus-visible:ring-offset-transparent',
          checked
            ? 'border-brand bg-brand text-white'
            : 'border-muted/50 bg-background peer-hover:border-muted',
          disabled && 'opacity-50'
        )}
      >
        {checked && <Check className="h-3 w-3" strokeWidth={3} />}
      </span>
    </span>
  )
}

/** A choice that is on or off, as a small pill (a format to write in). */
export function ToggleChip({
  on,
  disabled,
  onClick,
  children
}: {
  on: boolean
  disabled?: boolean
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
        'inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50',
        FOCUS_RING,
        on
          ? 'border-brand/50 bg-brand/15 text-brand-strong'
          : 'border-border bg-background text-foreground hover:bg-surface-hover'
      )}
    >
      {on && <Check aria-hidden className="h-3 w-3" strokeWidth={3} />}
      {children}
    </button>
  )
}

/** A small text button inside a card: Pick top 3, Clear, Show full post. */
export function TextButton({
  onClick,
  disabled,
  children,
  className
}: {
  onClick: () => void
  disabled?: boolean
  children: ReactNode
  className?: string
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={e => {
        // Inside a label, a click would also tick its checkbox.
        e.preventDefault()
        onClick()
      }}
      className={cn(
        'text-brand-strong hover:bg-brand/10 inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50',
        FOCUS_RING,
        className
      )}
    >
      {children}
    </button>
  )
}

export type PostLinkItem = {
  postId: string
  label: string
  /** What the checks say, after the label. */
  note?: string
  noteTone?: Tone
}

/** The posts a card wrote or rewrote, each a link to its page. */
export function PostLinks({ posts }: { posts: PostLinkItem[] }) {
  if (posts.length === 0) return null
  return (
    <ul className="border-border bg-surface mt-1.5 ml-7 divide-border divide-y overflow-hidden rounded-lg border text-xs">
      {posts.map(p => (
        <li key={p.postId}>
          <Link
            href={`/posts/${p.postId}`}
            className={cn(
              'hover:bg-surface-hover flex min-w-0 items-center gap-2 px-2.5 py-2 transition-colors',
              FOCUS_RING
            )}
          >
            <FileText aria-hidden className="text-muted h-3.5 w-3.5 shrink-0" />
            <span className="text-foreground min-w-0 flex-1 truncate">
              {p.label}
            </span>
            {p.note && (
              <span
                className={cn(
                  'shrink-0 text-[11px] font-medium',
                  TONES[p.noteTone ?? 'neutral'].text
                )}
              >
                {p.note}
              </span>
            )}
          </Link>
        </li>
      ))}
    </ul>
  )
}
