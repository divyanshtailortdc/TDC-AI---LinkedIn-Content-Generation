import type { Metadata } from 'next'
import { NoIdentity } from '@/components/no-identity'
import { loadChannels } from '@/lib/channels'
import { getIdentity } from '@/lib/identity'
import { PLATFORMS, type PlatformId } from '@/lib/platforms'
import { activeProviderOf, configuredPlatformsFor } from '@/lib/publishing/config'
import { requireUser } from '@/lib/session'
import { getCurrentConnections } from '@/lib/publishing/current-connection'
import { loadMediaGoalChoices } from '~/lib/media-upload/goal'
import { uploadPlatforms } from '~/lib/media-upload/rules'
import { canStoreUploads } from '~/lib/media/image-store'
import {
  CreateFromMediaClient,
  type PlatformChoice
} from './create-from-media-client'

export const metadata: Metadata = { title: 'Create from media' }

export const dynamic = 'force-dynamic'
// Publish now publishes every platform's post in the action's request.
export const maxDuration = 300

export default async function CreateFromMediaPage() {
  const identity = await getIdentity()
  if (!identity) return <NoIdentity title="Create from media" />

  // Through the identity's active provider (Buffer unless it chose another).
  const user = await requireUser()
  const configured: PlatformId[] = configuredPlatformsFor(await activeProviderOf(user.id, identity.id))
  const [channels, connections, goals] = await Promise.all([
    loadChannels(identity.id),
    configured.length > 0 ? getCurrentConnections(identity.id) : [],
    loadMediaGoalChoices(identity.id)
  ])

  // Every platform media can go to, in the registry's order: whether the
  // identity posts there, and whether it can be published to from here.
  const platforms: PlatformChoice[] = [
    ...new Set([...uploadPlatforms('video'), ...uploadPlatforms('image')])
  ].map(id => {
    const connection = connections.find(c => c.platform === id)
    return {
      id,
      label: PLATFORMS[id].name,
      postsHere: channels.platforms.includes(id),
      publishing: configured.includes(id),
      connected: Boolean(
        connection && connection.status === 'connected' && connection.canPublish
      ),
      accountName: connection?.name ?? null
    }
  })

  return (
    <CreateFromMediaClient
      platforms={platforms}
      goals={goals}
      storageReady={canStoreUploads()}
      identityName={identity.name}
    />
  )
}
