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
  BundleConfig,
  CreatedPost,
  PostCheck,
  PostVideo,
  ProviderContext,
  PublishingProvider
} from '../provider'
import {
  type BundleContext,
  type BundlePostState,
  createPost,
  getPost,
  uploadFile,
  uploadFromUrl,
  uploadLarge
} from './api'
import { BUNDLE_TYPE_OF } from './networks'

/**
 * Every network the app publishes to, through Bundle.social
 * (docs/BUNDLE_SOCIAL.md). The connection's account id is the Bundle social
 * account; the credential (ProviderContext.accessToken) is the identity's
 * Bundle team id, and the app's one API key is in the config. A team holds one
 * account per platform type, so (team, type) names exactly one account.
 *
 * Images and slides are uploaded to Bundle before the post is created; a
 * video is imported by Bundle from a signed link to this app (or, where the
 * app is not publicly reachable, uploaded byte for byte). Each create carries
 * the publication's id as Bundle's referenceKey, so a create that got no
 * answer is sent again safely. Bundle answers before the network has the
 * post: it comes back `pending` unless it is out within a short wait, and
 * the engine follows it with checkPost (and the signed webhook triggers that
 * check early).
 */

const MB = 1024 * 1024

type BundleNetwork = {
  platform: PlatformSpec
  formats: FormatId[]
  maxPostLength: number
  measure: (text: string) => number
  /** Bundle takes images of up to 25 MB; some networks take less. */
  maxImageBytes: number
  imageVariant?: MediaVariant
  /** The first comment goes out with the post (Bundle's firstComment). */
  commentInPost?: boolean
  requiresImage?: boolean
  video?: { maxBytes: number }
  maxCarouselImages?: number
}

/** The same limits and choices as through Buffer and Postiz, so a post behaves alike. */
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
    // A single post. An X thread goes through Bundle's comments API, which
    // the app does not use, so threads are copied and posted by hand.
    formats: ['x.post'],
    commentInPost: true,
    maxPostLength: FORMATS['x.post'].limits.maxChars,
    measure: text => countChars(text, 'x_weighted'),
    maxImageBytes: 5 * MB,
    video: { maxBytes: 512 * MB }
  },
  threads: {
    platform: PLATFORMS.threads,
    formats: PUBLISHABLE_FORMATS.threads,
    commentInPost: true,
    maxPostLength: FORMATS['threads.post'].limits.maxChars,
    measure: text => countChars(text, 'utf16'),
    maxImageBytes: 8 * MB,
    imageVariant: 'facebook',
    video: { maxBytes: 1024 * MB }
  },
  facebook: {
    platform: PLATFORMS.facebook,
    formats: PUBLISHABLE_FORMATS.facebook,
    commentInPost: true,
    maxPostLength: 63_206,
    measure: text => countChars(text, 'utf16'),
    maxImageBytes: 10 * MB,
    imageVariant: 'facebook',
    maxCarouselImages: FORMATS['facebook.post'].media.carousel!.maxSlides,
    video: { maxBytes: 1024 * MB }
  },
  instagram: {
    platform: PLATFORMS.instagram,
    formats: PUBLISHABLE_FORMATS.instagram,
    maxPostLength: FORMATS['instagram.caption'].limits.maxChars,
    measure: text => countChars(text, 'utf16'),
    maxImageBytes: 8 * MB,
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
} satisfies Record<PublishingPlatformId, BundleNetwork>

/** Over this, a video goes by Bundle's direct upload instead of the simple one. */
const SIMPLE_UPLOAD_MAX_BYTES = 90 * MB

/** How long Publish now waits for the post to go out, looking every 2 s. */
const INLINE_WAIT_MS = 6000
const INLINE_CHECK_DELAY_MS = 2000

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

/** A prepared image is carried through the engine as its Bundle upload id. */
const UPLOAD_PREFIX = 'bundle-upload:'
const encodeUpload = (id: string) => `${UPLOAD_PREFIX}${id}`
export function decodeUpload(ref: string): string {
  if (ref.startsWith(UPLOAD_PREFIX) && ref.length > UPLOAD_PREFIX.length) {
    return ref.slice(UPLOAD_PREFIX.length)
  }
  throw new PostImageError("The post's image was not prepared for publishing. Try again.")
}

/** The referenceKey a publication's post is created with. */
export const referenceKeyOf = (publicationId: string) => `tdc-pub-${publicationId}`

