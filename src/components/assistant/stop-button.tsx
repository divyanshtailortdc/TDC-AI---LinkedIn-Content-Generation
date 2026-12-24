import { FOCUS_RING, TONES } from '@/components/ui/tone'
import { cn } from '@/lib/cn'
import { Loader2, Square } from 'lucide-react'

/** Stops the background work a card follows: an idea run, posts being written. */
export function StopButton({
  stopping,
  disabled = false,
  title,
  onClick
}: {
  stopping: boolean
  disabled?: boolean
  title?: string
  /** Left out inside a ConfirmPopover, which takes the click. */
  onClick?: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled || stopping}
      title={title}
      className={cn(
        'inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-3 text-[13px] font-medium transition-colors hover:bg-rose-500/10 disabled:cursor-not-allowed disabled:opacity-60',
        TONES.danger.border,
        TONES.danger.text,
        FOCUS_RING
      )}
    >
      {stopping ? (
        <Loader2
          aria-hidden
          className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none"
        />
      ) : (
        <Square aria-hidden className="h-3 w-3 fill-current" />
      )}
      {stopping ? 'Stopping…' : 'Stop'}
    </button>
  )
}
