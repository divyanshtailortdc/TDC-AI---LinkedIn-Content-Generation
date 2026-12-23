import type { FormatId } from '@/lib/formats'
import type { PlatformSpec } from '@/lib/platforms'
import type { BufferOAuthConfig } from './buffer/oauth'
import {
  bufferFacebookProvider,
  bufferInstagramProvider,
  bufferLinkedInProvider,
  bufferThreadsProvider,
  bufferXProvider,
  bufferYouTubeProvider
} from './buffer/provider'
import { BUNDLE_PROVIDERS } from './bundle/provider'
import { canPublishTo, type PublishingPlatformId } from './platform'
import { POSTIZ_PROVIDERS } from './postiz/provider'
import {
  DEFAULT_PUBLISHING_PROVIDER,
  type PublicationErrorCode,
  type PublishingProviderId
} from './status'

/**
 * The publishing providers, one per platform the app publishes to, behind
 * one shape. The engine, connections and settings look a provider up by a
 * post's (or a connection's) platform and never import a provider's own
 * modules, so adding a platform adds a provider here rather than changing them.
 *
 *   linkedin   A LinkedIn profile or page through Buffer, like the others
 *              (since 2026-11-16; ./linkedin, the direct REST API, is no longer used)
 *   x          X through Buffer's API: a channel of the Buffer account the
 *              user connected once through Buffer's OAuth (./buffer)
 *   threads    A Threads account through Buffer, connected the same way
 *   facebook   A Facebook Page through Buffer, likewise
 *   instagram  An Instagram professional account through Buffer, likewise
 *   youtube    A YouTube channel through Buffer, for Shorts
 *
 * No `server-only` import, so tests can run what uses it.
 */

export type FetchFn = typeof fetch

/** What every provider's config holds: the key tokens are encrypted with. */
export type BaseConfig = { encryptionKey: Buffer }

/**
 * X, Facebook or Instagram through Buffer: where Buffer's API is, and where
 * it fetches images from.
 */
export type BufferConfig = BaseConfig & {
  /**
   * The app client users authorize through Buffer's consent screen; null
   * without one, when nobody can connect Buffer (connections made earlier
   * with a pasted API key still publish).
   */
  oauth: BufferOAuthConfig | null
  /**
   * Encrypts the Buffer connections' tokens (BUFFER_TOKEN_ENCRYPTION_KEY);
   * `encryptionKey` when unset. `encryptionKey` itself still reads older
   * connections' own tokens and signs image links and OAuth state.
   */
  tokenEncryptionKey?: Buffer
  apiUrl: string
  /** The app's public origin, for the signed image links Buffer fetches. */
  appUrl: string
  /** How long Publish now waits for Buffer to send the post (default 6 s; tests 0). */
  inlineWaitMs?: number
}

/**
 * Every network through the user's own Postiz organization (./postiz): where
 * Postiz's backend is, how to create a user's organization, and where Postiz
 * fetches videos from.
 */
export type PostizConfig = BaseConfig & {
  /** Postiz's backend, e.g. https://postiz.example.com/api. */
  baseUrl: string
  /** Postiz's JWT_SECRET: signs organization creation only. */
  jwtSecret: string
  /** The app's public origin, for the signed video links Postiz fetches. */
  appUrl: string
  /** How long Publish now waits for Postiz to send the post (default 6 s; tests 0). */
  inlineWaitMs?: number
}

/**
 * Every network through Bundle.social (./bundle, docs/BUNDLE_SOCIAL.md): the
 * app's one API key, and where Bundle imports videos from. A connection's
 * credential (ProviderContext.accessToken) is its identity's Bundle team id.
 */
export type BundleConfig = BaseConfig & {
  /** e.g. https://api.bundle.social */
  baseUrl: string
  /** The organization's API key: server-side only, never sent to a browser. */
  apiKey: string
  /** The app's public origin, for the signed video links Bundle imports. */
  appUrl: string
  /** How long Publish now waits for the post to go out (default 6 s; tests 0). */
  inlineWaitMs?: number
}

/** A platform's config: Buffer's, or Postiz's or Bundle's for a connection through them. */
export type PlatformConfig = BufferConfig | PostizConfig | BundleConfig