/**
 * Where a Bundle post stands, for one platform type. Bundle is the source of
 * truth: published only on POSTED, failed only on a final ERROR; anything
 * that means "it may be out" is an unknown outcome, never a plain failure.
 */
export function toPostCheck(
  post: BundlePostState | null,
  type: string,
  name: string,
  teamId?: string
): PostCheck {
  const pending: PostCheck = { state: 'pending', url: null, publishedAt: null, error: null }
  if (!post) {
    return {
      state: 'failed',
      url: null,
      publishedAt: null,
      error: `The post could no longer be found before ${name} confirmed it. Check your ${name} profile before trying again.`,
      errorCode: 'unknown_outcome'
    }
  }
  if (teamId && post.teamId && post.teamId !== teamId) {
    // Never another identity's post: refuse to read anything from it.
    return {
      state: 'failed',
      url: null,
      publishedAt: null,
      error: `${name} could not confirm the post. Check your ${name} profile before trying again.`,
      errorCode: 'unknown_outcome'
    }
  }
  const failure = post.errors[type]
  switch (post.status) {
    case 'POSTED':
      return {
        state: 'published',
        url: post.external[type]?.permalink ?? null,
        publishedAt: post.postedDate,
        error: null
      }
    case 'ERROR':
      if (failure?.code === 'PUBLISH:INTERRUPTED') {
        return {
          state: 'failed',
          url: null,
          publishedAt: null,
          error: `Publishing to ${name} was interrupted before ${name} confirmed it. It may already be live: check your profile before trying again.`,
          errorCode: 'unknown_outcome'
        }
      }
      return {
        state: 'failed',
        url: null,
        publishedAt: null,
        error: `${name} did not publish the post${failure?.message || post.error ? `: ${failure?.message ?? post.error}` : '.'}`
      }
    case 'DRAFT':
      // Bundle turns a post back into a draft when its account is removed.
      return {
        state: 'failed',
        url: null,
        publishedAt: null,
        error: `The ${name} account was removed before the post went out. Reconnect it and publish again.`
      }
    case 'DELETED':
      return {
        state: 'failed',
        url: null,
        publishedAt: null,
        error: `The post was removed before ${name} confirmed it. Check your ${name} profile before trying again.`,
        errorCode: 'unknown_outcome'
      }
    default:
      // SCHEDULED, PROCESSING, RETRYING, REVIEW: on its way.
      return pending
  }
}

/** Bundle's per-platform `data` for one post (Bundle's documented platform parameters). */
export function bundlePostData(
  platform: PublishingPlatformId,
  post: {
    text: string
    /** Uploaded images (one, or a carousel's slides) with their alt texts. */
    images: Array<{ uploadId: string; altText: string | null }>
    video: (Pick<PostVideo, 'title' | 'aiGenerated'> & { uploadId: string }) | null
  }
): Record<string, unknown> {
  const { text, images, video } = post
  const mediaItems = images.map(i => ({ uploadId: i.uploadId, ...(i.altText && { altText: i.altText }) }))
  const aiVideo = Boolean(video && video.aiGenerated !== false)
  switch (platform) {
    case 'linkedin':
      return video
        ? { text, uploadIds: [video.uploadId], ...(video.title && { mediaTitle: video.title.slice(0, 200) }) }
        : { text, ...(mediaItems.length > 0 && { mediaItems }) }
    case 'x':
      return video
        ? { text, uploadIds: [video.uploadId], ...(aiVideo && { isAiGenerated: true }) }
        : { text, ...(mediaItems.length > 0 && { mediaItems }) }
    case 'threads':
      return video
        ? { text, uploadIds: [video.uploadId] }
        : { text, ...(mediaItems.length > 0 && { mediaItems }) }
    case 'facebook':
      // The app's Facebook videos are Reels.
      return video
        ? { type: 'REEL', text, uploadIds: [video.uploadId], ...(aiVideo && { isAiGenerated: true }) }
        : { type: 'POST', text, ...(mediaItems.length > 0 && { mediaItems }) }
    case 'instagram':
      if (video) {
        return {
          type: 'REEL',
          text,
          uploadIds: [video.uploadId],
          shareToFeed: true,
          ...(aiVideo && { isAiGenerated: true })
        }
      }
      if (images.length > 1) {
        return {
          type: 'POST',
          text,
          uploadIds: images.map(i => i.uploadId),
          carouselItems: mediaItems
        }
      }
      return {
        type: 'POST',
        text,
        uploadIds: images.map(i => i.uploadId),
        ...(images[0]?.altText && { altText: images[0].altText })
      }
    case 'youtube':
      // A Short: Bundle's `text` is the video's title, `description` its text.
      return {
        type: 'SHORT',
        text: (video?.title || text.split('\n')[0] || 'Short').slice(0, 100),
        description: text,
        uploadIds: video ? [video.uploadId] : [],
        privacy: 'PUBLIC',
        madeForKids: false,
        ...(aiVideo && { containsSyntheticMedia: true })
      }
  }
}

