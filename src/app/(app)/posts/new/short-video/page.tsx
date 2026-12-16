import type { Metadata } from 'next'
import { NoIdentity } from '@/components/no-identity'
import { loadChannels } from '@/lib/channels'
import { getIdentity } from '@/lib/identity'
import { PLATFORMS, type PlatformId } from '@/lib/platforms'
import { publishConfigs } from '@/lib/publishing/config'
import { getCurrentConnections } from '@/lib/publishing/current-connection'
import { loadBrandTheme } from '~/lib/ai/context'
import { loadMediaGoalChoices } from '~/lib/media-upload/goal'
import { uploadPlatforms } from '~/lib/media-upload/rules'
import { canStoreUploads } from '~/lib/media/image-store'
import { captionColors } from '~/lib/video/edit/plan'
import type { PlatformChoice } from '../create-from-media-client'
import { ShortVideoClient } from './short-video-client'

export const metadata: Metadata = { title: 'Short video' }

export const dynamic = 'force-dynamic'
// Making the posts starts their videos after the response, in this function.
export const maxDuration = 300

export default async function ShortVideoPage() {
  const identity = await getIdentity()
  if (!identity) return <NoIdentity title="Short video" />

  const configured = Object.keys(publishConfigs()) as PlatformId[]
  const [channels, connections, brand, goals] = await Promise.all([
    loadChannels(identity.id),
    configured.length > 0 ? getCurrentConnections(identity.id) : [],
    loadBrandTheme(identity.id),
    loadMediaGoalChoices(identity.id)
  ])
  const platforms: PlatformChoice[] = uploadPlatforms('video').map(id => {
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
    <ShortVideoClient
      platforms={platforms}
      goals={goals}
      storageReady={canStoreUploads()}
      identityName={identity.name}
      captionColors={captionColors(brand)}
    />
  )
}
