import { db } from '@/db'
import { getIdentity } from '@/lib/identity'
import { getBufferSummary } from '@/lib/publishing/buffer/connection'
import {
  bufferCallbackMessage,
  isCallbackResult,
  postizCallbackMessage
} from '@/lib/publishing/callback-results'
import {
  activeProviderOf,
  anyBufferConfig,
  bufferConnectConfig,
  enabledBufferPlatforms,
  postizConfig,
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
  PLATFORM_PARAM,
  POSTIZ_FLOW,
  RESULT_PARAM
} from '@/lib/publishing/routes'
import { getSessionUser } from '@/lib/session'
import type { Metadata } from 'next'
import { BufferSection } from './buffer-section'
import { PostizSection } from './postiz-section'
import { ProviderSection } from './provider-section'

export const metadata: Metadata = {
  title: 'Integrations · TDC Content Engine'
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
  const [connections, buffer, query, active, postiz, postizNetworks] = await Promise.all([
    // One read with the layout's when both render; none when not set up.
    // With Postiz on, the Buffer card shows Buffer's own connections even
    // while Postiz is active.
    !identity
      ? []
      : postizOn
        ? getProviderConnections(identity.id, 'buffer')
        : anyConfigured
          ? getCurrentConnections(identity.id)
          : [],
    bufferOn && user ? getBufferSummary(db, user.id) : null,
    searchParams,
    user ? activeProviderOf(user.id) : ('buffer' as const),
    postizOn && user
      ? getPostizSummary(db, { userId: user.id, identityId: identity?.id ?? null })
      : null,
    postizOn && identity ? getProviderConnections(identity.id, 'postiz') : []
  ])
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
      {postizOn && (
        <ProviderSection
          active={active}
          providers={[
            { id: 'buffer', available: bufferOn, connected: buffer?.status === 'connected' },
            { id: 'postiz', available: true, connected: postiz?.status === 'connected' }
          ]}
        />
      )}
      {/* The active provider's card comes first. */}
      {active === 'postiz' && postizCard}
      {/* LinkedIn, X, Threads, Facebook and Instagram: one Buffer card for them all. */}
      {postizOn && active === 'postiz' && bufferOn && (
        <p className="text-muted -mb-3 text-xs">
          Buffer is inactive: its accounts stay connected but nothing is
          published through it until you switch back.
        </p>
      )}
      {bufferOn && (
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
      {active !== 'postiz' && postizCard}
    </div>
  )
}