function bundleProvider(network: BundleNetwork): PublishingProvider<BundleConfig> {
  const name = network.platform.name
  const platform = network.platform.id as PublishingPlatformId
  const type = BUNDLE_TYPE_OF[platform]
  const api = (ctx: ProviderContext<BundleConfig>): BundleContext => ({
    baseUrl: ctx.config.baseUrl,
    apiKey: ctx.config.apiKey,
    fetchFn: ctx.fetchFn,
    platformName: name
  })
  /** The identity's team: what usableAccessToken returned for a Bundle connection. */
  const teamOf = (ctx: ProviderContext<BundleConfig>) => ctx.accessToken

  const uploadImage = async (
    ctx: ProviderContext<BundleConfig>,
    image: { bytes: Buffer; mediaType: string },
    label: string
  ) => {
    let ready = image
    if (network.imageVariant) {
      const { imageForVariant } = await import('../buffer/image-variant')
      ready = await imageForVariant(network.imageVariant, image)
    }
    if (!/^image\/(jpeg|png|gif)$/.test(ready.mediaType)) {
      const { imageForVariant } = await import('../buffer/image-variant')
      ready = await imageForVariant('facebook', ready)
    }
    if (ready.bytes.length > network.maxImageBytes) {
      throw new PostImageError(
        `${label} is larger than the ${network.maxImageBytes / MB} MB ${name} allows. Replace it with a smaller one.`
      )
    }
    const ext = ready.mediaType === 'image/png' ? 'png' : ready.mediaType === 'image/gif' ? 'gif' : 'jpg'
    const uploaded = await uploadFile(api(ctx), teamOf(ctx), { ...ready, name: `post.${ext}` })
    return encodeUpload(uploaded.id)
  }

  /** Uploading publishes nothing, so this comes before the post and is safe to retry. */
  const uploadVideo = async (ctx: ProviderContext<BundleConfig>, video: PostVideo) => {
    const max = network.video?.maxBytes
    if (!max) throw new PostImageError(`${name} video posts cannot be published from here.`)
    if (video.byteSize !== null && video.byteSize > max) {
      throw new PostImageError(`The video is larger than the ${max / MB} MB ${name} allows.`)
    }
    if (!/^video\/(mp4|quicktime)$/.test(video.mediaType)) {
      throw new PostImageError(`${name} takes MP4 or MOV videos; this one is ${video.mediaType}.`)
    }
    const link = videoMediaUrl(
      ctx.config.appUrl,
      createMediaToken(ctx.config.encryptionKey, videoSubject(video.id))
    )
    // Publicly reachable: Bundle imports it, nothing passes through here.
    if (!isPrivateOrigin(ctx.config.appUrl)) {
      return (await uploadFromUrl(api(ctx), teamOf(ctx), link)).id
    }
    // Local development: read the file from this app and send the bytes.
    const res = await (ctx.fetchFn ?? fetch)(link, { signal: AbortSignal.timeout(120_000) }).catch(() => null)
    if (!res?.ok) throw new PostImageError("The post's video could not be read. Try again.")
    const bytes = Buffer.from(await res.arrayBuffer())
    if (bytes.length > max) throw new PostImageError(`The video is larger than the ${max / MB} MB ${name} allows.`)
    const file = { bytes, mediaType: video.mediaType, name: video.mediaType === 'video/quicktime' ? 'video.mov' : 'video.mp4' }
    const uploaded =
      bytes.length > SIMPLE_UPLOAD_MAX_BYTES
        ? await uploadLarge(api(ctx), teamOf(ctx), file)
        : await uploadFile(api(ctx), teamOf(ctx), file)
    return uploaded.id
  }

  return {
    platform: network.platform,
    // Shown only in internal messages; customers see the network's name.
    via: 'Direct connect',
    publishScope: null,
    formats: network.formats,
    commentInPost: network.commentInPost,
    requiresImage: network.requiresImage,
    video: network.video,
    maxPostLength: network.maxPostLength,
    measure: network.measure,
    // Plain text: Bundle sends each network the text as given.
    toApiText: text => text,
    authorIdOf: socialAccountId => socialAccountId,

    prepareImage: async (ctx, { image }) => uploadImage(ctx, image, "The post's image"),

    ...(network.maxCarouselImages
      ? {
          carousel: { delivery: 'images' as const, maxSlides: network.maxCarouselImages },
          prepareCarousel: async (ctx, { slides }) => {
            const refs: string[] = []
            for (const [i, slide] of slides.entries()) {
              refs.push(await uploadImage(ctx, slide, `Slide ${i + 1}`))
            }
            return refs
          }
        } satisfies Partial<PublishingProvider<BundleConfig>>
      : {}),

    createPost: async (ctx, post): Promise<CreatedPost> => {
      if (!post.referenceKey) {
        // Without it a retry could post twice: never send.
        throw new PlatformApiError('Publishing could not start. Try again.', 'internal')
      }
      const images = post.carousel
        ? post.carousel.refs.map((ref, i) => ({
            uploadId: decodeUpload(ref),
            altText: post.carousel!.altTexts[i] ?? null
          }))
        : post.image
          ? [{ uploadId: decodeUpload(post.image.ref), altText: post.image.altText }]
          : []
      const video = post.video
        ? { uploadId: await uploadVideo(ctx, post.video), title: post.video.title, aiGenerated: post.video.aiGenerated }
        : null
      const created = await createPost(api(ctx), {
        teamId: teamOf(ctx),
        title: post.text.split('\n')[0]!.slice(0, 120) || name,
        referenceKey: referenceKeyOf(post.referenceKey),
        // Now: the app's own scheduler decided when (docs/BUNDLE_SOCIAL.md).
        postDate: new Date().toISOString(),
        socialAccountTypes: [type],
        data: { [type]: bundlePostData(platform, { text: post.text, images, video }) },
        ...(post.comment && { firstComment: { [type]: post.comment } })
      })
      if (created.teamId && created.teamId !== teamOf(ctx)) {
        // Cannot happen with our own key and team; never trust it if it did.
        throw new PlatformApiError(
          `${name} could not confirm the post. Check your ${name} profile before trying again.`,
          'unknown_outcome'
        )
      }
      let check = toPostCheck(created, type, name, teamOf(ctx))
      const checks = Math.floor((ctx.config.inlineWaitMs ?? INLINE_WAIT_MS) / INLINE_CHECK_DELAY_MS)
      for (let i = 0; i < checks && check.state === 'pending'; i++) {
        await sleep(INLINE_CHECK_DELAY_MS)
        check = await getPost(api(ctx), created.id)
          .then(state => (state ? toPostCheck(state, type, name, teamOf(ctx)) : check))
          .catch(() => check)
      }
      if (check.state === 'failed' && check.errorCode !== 'unknown_outcome') {
        // A final refusal before the network had it: nothing is out.
        throw new PlatformApiError(check.error ?? `${name} did not take the post.`, 'rejected_by_platform')
      }
      if (check.state === 'failed') {
        throw new PlatformApiError(check.error!, 'unknown_outcome')
      }
      return {
        postId: created.id,
        url: check.url,
        pending: check.state === 'pending',
        publishedAt: check.publishedAt
      }
    },

    checkPost: async (ctx, postId) =>
      toPostCheck(await getPost(api(ctx), postId), type, name, teamOf(ctx)),

    // The link comes with the confirmation; the id alone is not one.
    postUrl: () => null
  }
}

export const BUNDLE_PROVIDERS: Record<PublishingPlatformId, PublishingProvider<BundleConfig>> = {
  linkedin: bundleProvider(NETWORKS.linkedin),
  x: bundleProvider(NETWORKS.x),
  threads: bundleProvider(NETWORKS.threads),
  facebook: bundleProvider(NETWORKS.facebook),
  instagram: bundleProvider(NETWORKS.instagram),
  youtube: bundleProvider(NETWORKS.youtube)
}