/** What an OAuth token request gives: Buffer's tokens. */
export type TokenSet = {
  accessToken: string
  accessTokenExpiresAt: Date
  refreshToken: string | null
  refreshTokenExpiresAt: Date | null
  scopes: string[]
}

/** Space- or comma-separated scopes, each once. */
export function parseScopes(value: string | null | undefined): string[] {
  return [...new Set((value ?? '').split(/[\s,]+/).filter(Boolean))]
}

/** The config of each platform publishing is set up for. */
export type PublishConfigs = {
  linkedin?: BufferConfig
  x?: BufferConfig
  threads?: BufferConfig
  facebook?: BufferConfig
  instagram?: BufferConfig
  youtube?: BufferConfig
}

/** What a provider call runs with: the user's decrypted credential and the platform's config. */
export type ProviderContext<C extends BaseConfig = PlatformConfig> = {
  accessToken: string
  config: C
  fetchFn?: FetchFn
}

/** The account a connection publishes as: for Buffer, the channel. */
export type AccountInfo = {
  memberId: string
  name: string | null
  pictureUrl: string | null
}

export type PostImage = {
  bytes: Buffer
  mediaType: string
  altText: string | null
}

/**
 * A Reel's or Short's video (src/lib/video). The provider links to it by id:
 * a signed link to /api/publishing-media/video, which serves the file.
 */
export type PostVideo = {
  /** The post_videos row. */
  id: string
  mediaType: string
  byteSize: number | null
  /** The video's title, where the platform shows one (a YouTube Short). */
  title: string | null
  /**
   * Made by the app (a recorded Reel or Short), so disclosed as AI-made
   * where the network asks; false for a video the user uploaded. Absent
   * counts as made by the app, as every video was before uploads.
   */
  aiGenerated?: boolean
}

/** One drawn slide of a carousel post, in swipe order. */
export type PostSlideImage = PostImage & { id: string }

export type CreatedPost = {
  /** The platform's id for the post (for X, Buffer's). */
  postId: string
  /** Its link, when the platform gives one; otherwise postUrl(postId). */
  url: string | null
  /**
   * Handed on but not out yet (Buffer sends it to X after answering):
   * checkPost follows it until it is published or failed.
   */
  pending: boolean
  publishedAt: Date | null
}

export type PostCheck = {
  state: 'published' | 'pending' | 'failed'
  url: string | null
  publishedAt: Date | null
  /** Why it failed, for the user. */
  error: string | null
  /**
   * How a failure is recorded; rejected_by_platform when absent. A provider
   * that cannot rule out the post being out (Bundle's interrupted publish)
   * says unknown_outcome, so it is never retried by itself.
   */
  errorCode?: PublicationErrorCode
}

/** What a provider read of a published post's results (postMetrics). */
export type ProviderPostMetrics = {
  /** Null when the service has no numbers for it yet. */
  metrics: Array<{ type: string; value: number; unit: string }> | null
  /** When the service last read the network. */
  updatedAt: Date | null
}

