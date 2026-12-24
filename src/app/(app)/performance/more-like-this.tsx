'use client'

import { Button } from '@/components/button'
import { PlatformMark } from '@/components/platform-mark'
import { markDataChanged } from '@/components/refresh-on-back'
import { showToast } from '@/components/toast-notification'
import { FOCUS_RING } from '@/components/ui/tone'
import { cn } from '@/lib/cn'
import type { FormatId } from '@/lib/formats'
import type { PlatformId } from '@/lib/platforms'
import { CheckCircle2 } from 'lucide-react'
import Link from 'next/link'
import { useId, useState } from 'react'
import { writeMoreLikeThis } from './actions'

/** A format the identity writes for, as the picker lists it. */
export type FormatOption = { id: FormatId; label: string; platform: PlatformId }

type Mode = 'like' | 'adapt'

const MODES: Record<Mode, { label: string; hint: string }> = {
  like: {
    label: 'A new post like it',
    hint: 'Built the same way (its kind of opening, flow and length) with a different story or example.'
  },
  adapt: {
    label: 'This post on another platform',
    hint: 'The same story and point, rewritten for each platform you pick.'
  }
}

/**
 * "More like this" for a post that did better than usual: a new post built
 * the same way, or the same post for other platforms. Posts are written in
 * the background and land on Social Media Posts like any others.
 */
export function MoreLikeThisForm({
  accountId,
  postId,
  platform,
  formats,
  onDone
}: {
  accountId: string
  postId: string
  /** The platform the post went out on. */
  platform: PlatformId
  formats: FormatOption[]
  onDone: () => void
}) {
  const groupId = useId()
  const elsewhere = formats.filter(f => f.platform !== platform)
  const [mode, setMode] = useState<Mode>('like')
  const choices = mode === 'adapt' ? elsewhere : formats
  const defaultsFor = (m: Mode) => {
    const list = m === 'adapt' ? elsewhere : formats
    const first = m === 'adapt' ? list[0] : (list.find(f => f.platform === platform) ?? list[0])
    return first ? [first.id] : []
  }
  const [chosen, setChosen] = useState<FormatId[]>(() => defaultsFor('like'))
  const [busy, setBusy] = useState(false)
  const [started, setStarted] = useState<string | null>(null)

  const switchMode = (m: Mode) => {
    setMode(m)
    setChosen(defaultsFor(m))
  }
  const toggle = (id: FormatId) =>
    setChosen(list => (list.includes(id) ? list.filter(f => f !== id) : [...list, id]))

  const submit = async () => {
    setBusy(true)
    const res = await writeMoreLikeThis({ accountId, postId, mode, formats: chosen }).catch(() => ({
      success: false as const,
      error: 'The post could not be started. Please try again.'
    }))
    setBusy(false)
    if (!res.success) {
      showToast({ type: 'error', title: 'Not started', message: res.error })
      return
    }
    markDataChanged()
    setStarted(res.title)
  }

  if (started) {
    return (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
        <CheckCircle2 aria-hidden className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
        <span className="text-foreground min-w-0">
          Writing “{started}”. It shows on{' '}
          <Link href="/posts" className={cn('rounded underline underline-offset-2', FOCUS_RING)}>
            Social Media Posts
          </Link>{' '}
          for review when it is ready.
        </span>
        <Button size="sm" variant="secondary" onClick={onDone} className="ml-auto">
          Close
        </Button>
      </div>
    )
  }

  return (
    <form
      onSubmit={e => {
        e.preventDefault()
        void submit()
      }}
      className="space-y-3"
    >
      <fieldset>
        <legend className="text-muted mb-1.5 text-xs font-semibold tracking-wide uppercase">Write</legend>
        <div className="flex flex-col gap-1.5 sm:flex-row sm:gap-4">
          {(Object.keys(MODES) as Mode[]).map(m => {
            const disabled = m === 'adapt' && elsewhere.length === 0
            return (
              <label
                key={m}
                className={cn('flex items-start gap-2 text-sm', disabled ? 'opacity-50' : 'cursor-pointer')}
                title={disabled ? 'Turn on another platform under Identity → Preferences first.' : undefined}
              >
                <input
                  type="radio"
                  name={groupId}
                  value={m}
                  checked={mode === m}
                  disabled={disabled}
                  onChange={() => switchMode(m)}
                  className="accent-brand mt-0.5"
                />
                <span>
                  <span className="text-foreground font-medium">{MODES[m].label}</span>
                  <span className="text-muted block text-xs">{MODES[m].hint}</span>
                </span>
              </label>
            )
          })}
        </div>
      </fieldset>
      <fieldset>
        <legend className="text-muted mb-1.5 text-xs font-semibold tracking-wide uppercase">For</legend>
        <div className="flex flex-wrap gap-2">
          {choices.map(f => (
            <label
              key={f.id}
              className={cn(
                'border-border flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium',
                chosen.includes(f.id) ? 'bg-brand/10 border-brand/40 text-foreground' : 'text-muted hover:bg-surface-hover'
              )}
            >
              <input
                type="checkbox"
                checked={chosen.includes(f.id)}
                onChange={() => toggle(f.id)}
                className="accent-brand"
              />
              <PlatformMark platform={f.platform} colored className="h-3.5 w-3.5" />
              {f.label}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" loading={busy} disabled={chosen.length === 0}>
          Write it
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={onDone} disabled={busy}>
          Cancel
        </Button>
        <span className="text-muted text-xs">Uses AI, like Create posts.</span>
      </div>
    </form>
  )
}
