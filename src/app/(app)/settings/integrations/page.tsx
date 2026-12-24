import { db } from '@/db'
import { getIdentity } from '@/lib/identity'
import { getBufferSummary } from '@/lib/publishing/buffer/connection'
import { getBundleSummary, syncBundleTeam } from '@/lib/publishing/bundle/connection'
import { connectOptionOf } from '@/lib/publishing/bundle/networks'
import {
  bufferCallbackMessage,
  bundleCallbackMessage,
  isCallbackResult,
  postizCallbackMessage
} from '@/lib/publishing/callback-results'
import {
  activeProviderOf,
  anyBufferConfig,
  bufferConnectConfig,
  bundleConfig,
  enabledBufferPlatforms,
  postizConfig,
  providerChoiceOn,
  publishConfigs
} from '@/lib/publishing/config'
import {
  getCurrentConnections,
  getProviderConnections
} from '@/lib/publishing/current-connection'
import { getPostizSummary } from '@/lib/publishing/postiz/connection'
import { POSTIZ_CONNECT_OPTIONS } from '@/lib/publishing/postiz/networks'
import {
  isBufferPlatform,
  PUBLISHING_PLATFORM_IDS
} from '@/lib/publishing/platform'
import {
  BUFFER_FLOW,
  BUNDLE_FLOW,
  PLATFORM_PARAM,
  POSTIZ_FLOW,
  RESULT_PARAM
} from '@/lib/publishing/routes'
import { getSessionUser } from '@/lib/session'
import { loadBlogSearchResults, getSearchConsoleConnection, searchConsoleConfig, SEARCH_CONSOLE_CONNECT_PATH } from '@/lib/search-console/store'
import { blogsTable } from '@/db/schema'
import { and, count, eq, isNotNull } from 'drizzle-orm'
import type { Metadata } from 'next'
import { BufferSection } from './buffer-section'
import { BundleSection } from './bundle-section'
import { PostizSection } from './postiz-section'
import { ProviderSection } from './provider-section'
import { SearchConsoleSection, type SearchConsoleSummary } from './search-console-section'

/** What each ?searchConsole= outcome of the connect flow says. */
const SEARCH_CONSOLE_NOTICES: Record<string, { variant: 'success' | 'error' | 'info'; message: string }> = {
  connected: { variant: 'success', message: 'Search Console is connected. Blog results are being read now, then every day.' },
  no_sites: {
    variant: 'info',
    message: 'Connected, but this Google account has no Search Console properties. Add your site in Search Console, or connect another account.'
  },
  denied: { variant: 'error', message: 'Search Console was not connected: access was not allowed.' },
  no_permission: { variant: 'error', message: 'Search Console access was not granted. Connect again and allow it.' },
  state_error: { variant: 'error', message: 'That connection attempt expired or came from another browser. Please try again.' },
  failed: { variant: 'error', message: 'Search Console could not be connected just now. Please try again.' },
  not_configured: { variant: 'error', message: 'Search Console is not set up on this server.' },
  no_identity: { variant: 'error', message: 'Set up an identity first.' }
}

async function searchConsoleSummary(accountId: string): Promise<SearchConsoleSummary | null> {
  const connection = await getSearchConsoleConnection(accountId)
  if (!connection) return null
  const [[published], results] = await Promise.all([
    db
      .select({ n: count() })
      .from(blogsTable)
      .where(and(eq(blogsTable.accountId, accountId), isNotNull(blogsTable.publishedUrl))),
    loadBlogSearchResults(accountId)
  ])
  return {
    status: connection.status,
    googleEmail: connection.googleEmail,
    sites: connection.sites,
    siteUrl: connection.siteUrl,
    lastSyncedAt: connection.lastSyncedAt?.toISOString() ?? null,
    lastError: connection.lastError,
    blogs: published?.n ?? 0,
    found: [...results.values()].filter(r => r.impressions > 0).length
  }
}

export const metadata: Metadata = {
  title: 'Integrations'
}

export const dynamic = 'force-dynamic'

