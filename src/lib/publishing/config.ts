import 'server-only'

import { db } from '@/db'
import { env } from '~/env'
import type { PublishDeps } from './engine'
import {
  BUFFER_PLATFORM_IDS,
  type BufferPlatformId,
  PUBLISHING_PLATFORM_IDS,
  type PublishingPlatformId
} from './platform'
import {
  type BufferConfig,
  parseScopes,
  type PostizConfig,
  type PublishConfigs
} from './provider'
import { getActiveProvider } from './provider-settings'
import {
  DEFAULT_PUBLISHING_PROVIDER,
  type PublishingProviderId
} from './status'
import { callbackPath } from './routes'
import { parseEncryptionKey } from './token-crypto'

/** Where the user's browser reaches the app: OAuth and connect pages return here. */
export const appUrl = () => env.BETTER_AUTH_URL ?? env.NEXT_PUBLIC_APP_URL

/** LINKEDIN_PUBLISHING, X_PUBLISHING, THREADS_PUBLISHING, FACEBOOK_PUBLISHING or INSTAGRAM_PUBLISHING. */
const bufferSwitch = (platform: BufferPlatformId) =>
  ({
    linkedin: env.LINKEDIN_PUBLISHING,
    x: env.X_PUBLISHING,
    threads: env.THREADS_PUBLISHING,
    facebook: env.FACEBOOK_PUBLISHING,
    instagram: env.INSTAGRAM_PUBLISHING,
    youtube: env.YOUTUBE_PUBLISHING
  })[platform]

/**
 * Where Buffer sends the user back after they connect their Buffer account:
 * /api/integrations/buffer/callback, on BUFFER_REDIRECT_URI's origin (the
 * app's by default). It must be registered on the Buffer app client.
 */
const bufferRedirectUri = () =>
  new URL(callbackPath('buffer'), env.BUFFER_REDIRECT_URI ?? appUrl()).toString()

/**
 * Publishing to `platform` (X, Threads, Facebook or Instagram) through Buffer,
 * or null when it is off or there is no encryption key. With a Buffer app
 * client id (and its secret, for a confidential client), users connect their
 * Buffer account on Buffer's consent screen; without one, nobody can connect
 * Buffer, but connections made earlier with a pasted API key still publish.
 */
export function bufferConfig(
  platform: BufferPlatformId = 'x'
): BufferConfig | null {
  if (bufferSwitch(platform) === 'off' || !env.TOKEN_ENCRYPTION_KEY) {
    return null
  }
  return {
    oauth:
      env.BUFFER_CLIENT_ID
        ? {
            clientId: env.BUFFER_CLIENT_ID,
            clientSecret: env.BUFFER_CLIENT_SECRET,
            redirectUri: bufferRedirectUri(),
            scopes: parseScopes(env.BUFFER_SCOPES)
          }
        : null,
    tokenEncryptionKey: parseEncryptionKey(
      env.BUFFER_TOKEN_ENCRYPTION_KEY ?? env.TOKEN_ENCRYPTION_KEY
    ),
    apiUrl: env.BUFFER_API_URL,
    // Where Buffer downloads post images from: a tunnel in local development.
    appUrl: env.PUBLISHING_MEDIA_URL ?? appUrl(),
    encryptionKey: parseEncryptionKey(env.TOKEN_ENCRYPTION_KEY)
  }
}

/**
 * Any Buffer platform's config: they share the key that signs image links,
 * and the app client the Buffer connection is made with.
 */
export function anyBufferConfig(): BufferConfig | null {
  for (const platform of BUFFER_PLATFORM_IDS) {
    const config = bufferConfig(platform)
    if (config) return config
  }
  return null
}

/** The networks publishing through Buffer is on for, in Settings' order. */
export const enabledBufferPlatforms = (): BufferPlatformId[] =>
  BUFFER_PLATFORM_IDS.filter(platform => bufferConfig(platform) !== null)

/**
 * The config users connect their Buffer account with, or null when they
 * cannot: no network goes through Buffer, or there is no Buffer app client.
 */
export function bufferConnectConfig():
  | (BufferConfig & { oauth: NonNullable<BufferConfig['oauth']> })
  | null {
  const config = anyBufferConfig()
  return config?.oauth ? { ...config, oauth: config.oauth } : null
}

/** The config of every platform publishing is set up for: all through Buffer. */
export function publishConfigs(): PublishConfigs {
  const configs: PublishConfigs = {}
  for (const platform of BUFFER_PLATFORM_IDS) {
    const config = bufferConfig(platform)
    if (config) configs[platform] = config
  }
  return configs
}

/**
 * Publishing through self-hosted Postiz (docs/POSTIZ.md), or null when it is
 * not set up: POSTIZ_BASE_URL, POSTIZ_JWT_SECRET and TOKEN_ENCRYPTION_KEY
 * (which encrypts each user's Postiz key) are all needed. In production the
 * base must be HTTPS: the organization keys travel in its requests.
 */
export function postizConfig(): PostizConfig | null {
  const baseUrl = env.POSTIZ_BASE_URL
  if (!baseUrl || !env.POSTIZ_JWT_SECRET || !env.TOKEN_ENCRYPTION_KEY) return null
  if (process.env.NODE_ENV === 'production' && !baseUrl.startsWith('https://')) {
    console.error('POSTIZ_BASE_URL must be HTTPS in production; Postiz is off.')
    return null
  }
  return {
    baseUrl,
    jwtSecret: env.POSTIZ_JWT_SECRET,
    appUrl: env.PUBLISHING_MEDIA_URL ?? appUrl(),
    encryptionKey: parseEncryptionKey(env.TOKEN_ENCRYPTION_KEY)
  }
}

/**
 * The key the signed media links (/api/publishing-media) are signed and
 * checked with: TOKEN_ENCRYPTION_KEY, whichever provider is set up. Null
 * when neither is (the links then answer 404, as before Postiz).
 */
export function mediaSigningKey(): Buffer | null {
  return (anyBufferConfig() ?? postizConfig())?.encryptionKey ?? null
}

/**
 * The provider the user's posts go out through. Without Postiz on this
 * server it is always Buffer, and the database is not asked.
 */
export async function activeProviderOf(userId: string): Promise<PublishingProviderId> {
  if (!postizConfig()) return DEFAULT_PUBLISHING_PROVIDER
  return getActiveProvider(db, userId)
}

/** The platforms that can be published to through `provider` on this server. */
export function configuredPlatformsFor(provider: PublishingProviderId): PublishingPlatformId[] {
  if (provider === 'postiz') return postizConfig() ? [...PUBLISHING_PLATFORM_IDS] : []
  return Object.keys(publishConfigs()) as PublishingPlatformId[]
}

/**
 * Whether publishing to `platform` is set up on this server; without one,
 * whether any platform is (then the app reads its publishing tables).
 */
export function isPublishingConfigured(platform?: PublishingPlatformId): boolean {
  const configs = publishConfigs()
  if (postizConfig()) return true
  return platform ? Boolean(configs[platform]) : Object.keys(configs).length > 0
}

/** Everything publishing needs, against the app's database; null when nothing is set up. */
export function publishDeps(): PublishDeps | null {
  const configs = publishConfigs()
  const postiz = postizConfig()
  if (Object.keys(configs).length === 0 && !postiz) return null
  return { database: db, configs, ...(postiz && { postiz }) }
}
