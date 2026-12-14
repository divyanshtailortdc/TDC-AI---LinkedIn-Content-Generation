'use client'

import { Button, buttonClassName } from '@/components/button'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { FormAlert } from '@/components/form-alert'
import { PlatformMark } from '@/components/platform-mark'
import { showToast } from '@/components/toast-notification'
import { StatusChip } from '@/components/ui/status-chip'
import { formatRelativeDate } from '@/lib/format-date'
import { useHasMounted } from '@/lib/hooks/use-has-mounted'
import { initialsOf } from '@/lib/initials'
import type { BundleAccountSummary, BundleSummary } from '@/lib/publishing/bundle/connection'
import {
  BUNDLE_CONNECT_OPTIONS,
  type BundleConnectOption,
  bundlePlatformOf,
  reconnectsInPlace
} from '@/lib/publishing/bundle/networks'
import { Link2, Plus, RefreshCw, RotateCcw, Unplug } from 'lucide-react'
import { useEffect, useId, useState } from 'react'
import {
  chooseBundleAccountChannel,
  disconnectBundleSocialAccount,
  syncBundleAccounts
} from './bundle-actions'

/** A route, not a page: the form post redirects to the platform's sign-in. */
const CONNECT_URL = '/api/integrations/bundle/connect'

type Notice = { variant: 'success' | 'error' | 'info'; message: string } | null

const STATUS = {
  ready: { label: 'Ready to publish', tone: 'success' },
  choose_channel: { label: 'Choose a page', tone: 'warning' },
  needs_reconnect: { label: 'Needs reconnecting', tone: 'warning' }
} as const

const fail = (error: string) => ({ success: false as const, error })

function Avatar({ src, name }: { src: string | null; name: string }) {
  return src ? (
    // eslint-disable-next-line @next/next/no-img-element -- the platforms' own CDNs, not configured for next/image
    <img src={src} alt="" referrerPolicy="no-referrer" className="h-8 w-8 shrink-0 rounded-full object-cover" />
  ) : (
    <span
      aria-hidden
      className="bg-accent/10 text-accent flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold"
    >
      {initialsOf(name)}
    </span>
  )
}

/** The network's mark, or its initial for one the app has no mark for. */
function NetworkMark({ option }: { option: BundleConnectOption }) {
  const platform = bundlePlatformOf(option.type)
  return platform ? (
    <PlatformMark platform={platform} className="h-5 w-5 shrink-0" />
  ) : (
    <span
      aria-hidden
      className="bg-surface-hover text-muted flex h-5 w-5 shrink-0 items-center justify-center rounded text-[10px] font-bold"
    >
      {option.label.charAt(0)}
    </span>
  )
}

/** Connect or reconnect: a form post, so another site cannot start it with a link. */
function ConnectForm({
  type,
  label,
  reconnect,
  disabled,
  variant
}: {
  type: string
  label: string
  reconnect?: boolean
  disabled: boolean
  variant: 'primary' | 'secondary'
}) {
  return (
    <form method="post" action={CONNECT_URL}>
      <input type="hidden" name="type" value={type} />
      {reconnect && <input type="hidden" name="reconnect" value="1" />}
      <button
        type="submit"
        disabled={disabled}
        aria-label={`${reconnect ? 'Reconnect' : 'Connect'} ${label}`}
        className={buttonClassName({ variant, size: 'sm' })}
      >
        {reconnect ? <RotateCcw aria-hidden className="h-3.5 w-3.5" /> : <Plus aria-hidden className="h-3.5 w-3.5" />}
        {reconnect ? 'Reconnect' : 'Connect'}
      </button>
    </form>
  )
}

/**
 * Direct connect (Bundle.social, never named to customers): the active
 * identity connects each social account right here. Connect sends the
 * customer to that network's own sign-in and back; there is no other account
 * to create. What is shown is what the publishing service lists for the
 * identity, refreshed on load and on Refresh.
 */
