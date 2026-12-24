'use client'

import { Button, buttonClassName } from '@/components/button'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { FormAlert } from '@/components/form-alert'
import { showToast } from '@/components/toast-notification'
import { FIELD_CLASS } from '@/components/ui/field'
import { TimeAgo } from '@/components/ui/time-ago'
import { cn } from '@/lib/cn'
import { RefreshCw, Search, Unplug } from 'lucide-react'
import { useId, useState } from 'react'
import {
  chooseSearchConsoleSiteAction,
  disconnectSearchConsoleAction,
  fetchSearchConsoleNow
} from './search-console-actions'

export type SearchConsoleSummary = {
  status: 'connected' | 'expired'
  googleEmail: string | null
  sites: string[]
  siteUrl: string | null
  lastSyncedAt: string | null
  lastError: string | null
  /** Published blogs with an address, and those Google showed in search. */
  blogs: number
  found: number
}

type ActionResult = { success: true; message?: string } | { success: false; error: string }

/** "example.com (whole domain)", "https://www.example.com/". */
const siteLabel = (site: string) =>
  site.startsWith('sc-domain:') ? `${site.slice('sc-domain:'.length)} (whole domain)` : site

/**
 * Google Search Console for the active identity's blogs: connect a Google
 * account that can read the site, pick the property, and see when results
 * were last read. Read-only; nothing is changed in Search Console.
 */
export function SearchConsoleSection({
  configured,
  hasIdentity,
  connection,
  connectHref,
  notice
}: {
  configured: boolean
  hasIdentity: boolean
  connection: SearchConsoleSummary | null
  connectHref: string
  notice: { variant: 'success' | 'error' | 'info'; message: string } | null
}) {
  const siteId = useId()
  const [busy, setBusy] = useState<'site' | 'fetch' | 'disconnect' | null>(null)
  const [confirming, setConfirming] = useState(false)

  const run = async (kind: 'site' | 'fetch', action: () => Promise<ActionResult>) => {
    setBusy(kind)
    const res: ActionResult = await action().catch(() => ({
      success: false,
      error: 'Something went wrong. Please try again.'
    }))
    setBusy(null)
    if (res.success) showToast({ type: 'success', title: 'Search Console', message: res.message })
    else showToast({ type: 'error', title: 'Search Console', message: res.error })
  }

  const disconnect = async () => {
    setBusy('disconnect')
    await disconnectSearchConsoleAction().catch(() => null)
    setBusy(null)
    setConfirming(false)
    showToast({ type: 'success', title: 'Search Console disconnected' })
  }

  const expired = connection?.status === 'expired'
  return (
    <section className="border-border bg-surface scroll-mt-6 rounded-2xl border p-5 shadow-xs" id="search-console">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1 basis-60">
          <h2 className="text-foreground flex items-center gap-2.5 text-base font-semibold">
            <span className="bg-accent/10 rounded-lg p-1.5">
              <Search aria-hidden className="text-accent h-4 w-4" />
            </span>
            Google Search Console
          </h2>
          <p className="text-muted mt-1 text-xs leading-relaxed">
            How published blogs do in Google search: impressions, clicks, position and the searches that find them.
            Read daily, read-only. New blogs are planned around what people search.
          </p>
        </div>
        {configured && hasIdentity && (!connection || expired) && (
          <a href={connectHref} className={buttonClassName({ size: 'sm' })}>
            {expired ? 'Reconnect' : 'Connect Search Console'}
          </a>
        )}
      </div>

      <div className="mt-5 space-y-4">
        {notice && <FormAlert variant={notice.variant}>{notice.message}</FormAlert>}
        {!configured ? (
          <FormAlert variant="info">
            Search Console is not set up on this server: it needs the Google sign-in client (GOOGLE_CLIENT_ID and
            GOOGLE_CLIENT_SECRET) with the Search Console API enabled, and TOKEN_ENCRYPTION_KEY.
          </FormAlert>
        ) : !hasIdentity ? (
          <FormAlert variant="info">Set up an identity first.</FormAlert>
        ) : !connection ? (
          <div className="border-border rounded-xl border-2 border-dashed px-6 py-8 text-center">
            <p className="text-foreground text-sm font-medium">Not connected</p>
            <p className="text-muted mx-auto mt-1 max-w-md text-xs leading-relaxed">
              Connect the Google account that can see your website in Search Console. It can be a different account
              from the one you sign in with.
            </p>
          </div>
        ) : (
          <>
            {connection.lastError && <FormAlert variant={expired ? 'error' : 'info'}>{connection.lastError}</FormAlert>}
            <div className="border-border flex flex-wrap items-center gap-x-4 gap-y-3 rounded-xl border px-4 py-3.5">
              <div className="min-w-0 flex-1 basis-56">
                <label htmlFor={siteId} className="text-muted block text-xs">
                  Property{connection.googleEmail ? ` (as ${connection.googleEmail})` : ''}
                </label>
                <select
                  id={siteId}
                  value={connection.siteUrl ?? ''}
                  disabled={busy !== null || connection.sites.length === 0}
                  onChange={e => void run('site', () => chooseSearchConsoleSiteAction(e.target.value))}
                  className={cn(FIELD_CLASS, 'mt-1 h-9 w-full max-w-md py-1')}
                >
                  {!connection.siteUrl && <option value="">Choose the property your blogs are on</option>}
                  {connection.sites.map(site => (
                    <option key={site} value={site}>
                      {siteLabel(site)}
                    </option>
                  ))}
                </select>
              </div>
              <p className="text-muted text-xs">
                {connection.found} of {connection.blogs} published blog{connection.blogs === 1 ? '' : 's'} found in search
                {connection.lastSyncedAt && (
                  <>
                    {' '}
                    · read <TimeAgo value={connection.lastSyncedAt} />
                  </>
                )}
              </p>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  loading={busy === 'fetch'}
                  disabled={busy !== null || expired || !connection.siteUrl}
                  onClick={() => void run('fetch', fetchSearchConsoleNow)}
                >
                  <RefreshCw aria-hidden className="h-3.5 w-3.5" />
                  Fetch now
                </Button>
                <Button size="sm" variant="secondary" disabled={busy !== null} onClick={() => setConfirming(true)}>
                  <Unplug aria-hidden className="h-3.5 w-3.5" />
                  Disconnect
                </Button>
              </div>
            </div>
          </>
        )}
      </div>
      {confirming && (
        <ConfirmDialog
          title="Disconnect Search Console?"
          description="Blog results read from it are removed. Nothing changes in Search Console itself."
          confirmLabel="Disconnect"
          pendingLabel="Disconnecting…"
          pending={busy === 'disconnect'}
          onCancel={() => setConfirming(false)}
          onConfirm={() => void disconnect()}
        />
      )}
    </section>
  )
}