export type PublishingProvider<C extends BaseConfig = PlatformConfig> = {
  platform: PlatformSpec
  /** The service posts go through, when not the platform's own API ("Buffer"). */
  via?: string
  /** The scope a grant needs to publish; null when there are no scopes. */
  publishScope: string | null
  /** The formats (src/lib/formats) it can publish: PUBLISHABLE_FORMATS. */
  formats: FormatId[]
  /**
   * Publishes a thread in one request: createPost takes the posts after the
   * first, and the first comment, as `replies`, each a reply to the one
   * before (X through Buffer). Without it, the comment goes through addComment.
   */
  threads?: boolean
  /**
   * The first comment goes out with the post itself: createPost takes it as
   * `comment` (Facebook through Buffer), instead of through addComment.
   */
  commentInPost?: boolean
  /** The platform refuses a post without an image (Instagram). */
  requiresImage?: boolean
  /**
   * Publishes a video post (a Reel, a Short) with its video, at most
   * `maxBytes` large; absent when the provider publishes no video.
   */
  video?: { maxBytes: number }
  /**
   * How it publishes a carousel, when it does: one PDF document shown page
   * by page (LinkedIn), or several images in one post (Instagram, Facebook
   * through Buffer), at most `maxSlides`.
   */
  carousel?: { delivery: 'document' | 'images'; maxSlides: number }
  /**
   * Readies a carousel's slides and returns what createPost attaches as
   * `carousel.refs`: the uploaded document's URN, or one link per slide.
   * Publishes nothing, so a failure here is safe to retry.
   */
  prepareCarousel?: (
    ctx: ProviderContext<C>,
    input: {
      authorId: string
      draftId: string
      slides: PostSlideImage[]
      /** The carousel's title: a document post shows it (its cover's headline). */
      title: string
      now: Date
    }
  ) => Promise<string[]>
  /** The longest post the platform takes, as `measure` counts. */
  maxPostLength: number
  measure: (text: string) => number
  /** The post's text in the API's format. */
  toApiText: (text: string) => string
  /** The id posts go out as, from the connection's account id. */
  authorIdOf: (accountId: string) => string
  /**
   * Readies the post's image and returns what createPost attaches. Publishes
   * nothing, so a failure here is safe to retry.
   */
  prepareImage: (
    ctx: ProviderContext<C>,
    input: { authorId: string; draftId: string; image: PostImage; now: Date }
  ) => Promise<string>
  /** Creates the post. Not idempotent: see the engine on what a failure means. */
  createPost: (
    ctx: ProviderContext<C>,
    post: {
      authorId: string
      text: string
      /** Only for a provider with `threads`; the image goes on the first post. */
      replies?: string[]
      /** Only for a provider with `commentInPost`. */
      comment?: string
      image?: { ref: string; altText: string | null }
      /** Only for a provider with `carousel`: what prepareCarousel returned. */
      carousel?: { refs: string[]; title: string; altTexts: Array<string | null> }
      /** Only for a provider with `video`: the post is that video (a Reel, a Short). */
      video?: PostVideo
      /**
       * The publication's own id for the post, the same on every attempt: a
       * provider with an idempotency key (Bundle's referenceKey) sends it, so
       * a retry finds the post an earlier attempt made instead of a second.
       */
      referenceKey?: string
    }
  ) => Promise<CreatedPost>
  /** Where a `pending` post stands; only for providers that return one. */
  checkPost?: (ctx: ProviderContext<C>, postId: string) => Promise<PostCheck>
  /**
   * The numbers the network reports for a published post, as the service
   * names them (src/lib/performance/numbers.ts reads them); absent when the
   * provider cannot read results. Throws a PlatformApiError when refused.
   */
  postMetrics?: (
    ctx: ProviderContext<C>,
    postId: string
  ) => Promise<ProviderPostMetrics>
  /** Adds the first comment; absent when the platform's posts carry none. */
  addComment?: (
    ctx: ProviderContext<C>,
    postId: string,
    authorId: string,
    text: string
  ) => Promise<string | null>
  /** Deletes a published post; absent when the API cannot. */
  deletePost?: (ctx: ProviderContext<C>, postId: string) => Promise<void>
  /** Where a post can be opened, from its id; null when the id is not enough. */
  postUrl: (postId: string) => string | null
  /** Renews an access token (OAuth providers whose app was granted refresh). */
  refreshAccessToken?: (
    config: C,
    refreshToken: string,
    fetchFn?: FetchFn,
    now?: number
  ) => Promise<TokenSet>
}

const BUFFER_PROVIDERS: Record<PublishingPlatformId, PublishingProvider<any>> = {
  linkedin: bufferLinkedInProvider,
  x: bufferXProvider,
  threads: bufferThreadsProvider,
  facebook: bufferFacebookProvider,
  instagram: bufferInstagramProvider,
  youtube: bufferYouTubeProvider
}

/**
 * The provider for `platform` through `via` (Buffer unless told otherwise, as
 * every row made before Postiz is); throws for a platform that has none.
 */
export function providerFor(
  platform: string,
  via: PublishingProviderId = DEFAULT_PUBLISHING_PROVIDER
): PublishingProvider<any> {
  if (!canPublishTo(platform)) {
    throw new Error(`No publishing provider for platform "${platform}".`)
  }
  if (via === 'bundle') return BUNDLE_PROVIDERS[platform]
  return via === 'postiz' ? POSTIZ_PROVIDERS[platform] : BUFFER_PROVIDERS[platform]
}

export { PlatformApiError, PlatformOAuthError, PostImageError } from './errors'
