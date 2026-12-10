'use client'

import { Button, buttonClassName } from '@/components/button'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { FormAlert } from '@/components/form-alert'
import { PlatformMark } from '@/components/platform-mark'
import { showToast } from '@/components/toast-notification'
import { StatusChip } from '@/components/ui/status-chip'
import { cn } from '@/lib/cn'
import { formatAbsoluteDate as formatDate, formatRelativeDate } from '@/lib/format-date'
import { useHasMounted } from '@/lib/hooks/use-has-mounted'
import { initialsOf } from '@/lib/initials'
import { getPlatform } from '@/lib/platforms'
import type { ConnectionSummary } from '@/lib/publishing/connection'
import { PUBLISHING_PLATFORM_IDS, type PublishingPlatformId } from '@/lib/publishing/platform'
import type { PostizChannelSummary, PostizSummary } from '@/lib/publishing/postiz/connection'
import { POSTIZ_CONNECT_OPTIONS } from '@/lib/publishing/postiz/networks'
import { useAnchoredPanel } from '@/components/ui/floating'
import { ChevronDown, Plus, RefreshCw, Send, Share2, Unplug } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { AutoPublishSection } from './auto-publish-section'
import {
  connectPostizAccount,
  disconnectPostizAccount,
  removePostizAccount,
  selectPostizChannel,
  setPostizChannelExcluded,
  stopPostizNetwork,
  syncPostiz
} from './postiz-actions'

/** A route, not a page: a full navigation that redirects to Postiz. */
const POSTIZ_CONNECT_URL = '/api/integrations/postiz/connect'

const STATUS = {
  connected: { label: 'Connected', tone: 'success' },
  expired: { label: 'Needs reconnecting', tone: 'warning' },
  disconnected: { label: 'Not connected', tone: 'neutral' }
} as const

type Notice = { variant: 'success' | 'error' | 'info'; message: string } | null

const fail = (error: string) => ({ success: false as const, error })