export default async function IntegrationsSettingsPage({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  // Each identity connects its own accounts: these are the active one's.
  const [identity, user] = await Promise.all([getIdentity(), getSessionUser()])
  const configs = publishConfigs()
  const anyConfigured = Object.keys(configs).length > 0
  // Buffer is connected once per user, for every identity.
  const bufferOn = anyBufferConfig() !== null
  // Postiz beside Buffer (docs/POSTIZ.md): only when set up on this server;
  // without it the page is exactly Buffer's, as before.
  const postizOn = postizConfig() !== null
  // Direct connect (Bundle.social, docs/BUNDLE_SOCIAL.md), likewise.
  const bundle = bundleConfig()
  const choiceOn = providerChoiceOn()
  const [connections, buffer, query, active, postiz, postizNetworks, bundleSummary] = await Promise.all([
    // One read with the layout's when both render; none when not set up.
    // With Postiz on, the Buffer card shows Buffer's own connections even
    // while Postiz is active.
    !identity
      ? []
      : choiceOn
        ? getProviderConnections(identity.id, 'buffer')
        : anyConfigured
          ? getCurrentConnections(identity.id)
          : [],
    bufferOn && user ? getBufferSummary(db, user.id) : null,
    searchParams,
    user ? activeProviderOf(user.id, identity?.id) : ('buffer' as const),
    postizOn && user
      ? getPostizSummary(db, { userId: user.id, identityId: identity?.id ?? null })
      : null,
    postizOn && identity ? getProviderConnections(identity.id, 'postiz') : [],
    // What Bundle lists now (at most every 30 s), so the page never relies on
    // the saved copy alone; an outage still shows what was read last.
    bundle && identity && user
      ? syncBundleTeam(db, { config: bundle }, { userId: user.id, identityId: identity.id })
          .catch(() => null)
          .then(() => getBundleSummary(db, { userId: user.id, identityId: identity.id }))
      : null
  ])
  const searchConsole = identity ? await searchConsoleSummary(identity.id) : null
  const searchConsoleNotice = SEARCH_CONSOLE_NOTICES[String(query.searchConsole ?? '')] ?? null
  const bufferConnectable = bufferConnectConfig() !== null
  // The identity's networks published through Buffer: all on the Buffer card.
  const bufferNetworks = connections.filter(c => isBufferPlatform(c.platform))
  // The outcome of an OAuth callback, as a message on its platform's card
  // (LinkedIn's when none is named); nothing from the provider.
  const outcome = query[RESULT_PARAM]
  const result = isCallbackResult(outcome) ? outcome : null
  const resultPlatform = query[PLATFORM_PARAM] ?? 'linkedin'
  const resultNetwork = POSTIZ_CONNECT_OPTIONS.find(o => o.identifier === query.network)
  const postizCard = postizOn ? (
    <PostizSection
      postiz={postiz}
      networks={postizNetworks}
      active={active === 'postiz'}
      hasIdentity={Boolean(identity)}
      notice={
        result && resultPlatform === POSTIZ_FLOW
          ? {
              variant:
                result === 'connected' ? 'success' : result === 'choose_account' ? 'info' : 'error',
              message: postizCallbackMessage(result, resultNetwork?.label ?? 'The account')
            }
          : null
      }
    />
  ) : null
  const bundleNetwork = connectOptionOf(String(query.network ?? ''))
  const bundleCard = bundle ? (
    <BundleSection
      summary={bundleSummary}
      active={active === 'bundle'}
      hasIdentity={Boolean(identity)}
      notice={
        result && resultPlatform === BUNDLE_FLOW
          ? {
              variant:
                result === 'connected' ? 'success' : result === 'choose_channel' ? 'info' : 'error',
              message: bundleCallbackMessage(result, bundleNetwork?.label ?? 'The account')
            }
          : null
      }
    />
  ) : null
  const activeCard = active === 'bundle' ? bundleCard : active === 'postiz' ? postizCard : null
  return (
    <div className="space-y-6">
      <p className="text-muted text-xs leading-relaxed">
        {identity ? (
          <>
            Accounts that <span className="text-foreground font-medium">{identity.name}</span>{' '}
            publishes to. Each of your identities connects its own; switch
            identity in the sidebar to manage another&apos;s.
          </>
        ) : (
          'Set up an identity first: each identity connects its own accounts.'
        )}
      </p>
      {choiceOn && identity && (
        <ProviderSection
          active={active}
          providers={[
            { id: 'buffer', available: bufferOn, connected: buffer?.status === 'connected' },
            ...(postizOn
              ? [{ id: 'postiz' as const, available: true, connected: postiz?.status === 'connected' }]
              : []),
            ...(bundle
              ? [
                  {
                    id: 'bundle' as const,
                    available: true,
                    connected: (bundleSummary?.accounts ?? []).some(a => a.status === 'ready')
                  }
                ]
              : [])
          ]}
        />
      )}
      {/*
        Only the active provider's card: the others keep their accounts but
        are managed after switching to them above. Buffer shows when it is
        active, or when the active provider is no longer set up here.
      */}
      {activeCard}
      {/* LinkedIn, X, Threads, Facebook and Instagram: one Buffer card for them all. */}
      {bufferOn && !activeCard && (
        <BufferSection
          configured={bufferConnectable}
          buffer={buffer}
          networks={bufferNetworks}
          enabledPlatforms={enabledBufferPlatforms()}
          hasIdentity={Boolean(identity)}
          notice={
            result && resultPlatform === BUFFER_FLOW
              ? {
                  variant: result === 'connected' ? 'success' : 'error',
                  message: bufferCallbackMessage(result)
                }
              : null
          }
        />
      )}
      <SearchConsoleSection
        configured={searchConsoleConfig() !== null}
        hasIdentity={Boolean(identity)}
        connection={searchConsole}
        connectHref={SEARCH_CONSOLE_CONNECT_PATH}
        notice={searchConsoleNotice}
      />
    </div>
  )
}
