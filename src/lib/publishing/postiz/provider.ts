import { countChars, FORMATS, type FormatId } from '@/lib/formats'
import { PLATFORMS, type PlatformSpec } from '@/lib/platforms'
import { PlatformApiError, PostImageError } from '../errors'
import {
  createMediaToken,
  isPrivateOrigin,
  type MediaVariant,
  videoMediaUrl,
  videoSubject
} from '../media-token'
import { type PublishingPlatformId, PUBLISHABLE_FORMATS } from '../platform'
import type {
  CreatedPost,
  PostCheck,
  PostizConfig,
  ProviderContext,
  PublishingProvider
} from '../provider'
import {
  createPostNow,
  findPost,
  type PostizContext,
  type PostizMedia,
  type PostizPostState,
  uploadFile,
  uploadFromUrl,
  waitForMedia
} from './api'
import { postizSettingsFor, toPostizHtml } from './networks'

/**
 * Every network as a publishing provider through the user's own Postiz
 * organization (./api, docs/POSTIZ.md). The connection's account id is the
 * Postiz channel (integration) id; the credential is the organization's API
 * key (./connection). Images and slides are uploaded to Postiz before the
 * post is created, so nothing depends on a link that expires; a video is
 * fetched by Postiz from a signed link to this app.
 *
 * Postiz answers before the network has the post, so a post comes back
 * `pending` unless it is out within a short wait; the engine then follows it
 * with checkPost (Postiz has no webhook it signs, so polling is the source of
 * truth). Postiz has no idempotency key: the engine's rule that nothing after
 * the create request is retried by itself carries over unchanged.
 */

const MB = 1024 * 1024

type PostizNetwork = {
  platform: PlatformSpec
  formats: FormatId[]
  maxPostLength: number
  measure: (text: string) => number
  /** Postiz's own cap for an uploaded image is 10 MB. */
  maxImageBytes: number
  /** The image as the network takes it (../buffer/image-variant), before upload. */
  imageVariant?: MediaVariant
  /** The thread and the reply go out as extra values in one Postiz post. */
  threads?: boolean
  /** The first comment goes out with the post, as its second value. */
  commentInPost?: boolean
  requiresImage?: boolean
  video?: { maxBytes: number }
  maxCarouselImages?: number
}

/** The same limits and choices as through Buffer, so a post behaves alike on either. */
const NETWORKS = {
  linkedin: {
    platform: PLATFORMS.linkedin,
    formats: PUBLISHABLE_FORMATS.linkedin,
    maxPostLength: FORMATS['linkedin.post'].limits.maxChars,
    measure: text => countChars(text, 'utf16'),
    maxImageBytes: 10 * MB,
    imageVariant: 'facebook',
    maxCarouselImages: FORMATS['linkedin.post'].media.carousel!.maxSlides,
    video: { maxBytes: 1024 * MB }
  },
  x: {
    platform: PLATFORMS.x,
    formats: PUBLISHABLE_FORMATS.x,
    threads: true,
    maxPostLength: FORMATS['x.post'].limits.maxChars,
    measure: text => countChars(text, 'x_weighted'),
    maxImageBytes: 5 * MB,
    video: { maxBytes: 512 * MB }
  },
  threads: {
    platform: PLATFORMS.threads,
    formats: PUBLISHABLE_FORMATS.threads,
    threads: true,
    maxPostLength: FORMATS['threads.post'].limits.maxChars,
    measure: text => countChars(text, 'utf16'),
    maxImageBytes: 8 * MB,
    imageVariant: 'facebook',
    video: { maxBytes: 1024 * MB }
  },
  facebook: {
    platform: PLATFORMS.facebook,
    formats: PUBLISHABLE_FORMATS.facebook,
    maxPostLength: 63_206,
    measure: text => countChars(text, 'utf16'),
    maxImageBytes: 10 * MB,
    imageVariant: 'facebook',
    commentInPost: true,
    maxCarouselImages: FORMATS['facebook.post'].media.carousel!.maxSlides,
    video: { maxBytes: 1024 * MB }
  },
  instagram: {
    platform: PLATFORMS.instagram,
    formats: PUBLISHABLE_FORMATS.instagram,
    maxPostLength: FORMATS['instagram.caption'].limits.maxChars,
    measure: text => countChars(text, 'utf16'),
    maxImageBytes: 10 * MB,
    imageVariant: 'instagram',
    requiresImage: true,
    maxCarouselImages: FORMATS['instagram.caption'].media.carousel!.maxSlides,
    video: { maxBytes: 300 * MB }
  },
  youtube: {
    platform: PLATFORMS.youtube,
    formats: PUBLISHABLE_FORMATS.youtube,
    maxPostLength: FORMATS['youtube.short'].limits.maxChars,
    measure: text => countChars(text, 'utf16'),
    maxImageBytes: 10 * MB,
    video: { maxBytes: 1024 * MB }
  }
} satisfies Record<PublishingPlatformId, PostizNetwork>

