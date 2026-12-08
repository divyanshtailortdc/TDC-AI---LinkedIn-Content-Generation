'use client'

import { Button } from '@/components/button'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { showToast } from '@/components/toast-notification'
import { StatusChip } from '@/components/ui/status-chip'
import { cn } from '@/lib/cn'
import type { PublishingProviderId } from '@/lib/publishing/status'
import { ArrowLeftRight } from 'lucide-react'
import { useId, useState } from 'react'
import { switchProvider } from './postiz-actions'

const NAMES: Record<PublishingProviderId, string> = { buffer: 'Buffer', postiz: 'Postiz' }

export type ProviderState = {
  id: PublishingProviderId
  /** Set up on this server. */
  available: boolean
  /** The user's connection to it works. */
  connected: boolean
}

/**
 * Which service the user's posts go out through: Buffer or Postiz, never
 * both. Switching is explicit and confirmed; the server checks again that
 * the page's view of the active provider is still current.
 */
export function ProviderSection({
  active,
  providers
}: {
  active: PublishingProviderId
  providers: ProviderState[]
}) {
  const titleId = useId()
  const [target, setTarget] = useState<PublishingProviderId | null>(null)
  const [pending, setPending] = useState(false)

  const confirm = async () => {
    if (!target) return
    setPending(true)
    const res = await switchProvider(active, target).catch(() => ({
      success: false as const,
      error: 'The provider could not be changed. Please try again.'
    }))
    setPending(false)
    setTarget(null)
    if (!res.success) {
      showToast({ type: 'error', title: 'Provider not changed', message: res.error })
      return
    }
    showToast({
      type: 'success',
      title: `Publishing through ${NAMES[target]}`,
      message:
        res.cancelled > 0
          ? `${res.cancelled} waiting ${res.cancelled === 1 ? 'post was' : 'posts were'} cancelled: publish or schedule ${res.cancelled === 1 ? 'it' : 'them'} again.`
          : undefined
    })
  }

  return (
    <section
      aria-labelledby={titleId}
      className="border-border bg-surface rounded-2xl border p-5 shadow-xs"
    >
      <h2 id={titleId} className="text-foreground flex items-center gap-2.5 text-base font-semibold">
        <span className="bg-accent/10 rounded-lg p-1.5">
          <ArrowLeftRight aria-hidden className="text-accent h-4 w-4" />
        </span>
        Publishing provider
      </h2>
      <p className="text-muted mt-1 text-xs leading-relaxed">
        Your posts go out through one service at a time, for all your
        identities. Both keep their connected accounts; only the active one
        publishes.
      </p>
      <ul className="mt-4 grid gap-3 sm:grid-cols-2">
        {providers.map(p => {
          const isActive = p.id === active
          return (
            <li
              key={p.id}
              className={cn(
                'flex items-center justify-between gap-3 rounded-xl border px-4 py-3',
                isActive ? 'border-accent/50 bg-accent/5' : 'border-border'
              )}
            >
              <div className="min-w-0">
                <p className="text-foreground text-sm font-medium">{NAMES[p.id]}</p>
                <div className="mt-1">
                  {isActive ? (
                    <StatusChip tone={p.connected ? 'success' : 'warning'}>
                      {p.connected ? 'Active' : 'Active · not connected'}
                    </StatusChip>
                  ) : !p.available ? (
                    <StatusChip tone="neutral">Not set up</StatusChip>
                  ) : (
                    <StatusChip tone="neutral">
                      {p.connected ? 'Connected · inactive' : 'Not connected · inactive'}
                    </StatusChip>
                  )}
                </div>
              </div>
              {!isActive && p.available && (
                <Button
                  variant="secondary"
                  size="sm"
                  aria-haspopup="dialog"
                  onClick={() => setTarget(p.id)}
                  disabled={p.id === 'postiz' && !p.connected}
                  title={
                    p.id === 'postiz' && !p.connected
                      ? 'Connect Postiz below first'
                      : undefined
                  }
                >
                  Switch to {NAMES[p.id]}
                </Button>
              )}
            </li>
          )
        })}
      </ul>

      {target && (
        <ConfirmDialog
          title={`Publish through ${NAMES[target]}?`}
          description={
            <>
              From now on, posts go out through{' '}
              <span className="text-foreground font-medium">{NAMES[target]}</span>{' '}
              for all your identities, to the accounts connected on its card.
              Posts scheduled or queued through {NAMES[active]} that have not
              gone out yet are cancelled, and its auto-publishing turns off.
              Nothing is deleted: your {NAMES[active]} accounts stay connected,
              and you can switch back at any time.
            </>
          }
          confirmLabel={`Switch to ${NAMES[target]}`}
          pendingLabel="Switching…"
          pending={pending}
          onCancel={() => setTarget(null)}
          onConfirm={confirm}
        />
      )}
    </section>
  )
}