export function BundleSection({
  summary,
  active,
  hasIdentity,
  notice
}: {
  summary: BundleSummary | null
  /** Direct connect is the identity's active publishing provider. */
  active: boolean
  hasIdentity: boolean
  notice: Notice
}) {
  const mounted = useHasMounted()
  const titleId = useId()
  const [busy, setBusy] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<
    { kind: 'disconnect' | 'reconnect'; option: BundleConnectOption } | null
  >(null)
  const [choices, setChoices] = useState<Record<string, string>>({})

  // The callback's outcome is shown once; a reload should not repeat it.
  useEffect(() => {
    if (!notice) return
    const url = new URL(window.location.href)
    for (const key of ['connection', 'platform', 'network']) url.searchParams.delete(key)
    window.history.replaceState(null, '', url)
  }, [notice])

  const accounts = new Map((summary?.accounts ?? []).map(a => [a.type, a]))
  const canAct = active && hasIdentity

  const run = async <T extends { success: boolean }>(
    key: string,
    action: () => Promise<T | { success: false; error: string }>,
    done: (res: T) => { title: string; message?: string }
  ) => {
    setBusy(key)
    const res = await action().catch(() => fail('Something went wrong. Please try again.'))
    setBusy(null)
    if (!res.success) {
      showToast({ type: 'error', title: 'Not done', message: (res as { error: string }).error })
      return false
    }
    showToast({ type: 'success', ...done(res as T) })
    return true
  }

  const statusOf = (account: BundleAccountSummary) =>
    account.platform === null && account.status === 'ready'
      ? { label: 'Connected', tone: 'info' as const }
      : STATUS[account.status]

  return (
    <section
      id="social-accounts"
      aria-labelledby={titleId}
      className="border-border bg-surface scroll-mt-6 rounded-2xl border p-5 shadow-xs"
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1 basis-60">
          <h2 id={titleId} className="text-foreground flex flex-wrap items-center gap-2.5 text-base font-semibold">
            <span className="bg-accent/10 rounded-lg p-1.5">
              <Link2 aria-hidden className="text-accent h-4 w-4" />
            </span>
            Social accounts
            <StatusChip tone={active ? 'brand' : 'neutral'}>{active ? 'Active' : 'Inactive'}</StatusChip>
          </h2>
          <p className="text-muted mt-1 text-xs leading-relaxed">
            Connect each account this identity publishes to. You sign in on
            the network itself and come straight back; nothing else to set up.
          </p>
        </div>
        {summary?.hasTeam && (
          <Button
            variant="secondary"
            size="sm"
            loading={busy === 'sync'}
            disabled={!hasIdentity}
            onClick={() =>
              void run('sync', syncBundleAccounts, () => ({ title: 'Accounts refreshed' }))
            }
          >
            <RefreshCw aria-hidden className="h-3.5 w-3.5" />
            Refresh
          </Button>
        )}
      </div>

      <div className="mt-5 space-y-4">
        {notice && <FormAlert variant={notice.variant}>{notice.message}</FormAlert>}
        {!hasIdentity && <FormAlert variant="info">Set up an identity first: each identity connects its own accounts.</FormAlert>}
        {hasIdentity && !active && (
          <FormAlert variant="info">
            This identity publishes through another provider. Switch it to
            Direct connect above to connect and publish to these accounts;
            anything already connected stays saved.
          </FormAlert>
        )}
        {summary?.lastError && (
          <FormAlert variant="error">
            Your accounts could not be refreshed just now; what is shown may be out of date.
          </FormAlert>
        )}

        <ul className="divide-border border-border divide-y rounded-xl border">
          {BUNDLE_CONNECT_OPTIONS.map(option => {
            const account = accounts.get(option.type) ?? null
            const publishable = bundlePlatformOf(option.type) !== null
            const name = account ? (account.displayName ?? account.username ?? option.label) : null
            const status = account ? statusOf(account) : null
            return (
              <li key={option.type} className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex min-w-0 items-center gap-3">
                  <NetworkMark option={option} />
                  <div className="min-w-0">
                    <p className="text-foreground text-sm font-medium">{option.label}</p>
                    {!account && (
                      <p className="text-muted text-xs">
                        {option.accountKind}
                        {!publishable && ' · publishing from here coming later'}
                      </p>
                    )}
                    {account && name && (
                      <div className="mt-1 flex min-w-0 items-center gap-2">
                        <Avatar src={account.avatarUrl} name={name} />
                        <div className="min-w-0">
                          <p className="text-foreground truncate text-xs font-semibold">{name}</p>
                          <p className="text-muted truncate text-xs">
                            {account.username ? `@${account.username.replace(/^@/, '')}` : option.accountKind}
                            {mounted && ` · checked ${formatRelativeDate(account.lastSyncedAt)}`}
                          </p>
                        </div>
                        {status && <StatusChip tone={status.tone}>{status.label}</StatusChip>}
                      </div>
                    )}
                    {account?.status === 'needs_reconnect' && account.deleteOn && mounted && (
                      <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">
                        The network stopped accepting this connection. Reconnect it before{' '}
                        {new Date(account.deleteOn).toLocaleString()} or it will be removed.
                      </p>
                    )}
                    {account && !publishable && (
                      <p className="text-muted mt-1 text-xs">Posts for {option.label} can&apos;t be published from here yet.</p>
                    )}
                  </div>
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  {account?.status === 'choose_channel' && (
                    <>
                      <label className="sr-only" htmlFor={`${titleId}-${option.type}`}>
                        Page or channel for {option.label}
                      </label>
                      <select
                        id={`${titleId}-${option.type}`}
                        disabled={!canAct}
                        value={choices[option.type] ?? ''}
                        onChange={e => setChoices(c => ({ ...c, [option.type]: e.target.value }))}
                        className="border-border bg-surface text-foreground h-8 max-w-56 rounded-lg border px-2 text-xs"
                      >
                        <option value="">Choose…</option>
                        {account.channels.map(c => (
                          <option key={c.id} value={c.id}>
                            {c.name ?? c.username ?? c.id}
                          </option>
                        ))}
                      </select>
                      <Button
                        size="sm"
                        disabled={!canAct || !choices[option.type]}
                        loading={busy === `choose-${option.type}`}
                        onClick={() =>
                          void run(
                            `choose-${option.type}`,
                            () => chooseBundleAccountChannel(option.type, choices[option.type]!),
                            () => ({ title: `${option.label} is ready to publish` })
                          )
                        }
                      >
                        Use this
                      </Button>
                    </>
                  )}
                  {!account && (
                    <ConnectForm
                      type={option.type}
                      label={option.label}
                      disabled={!canAct}
                      variant={publishable ? 'primary' : 'secondary'}
                    />
                  )}
                  {account && (
                    <>
                      {reconnectsInPlace(option.type) ? (
                        <ConnectForm type={option.type} label={option.label} reconnect disabled={!canAct} variant="secondary" />
                      ) : (
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={!canAct}
                          aria-haspopup="dialog"
                          onClick={() => setConfirm({ kind: 'reconnect', option })}
                        >
                          <RotateCcw aria-hidden className="h-3.5 w-3.5" />
                          Reconnect
                        </Button>
                      )}
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={!canAct}
                        aria-haspopup="dialog"
                        loading={busy === `disconnect-${option.type}`}
                        onClick={() => setConfirm({ kind: 'disconnect', option })}
                      >
                        <Unplug aria-hidden className="h-3.5 w-3.5" />
                        Disconnect
                      </Button>
                    </>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
        <p className="text-muted text-xs leading-relaxed">
          For Facebook and Instagram, select every page you manage on the
          permission screen; you pick the one for this identity afterwards.
          Each identity holds one account per network: to publish to a second
          account on the same network, add another identity.
        </p>
      </div>

      {confirm?.kind === 'disconnect' && (
        <ConfirmDialog
          title={`Disconnect ${confirm.option.label}?`}
          description={
            <>
              This identity stops publishing to it. Posts waiting to go out to{' '}
              {confirm.option.label} are cancelled; everything already published
              stays in your history. You can connect it again at any time.
            </>
          }
          confirmLabel="Disconnect"
          pendingLabel="Disconnecting…"
          pending={busy === `disconnect-${confirm.option.type}`}
          onCancel={() => setConfirm(null)}
          onConfirm={async () => {
            const option = confirm.option
            const ok = await run(
              `disconnect-${option.type}`,
              () => disconnectBundleSocialAccount(option.type),
              res => ({
                title: `${option.label} disconnected`,
                message:
                  res.cancelled > 0
                    ? `${res.cancelled} waiting ${res.cancelled === 1 ? 'post was' : 'posts were'} cancelled.`
                    : undefined
              })
            )
            if (ok) setConfirm(null)
          }}
        />
      )}
      {confirm?.kind === 'reconnect' && (
        <ConfirmDialog
          title={`Reconnect ${confirm.option.label}?`}
          description={
            <>
              {confirm.option.label} is disconnected first, then you sign in
              again. Posts waiting to go out to it are cancelled; publish or
              schedule them again once it is back.
            </>
          }
          confirmLabel="Disconnect and sign in"
          pendingLabel="Opening…"
          pending={false}
          onCancel={() => setConfirm(null)}
          onConfirm={() => {
            const form = document.getElementById(`${titleId}-reconnect-${confirm.option.type}`)
            if (form instanceof HTMLFormElement) form.requestSubmit()
          }}
        >
          <form id={`${titleId}-reconnect-${confirm.option.type}`} method="post" action={CONNECT_URL} hidden>
            <input type="hidden" name="type" value={confirm.option.type} />
            <input type="hidden" name="reconnect" value="1" />
          </form>
        </ConfirmDialog>
      )}
    </section>
  )
}