/** How long Publish now waits for Postiz to send the post, looking every 2 s. */
const INLINE_WAIT_MS = 6000
const INLINE_CHECK_DELAY_MS = 2000

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

/** A prepared image is carried through the engine as this JSON. */
const encodeMedia = (media: PostizMedia) => JSON.stringify({ id: media.id, path: media.path })
export function decodeMedia(ref: string): PostizMedia {
  try {
    const value = JSON.parse(ref) as Record<string, unknown>
    if (typeof value.id === 'string' && typeof value.path === 'string') {
      return { id: value.id, path: value.path }
    }
  } catch {
    // fall through
  }
  throw new PostImageError("The post's image was not prepared for Postiz. Try again.")
}

/**
 * Where a Postiz post stands. ERROR with a link means the post went out and
 * only a follow-up (a comment) failed, so it counts as published. DRAFT is
 * never made by the app: if a post is one, it is not going out by itself.
 */
export function toPostCheck(post: PostizPostState | null, name: string): PostCheck {
  if (!post) return { state: 'pending', url: null, publishedAt: null, error: null }
  if (post.state === 'PUBLISHED' || (post.state === 'ERROR' && post.releaseURL)) {
    return { state: 'published', url: post.releaseURL, publishedAt: post.publishDate, error: null }
  }
  if (post.state === 'ERROR') {
    return {
      state: 'failed',
      url: null,
      publishedAt: null,
      error: post.error ? `${name} did not publish the post: ${post.error}` : `${name} did not publish the post.`
    }
  }
  if (post.state === 'DRAFT') {
    return {
      state: 'failed',
      url: null,
      publishedAt: null,
      error: `Postiz holds the post as a draft, so it did not go out to ${name}.`
    }
  }
  return { state: 'pending', url: null, publishedAt: null, error: null }
}