function Avatar({ src, name }: { src: string | null; name: string }) {
  return src ? (
    // eslint-disable-next-line @next/next/no-img-element -- Postiz's own storage, not configured for next/image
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

const connectHref = (identifier: string) => `${POSTIZ_CONNECT_URL}?network=${encodeURIComponent(identifier)}`

/**
 * Connect for one network: a link straight to Postiz's connect page, or a
 * menu when the network connects more than one way (LinkedIn profile or page).
 */
function ConnectButton({
  options,
  platformName,
  variant
}: {
  options: ReadonlyArray<{ identifier: string; label: string }>
  platformName: string
  variant: 'primary' | 'secondary'
}) {
  const [open, setOpen] = useState(false)
  const wrapper = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const panelId = useId()
  const position = useAnchoredPanel(open, button, panel)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (!wrapper.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  if (options.length === 1) {
    // A full navigation: the route redirects to Postiz's connect page.
    return (
      <a
        href={connectHref(options[0]!.identifier)}
        aria-label={`Connect ${options[0]!.label} on Postiz`}
        className={buttonClassName({ variant, size: 'sm' })}
      >
        <Plus aria-hidden className="h-3.5 w-3.5" />
        Connect
      </a>
    )
  }

  return (
    <div className="relative" ref={wrapper}>
      <button
        ref={button}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={`Connect ${platformName} on Postiz`}
        onClick={() => setOpen(o => !o)}
        className={buttonClassName({ variant, size: 'sm' })}
      >
        <Plus aria-hidden className="h-3.5 w-3.5" />
        Connect
        <ChevronDown aria-hidden className="h-3.5 w-3.5" />
      </button>
      {open && (
        <div
          id={panelId}
          ref={panel}
          role="menu"
          style={position}
          className="border-border bg-surface z-50 w-56 max-w-[calc(100vw-1rem)] rounded-xl border p-1.5 shadow-lg"
        >
          {options.map(o => (
            <a
              key={o.identifier}
              href={connectHref(o.identifier)}
              role="menuitem"
              className="text-foreground hover:bg-surface-hover block rounded-lg px-2.5 py-2 text-xs font-semibold"
            >
              {o.label}
            </a>
          ))}
        </div>
      )}
    </div>
  )
}

const kindLabel = (c: Pick<PostizChannelSummary, 'kind' | 'platform'>) =>
  c.platform === 'linkedin' ? (c.kind === 'page' ? 'Page' : 'Profile') : null

/**
 * Postiz as a publishing provider: the user's own Postiz workspace (made for
 * them on Connect), the social accounts in it, and which account each
 * network of the active identity publishes to. Accounts are added through
 * Postiz's connect pages and come back here; nothing here holds a key.
 */
export function PostizSection({
  postiz,
  networks,
  active,
  hasIdentity,
  notice
}: {
  postiz: PostizSummary | null
  /** The active identity's connections through Postiz. */
  networks: ConnectionSummary[]
  /** Postiz is the user's active publishing provider. */
  active: boolean
  hasIdentity: boolean
  notice: Notice
}) {
  const mounted = useHasMounted()
  const titleId = useId()
  const [busy, setBusy] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<
    | { kind: 'disconnect' }
    | { kind: 'remove'; channel: PostizChannelSummary }
    | { kind: 'stop'; platform: PublishingPlatformId }
    | null
  >(null)
  const [choosing, setChoosing] = useState<{ platform: PublishingPlatformId; ids: string[] } | null>(null)
  const [choice, setChoice] = useState<string | null>(null)

  // The callback's outcome is shown once; a reload should not repeat it.
  useEffect(() => {
    if (!notice) return
    const url = new URL(window.location.href)
    for (const key of ['connection', 'platform', 'network']) url.searchParams.delete(key)
    window.history.replaceState(null, '', url)
  }, [notice])

  const status = postiz?.status ?? 'disconnected'
  const connected = status === 'connected'
  const channels = postiz?.channels ?? []
  const byId = new Map(channels.map(c => [c.integrationId, c]))

  /** Runs an action, toasting its outcome; `key` marks what is busy. */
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

  const connectionFor = (platform: PublishingPlatformId) =>
    networks.find(n => n.platform === platform && n.status !== 'disconnected') ?? null

  return (
    <section
      id="postiz"
      aria-labelledby={titleId}
      className="border-border bg-surface scroll-mt-6 rounded-2xl border p-5 shadow-xs"
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1 basis-60">
          <h2 id={titleId} className="text-foreground flex flex-wrap items-center gap-2.5 text-base font-semibold">
            <span className="bg-accent/10 rounded-lg p-1.5">
              <Share2 aria-hidden className="text-accent h-4 w-4" />
            </span>
            Postiz
            <StatusChip tone={STATUS[status].tone}>{STATUS[status].label}</StatusChip>
            <StatusChip tone={active ? 'brand' : 'neutral'}>{active ? 'Active' : 'Inactive'}</StatusChip>
          </h2>
          <p className="text-muted mt-1 text-xs leading-relaxed">
            Publishes through your own workspace on our Postiz server. Connect
            once; each social account is added on Postiz&apos;s connect page and
            comes straight back here. Keys never reach your browser.
          </p>
        </div>
        {!connected && (
          <Button
            loading={busy === 'connect'}
            onClick={() =>
              void run('connect', connectPostizAccount, () => ({
                title: 'Postiz connected',
                message: 'Now add your social accounts below.'
              }))
            }
          >
            {status === 'expired' ? 'Reconnect Postiz' : 'Connect Postiz'}
          </Button>
        )}
      </div>

      <div className="mt-5 space-y-4">
        {notice && <FormAlert variant={notice.variant}>{notice.message}</FormAlert>}
        {!active && connected && (
          <FormAlert variant="info">
            Postiz is inactive: posts go out through Buffer. Switch the
            publishing provider above to publish through Postiz.
          </FormAlert>
        )}
        {status === 'expired' && (
          <FormAlert>{postiz?.lastError ?? 'Postiz no longer accepts this connection.'} Reconnect to keep publishing.</FormAlert>
        )}

        {!postiz || status === 'disconnected' ? (
          <div className="border-border rounded-xl border-2 border-dashed px-6 py-8 text-center">
            <p className="text-foreground text-sm font-medium">Postiz is not connected</p>
            <p className="text-muted mx-auto mt-1 max-w-md text-xs leading-relaxed">
              Connecting makes you a private Postiz workspace that only your
              account can use. Accounts you connected before come back as
              they were.
            </p>
          </div>
        ) : (
          <>
            <div className="border-border flex flex-wrap items-center gap-3 rounded-xl border px-4 py-3">
              <p className="text-muted min-w-0 flex-1 text-xs">
                {mounted && (
                  <>
                    Connected {formatDate(postiz.connectedAt)}
                    {' · '}
                    {postiz.lastSyncedAt ? `Synced ${formatRelativeDate(postiz.lastSyncedAt)}` : 'Not synced yet'}
                  </>
                )}
              </p>
              {connected && (
                <Button
                  variant="secondary"
                  size="sm"
                  loading={busy === 'sync'}
                  onClick={() =>
                    void run('sync', syncPostiz, res => ({
                      title: res.synced ? 'Accounts synced' : 'Accounts are up to date',
                      message: res.synced ? undefined : 'They were synced moments ago.'
                    }))
                  }
                >
                  {busy !== 'sync' && <RefreshCw aria-hidden className="h-3.5 w-3.5" />}
                  Sync accounts
                </Button>
              )}
              <Button
                variant="secondary"
                size="sm"
                aria-haspopup="dialog"
                onClick={() => setConfirm({ kind: 'disconnect' })}
                className="hover:text-rose-600 dark:hover:text-rose-400"
              >
                <Unplug aria-hidden className="h-3.5 w-3.5" />
                Disconnect Postiz
              </Button>
            </div>

            {/* Each network of the active identity: the account it publishes to. */}
            <div>
              <h3 className="text-foreground text-sm font-semibold">Publishes to</h3>
              <ul className="divide-border border-border mt-2 divide-y rounded-xl border">
                {PUBLISHING_PLATFORM_IDS.map(platform => {
                  const spec = getPlatform(platform)
                  const own = connectionFor(platform)
                  const suggestion = postiz.suggestions[platform]
                  const ids =
                    suggestion?.outcome === 'ambiguous'
                      ? suggestion.candidateIds
                      : suggestion?.outcome === 'matched'
                        ? [suggestion.id]
                        : []
                  return (
                    <li key={platform} className="flex flex-wrap items-center gap-3 px-4 py-3">
                      <PlatformMark platform={platform} className="h-5 w-5 shrink-0" />
                      <div className="min-w-0 flex-1">
                        <p className="text-foreground text-sm font-medium">{spec.name}</p>
                        <p className="text-muted truncate text-xs">
                          {own
                            ? own.status === 'connected'
                              ? own.name ?? 'Connected'
                              : own.lastError ?? 'Needs reconnecting'
                            : ids.length > 1
                              ? `${ids.length} accounts fit this identity`
                              : ids.length === 1
                                ? `Suggested: ${byId.get(ids[0]!)?.name ?? 'an account'}`
                                : 'No account yet'}
                        </p>
                      </div>
                      {own?.status === 'connected' && (
                        <StatusChip tone="success" icon={Send}>Publishing</StatusChip>
                      )}
                      {!own && connected && hasIdentity && (
                        <ConnectButton
                          options={POSTIZ_CONNECT_OPTIONS.filter(o => o.platform === platform)}
                          platformName={spec.name}
                          variant={ids.length > 0 ? 'secondary' : 'primary'}
                        />
                      )}
                      {!own && ids.length > 0 && connected && hasIdentity && (
                        <Button
                          variant="secondary"
                          size="sm"
                          aria-haspopup="dialog"
                          onClick={() => {
                            setChoice(ids.length === 1 ? ids[0]! : null)
                            setChoosing({ platform, ids })
                          }}
                        >
                          {ids.length > 1 ? 'Choose account' : 'Review'}
                        </Button>
                      )}
                      {own && connected && (
                        <Button
                          variant="secondary"
                          size="sm"
                          aria-haspopup="dialog"
                          onClick={() => {
                            const all = channels
                              .filter(c => c.platform === platform && !c.disabled && !c.usedByOtherIdentity)
                              .map(c => c.integrationId)
                            setChoice(own.memberId)
                            setChoosing({ platform, ids: all })
                          }}
                        >
                          Change
                        </Button>
                      )}
                      {own && (
                        <Button
                          variant="secondary"
                          size="sm"
                          aria-haspopup="dialog"
                          onClick={() => setConfirm({ kind: 'stop', platform })}
                        >
                          Stop
                        </Button>
                      )}
                    </li>
                  )
                })}
              </ul>
            </div>

            {/* Every account in the user's Postiz workspace. */}
            <div>
              <h3 className="text-foreground text-sm font-semibold">Your Postiz accounts</h3>
              {channels.length === 0 ? (
                <p className="text-muted mt-2 text-xs">
                  No accounts yet. Use “Connect” next to a network above.
                </p>
              ) : (
                <ul className="divide-border border-border mt-2 divide-y rounded-xl border">
                  {channels.map(c => (
                    <li key={c.integrationId} className="flex flex-wrap items-center gap-3 px-4 py-3">
                      <Avatar src={c.avatarUrl} name={c.name} />
                      <div className="min-w-0 flex-1">
                        <p className="text-foreground flex items-center gap-1.5 truncate text-sm font-medium">
                          {c.platform && <PlatformMark platform={c.platform} className="h-3.5 w-3.5 shrink-0" />}
                          {c.name}
                          {kindLabel(c) && <span className="text-muted text-xs font-normal">· {kindLabel(c)}</span>}
                        </p>
                        <p className="text-muted truncate text-xs">
                          {[
                            c.handle && `@${c.handle.replace(/^@/, '')}`,
                            c.disabled && 'Disabled in Postiz',
                            c.usedByOtherIdentity && 'Used by another identity',
                            c.excluded && 'Not this identity’s',
                            !c.platform && 'Not published to from here'
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      </div>
                      {hasIdentity && c.platform && (
                        <Button
                          variant="secondary"
                          size="sm"
                          loading={busy === `exclude:${c.integrationId}`}
                          onClick={() =>
                            void run(
                              `exclude:${c.integrationId}`,
                              () => setPostizChannelExcluded(c.integrationId, !c.excluded),
                              () => ({
                                title: c.excluded ? 'Account included' : 'Account excluded',
                                message: c.excluded
                                  ? 'It can be matched to this identity again.'
                                  : 'It will not be matched to this identity, even after reconnecting.'
                              })
                            )
                          }
                        >
                          {c.excluded ? 'Include' : 'Not this identity'}
                        </Button>
                      )}
                      {connected && (
                        <Button
                          variant="secondary"
                          size="sm"
                          aria-haspopup="dialog"
                          onClick={() => setConfirm({ kind: 'remove', channel: c })}
                          className="hover:text-rose-600 dark:hover:text-rose-400"
                        >
                          Remove
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {networks.some(n => n.status === 'connected') && (
              <div className="space-y-2">
                <h3 className="text-foreground text-sm font-semibold">Auto-publishing through Postiz</h3>
                {networks
                  .filter(n => n.status === 'connected')
                  .map(n => (
                    <AutoPublishSection key={n.platform} platform={getPlatform(n.platform)} connection={n} compact />
                  ))}
              </div>
            )}
          </>
        )}
      </div>

      {choosing && (
        <ConfirmDialog
          title={`Which ${getPlatform(choosing.platform).name} account?`}
          description="Pick the account this identity publishes to. Switching accounts cancels its posts waiting through Postiz."
          confirmLabel="Use this account"
          pendingLabel="Saving…"
          pending={busy === 'choose'}
          confirmDisabled={!choice}
          onCancel={() => setChoosing(null)}
          onConfirm={async () => {
            if (!choice) return
            const ok = await run(
              'choose',
              () => selectPostizChannel(choosing.platform, choice),
              res => ({ title: 'Account chosen', message: `Publishing as ${(res as { name: string }).name}.` })
            )
            if (ok) setChoosing(null)
          }}
        >
          <fieldset className="mt-3 space-y-2">
            <legend className="sr-only">Accounts</legend>
            {choosing.ids.map(id => {
              const c = byId.get(id)
              if (!c) return null
              return (
                <label
                  key={id}
                  className={cn(
                    'flex cursor-pointer items-center gap-3 rounded-lg border px-3 py-2',
                    choice === id ? 'border-accent bg-accent/5' : 'border-border'
                  )}
                >
                  <input
                    type="radio"
                    name="postiz-account"
                    value={id}
                    checked={choice === id}
                    onChange={() => setChoice(id)}
                  />
                  <Avatar src={c.avatarUrl} name={c.name} />
                  <span className="min-w-0">
                    <span className="text-foreground block truncate text-sm font-medium">
                      {c.name}
                      {kindLabel(c) && <span className="text-muted font-normal"> · {kindLabel(c)}</span>}
                    </span>
                    {c.handle && <span className="text-muted block truncate text-xs">@{c.handle.replace(/^@/, '')}</span>}
                  </span>
                </label>
              )
            })}
          </fieldset>
        </ConfirmDialog>
      )}

      {confirm?.kind === 'disconnect' && (
        <ConfirmDialog
          title="Disconnect Postiz?"
          description="TDC AI stops publishing through Postiz for all your identities. Posts waiting to go out through Postiz are cancelled and auto-publishing turns off. Your Postiz workspace and its accounts are kept, so connecting again restores them."
          confirmLabel="Yes, disconnect"
          pendingLabel="Disconnecting…"
          pending={busy === 'disconnect'}
          onCancel={() => setConfirm(null)}
          onConfirm={async () => {
            await run('disconnect', disconnectPostizAccount, res => ({
              title: 'Postiz disconnected',
              message:
                (res as { cancelled: number }).cancelled > 0
                  ? `${(res as { cancelled: number }).cancelled} waiting posts were cancelled.`
                  : undefined
            }))
            setConfirm(null)
          }}
        />
      )}
      {confirm?.kind === 'remove' && (
        <ConfirmDialog
          title={`Remove ${confirm.channel.name} from Postiz?`}
          description="The account is removed from your Postiz workspace, and every identity publishing to it stops (its waiting posts are cancelled). Nothing is deleted from the network itself. Connecting the same account again later restores its settings."
          confirmLabel="Remove"
          pendingLabel="Removing…"
          pending={busy === 'remove'}
          onCancel={() => setConfirm(null)}
          onConfirm={async () => {
            await run('remove', () => removePostizAccount(confirm.channel.integrationId), () => ({
              title: 'Account removed'
            }))
            setConfirm(null)
          }}
        />
      )}
      {confirm?.kind === 'stop' && (
        <ConfirmDialog
          title={`Stop publishing to ${getPlatform(confirm.platform).name}?`}
          description="This identity stops publishing to it through Postiz; its waiting posts are cancelled. The account stays in your Postiz workspace."
          confirmLabel="Stop"
          pendingLabel="Stopping…"
          pending={busy === 'stop'}
          onCancel={() => setConfirm(null)}
          onConfirm={async () => {
            await run('stop', () => stopPostizNetwork(confirm.platform), () => ({ title: 'Stopped' }))
            setConfirm(null)
          }}
        />
      )}
    </section>
  )
}