function postizProvider(network: PostizNetwork): PublishingProvider<PostizConfig> {
  const name = network.platform.name
  const api = (ctx: ProviderContext<PostizConfig>): PostizContext => ({
    baseUrl: ctx.config.baseUrl,
    apiKey: ctx.accessToken,
    fetchFn: ctx.fetchFn,
    platformName: name
  })
  const upload = async (
    ctx: ProviderContext<PostizConfig>,
    image: { bytes: Buffer; mediaType: string },
    label: string
  ) => {
    let ready = image
    if (network.imageVariant) {
      const { imageForVariant } = await import('../buffer/image-variant')
      ready = await imageForVariant(network.imageVariant, image)
    }
    if (ready.bytes.length > network.maxImageBytes) {
      throw new PostImageError(
        `${label} is larger than the ${network.maxImageBytes / MB} MB ${name} allows. Replace it with a smaller one.`
      )
    }
    return uploadFile(api(ctx), { ...ready, name: 'post' })
  }
  return {
    platform: network.platform,
    via: 'Postiz',
    publishScope: null,
    formats: network.formats,
    threads: network.threads,
    commentInPost: network.commentInPost,
    requiresImage: network.requiresImage,
    video: network.video,
    maxPostLength: network.maxPostLength,
    measure: network.measure,
    toApiText: toPostizHtml,
    authorIdOf: integrationId => integrationId,

    prepareImage: async (ctx, { image }) =>
      encodeMedia(await upload(ctx, image, "The post's image")),

    ...(network.maxCarouselImages
      ? {
          carousel: { delivery: 'images' as const, maxSlides: network.maxCarouselImages },
          prepareCarousel: async (ctx, { slides }) => {
            const refs: string[] = []
            for (const [i, slide] of slides.entries()) {
              refs.push(encodeMedia(await upload(ctx, slide, `Slide ${i + 1}`)))
            }
            return refs
          }
        } satisfies Partial<PublishingProvider<PostizConfig>>
      : {}),

    createPost: async (ctx, post): Promise<CreatedPost> => {
      let media: PostizMedia[] = []
      if (post.video) {
        const max = network.video?.maxBytes
        if (!max) throw new PostImageError(`${name} video posts cannot be published from here.`)
        if (post.video.byteSize !== null && post.video.byteSize > max) {
          throw new PostImageError(`The video is larger than the ${max / MB} MB ${name} allows.`)
        }
        if (isPrivateOrigin(ctx.config.appUrl)) {
          throw new PostImageError(
            `Postiz cannot download this post's video from ${new URL(ctx.config.appUrl).origin}, which only this computer can reach. Set PUBLISHING_MEDIA_URL to a public address of the app, then try again.`
          )
        }
        // Uploading publishes nothing, so this is before the post and safe to retry.
        const uploaded = await uploadFromUrl(
          api(ctx),
          videoMediaUrl(
            ctx.config.appUrl,
            createMediaToken(ctx.config.encryptionKey, videoSubject(post.video.id))
          )
        )
        media = [await waitForMedia(api(ctx), uploaded)]
      } else if (post.carousel) {
        media = post.carousel.refs.map(decodeMedia)
      } else if (post.image) {
        media = [decodeMedia(post.image.ref)]
      }
      // The post, then a thread's other posts (or the reply), then the
      // first comment where it goes out with the post.
      const values = [
        { content: post.text, image: media },
        ...(post.replies ?? []).map(content => ({ content, image: [] })),
        ...(post.comment ? [{ content: post.comment, image: [] }] : [])
      ]
      const postId = await createPostNow(api(ctx), {
        integrationId: post.authorId,
        values,
        settings: postizSettingsFor(network.platform.id as PublishingPlatformId, {
          video: post.video ? { title: post.video.title } : null,
          carousel: Boolean(post.carousel)
        })
      })
      // Usually out within seconds: wait a little so Publish now can say so.
      // A failed look changes nothing; the engine follows a pending post.
      let check: PostCheck = { state: 'pending', url: null, publishedAt: null, error: null }
      const checks = Math.floor((ctx.config.inlineWaitMs ?? INLINE_WAIT_MS) / INLINE_CHECK_DELAY_MS)
      for (let i = 0; i < checks && check.state === 'pending'; i++) {
        await sleep(INLINE_CHECK_DELAY_MS)
        check = await findPost(api(ctx), postId)
          .then(state => toPostCheck(state, name))
          .catch(() => check)
      }
      if (check.state === 'failed') {
        // Postiz gave up before the network had it: no unknown outcome.
        throw new PlatformApiError(check.error ?? `${name} did not take the post.`, 'rejected_by_platform')
      }
      return {
        postId,
        url: check.url,
        pending: check.state === 'pending',
        publishedAt: check.publishedAt
      }
    },

    checkPost: async (ctx, postId) => toPostCheck(await findPost(api(ctx), postId), name),

    // Postiz gives the post's link once it is out; its id alone is not one.
    postUrl: () => null
  }
}

export const POSTIZ_PROVIDERS: Record<PublishingPlatformId, PublishingProvider<PostizConfig>> = {
  linkedin: postizProvider(NETWORKS.linkedin),
  x: postizProvider(NETWORKS.x),
  threads: postizProvider(NETWORKS.threads),
  facebook: postizProvider(NETWORKS.facebook),
  instagram: postizProvider(NETWORKS.instagram),
  youtube: postizProvider(NETWORKS.youtube)
}
