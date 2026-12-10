import crypto from 'crypto'
import sharp from 'sharp'
import { env } from '~/env'
import { reviewImage } from '~/lib/ai/skills/image-review'
import {
  letteringIssues,
  lookIssues,
  pictureIssues,
  pictureRetryInstructions
} from '~/lib/ai/skills/image-review/guard'
import {
  deriveMediaBrief,
  refineBlueprint,
  type MediaBrief,
  type PriorVisual,
  type VisualType
} from '~/lib/ai/skills/media-brief'
import { addUsage, type CallUsage } from '~/lib/ai/usage'
import { imagePromptSuffix } from '~/lib/brand/prompt'
import {
  cornerWords,
  DEFAULT_STYLE_CHOICE,
  imageStyleLabel,
  isPictureStyle,
  LIKE_MY_POSTS,
  LOGO_PLACEMENT,
  logoBox,
  logoClearSpaceInstruction,
  renderingStyleOf,
  type ImageStyle,
  type ImageStyleChoice,
  type LogoPlacement,
  type PictureStyle
} from '~/lib/brand/theme'
import type { PlatformId } from '~/lib/platforms'
import type { RecentLook } from '~/lib/visual-examples/recent'
import type { BrandRendering } from './brand-assets'
import {
  compositeLogo,
  coverToSize,
  decodeImageDataUrl,
  downscaleForReview,
  imageSize,
  isLightLogo,
  prepareReferenceImage,
  toDataUrl,
  type ImageBytes
} from './brand-logo'
import type { MediaBriefContext } from './brief-context'
import {
  BLUEPRINT_SIZES,
  canvasSizeFor,
  placeBlueprint
} from './canvas/blueprint'
import { loadCanvasFonts } from './canvas/fonts'
import { prepareIllustration } from './canvas/illustration'
import { canvasPalette } from './canvas/palette'
import { renderCanvas } from './canvas/render'
import type { ImageShape } from '@/lib/formats'
import {
  CANVAS_SIZE,
  PICTURE_LAYOUTS,
  SHAPE_SIZES,
  fitDiagram,
  pictureGenerationSize,
  picturePanel,
  type CanvasCopy,
  type CanvasLayout,
  type CanvasLogo,
  type CanvasSpec,
  type CanvasVisual
} from './canvas/spec'
import { describeImageFailure } from './image-errors'
import {
  createLookImage,
  type LookExample,
  type LookPlan
} from './learned-look'
import {
  buildProductPrompt,
  buildReferencePrompt,
  DEFAULT_ENHANCE_INSTRUCTION,
  shapeWords,
  type ProductFacts
} from './reference-prompt'
import {
  ImageGenerationAbortedError,
  randomSeed,
  renderImage,
  type RenderedImage
} from './render-image'
import {
  buildPicturePrompt,
  customStyleSuffix,
  PICTURE_DISPLAY
} from './style-prompt'

export { describeImageFailure }

export interface MediaPlanRequest {
  mode: 'ai_generated' | 'stock' | 'none'
  postText: string
  /** Goal, idea, knowledge, offerings, audience and brand, from buildMediaBriefContext. */
  context: MediaBriefContext
  /** The brand colours, and the logo file when one was uploaded. */
  brand: BrandRendering
  aspectRatio?: '1:1' | '16:9' | '4:5'
  /**
   * The post's image shape (its format's imageShape): the canvas is drawn at
   * SHAPE_SIZES[shape]. 1.91:1 when unset. A reference image keeps its own.
   */
  shape?: ImageShape
  /** Visual direction: the reviewer's words, or the approved idea's. */
  direction?: string
  /**
   * How the image is made: the reviewer's choice for this image, else the
   * brand theme's. Like my posts follows `examples`; without any, it is
   * drawn in the default style.
   */
  style?: ImageStyleChoice
  /** The post's platform, for Like my posts. */
  platform?: PlatformId
  /**
   * The identity's example posts for that platform (loadLookExamples), for
   * Like my posts; loaded only when that is the style.
   */
  examples?: LookExample[]
  /** For minimal graphic design: the diagram form the reviewer chose; the art director picks when unset. */
  allowedTypes?: readonly VisualType[]
  /** Earlier images for this post, newest first. */
  previousVersions?: PriorVisual[]
  /**
   * For Like my posts: the looks of the account's latest images and
   * carousels on this platform (loadRecentLooks), so this one differs.
   */
  recentLooks?: RecentLook[]
  rejectionReason?: string
  /** Stock only: images already used, so a search returns something new. */
  excludeUrls?: string[]
  attempt?: number
  seed?: number
  /**
   * An image the reviewer attached: the new image takes its composition and
   * style, the post's subject and the brand's colours. AI images only.
   */
  referenceImage?: Buffer
  /** Stops the model calls; the caller checks it before saving anything. */
  abortSignal?: AbortSignal
}

export interface MediaLogoInfo {
  placement: LogoPlacement
  plate: 'none' | 'light' | 'dark'
}

export interface MediaReviewInfo {
  /** False when the vision check could not run; the image is then unchecked. */
  checked: boolean
  passed: boolean
  summary?: string
  /** Images generated to get here: 2 when the first one failed the check. */
  images: number
}

export interface MediaPlanResult {
  mode: 'ai_generated' | 'stock' | 'none'
  /** A stock photo's link. A generated image comes as `image` instead. */
  imageUrl?: string
  /** A generated image's bytes, kept as they are until they are stored. */
  image?: ImageBytes
  /** The generated image before the logo or wordmark went on; only when one did. */
  baseImage?: ImageBytes
  altText?: string
  promptOrQuery?: string
  sourcePageUrl?: string
  /** Always false now: an AI request no longer falls back to stock. Kept for old rows. */
  fallbackApplied?: boolean
  layout?: CanvasLayout
  mediaBrief?: MediaBrief
  visualType?: VisualType
  relevanceScore?: number
  relevanceExplanation?: string
  alignedConcepts?: string[]
  textOverlay?: MediaBrief['textOverlay']
  /** Problems found with the brief or the image, surfaced in the review UI. */
  issues?: string[]
  /** Set when no image could be produced, so the reviewer and the run step can say why. */
  error?: string
  /** Model calls behind this plan: the brief, its retry, every image and review. */
  usage?: CallUsage
  /** Image attempts made, including ones discarded for the wrong shape. */
  imageAttempts?: number
  modelId?: string
  width?: number
  height?: number
  seed?: number
  logo?: MediaLogoInfo | null
  review?: MediaReviewInfo
  /** True when an attached reference image guided the composition and style. */
  usedReference?: boolean
  /** The image style it was made in; unset for stock. */
  imageStyle?: ImageStyleChoice
  /** The prompt the picture was generated from, style lines included. */
  generationPrompt?: string
  /** For an image made like the identity's posts: what the art director chose. */
  look?: {
    kind: 'photo' | 'graphic'
    styleNotes: string
    text: Array<{ part: string; text: string }>
    examplesFollowed: number
    /** The examples followed (visual_examples ids), so later images can differ. */
    exampleIds?: string[]
  }
}

/** True when the plan has an image: a stock link or generated bytes. */
export const planHasImage = (plan: MediaPlanResult) =>
  Boolean(plan.imageUrl || plan.image)

/**
 * Searches stock photography with the Serper Google Images API. Used only when
 * stock was asked for: an AI request that fails says so rather than quietly
 * attaching a photo nobody chose.
 */
export async function searchStockImage(
  query: string,
  options?: { excludeUrls?: string[]; attempt?: number }
): Promise<MediaPlanResult> {
  const cleanQuery = query.trim()
  if (!cleanQuery) {
    return { mode: 'none', error: 'Nothing to search stock images for.' }
  }
  const altText = `Stock image for: ${cleanQuery}`
  const attempt = options?.attempt || 0
  const excludeUrls = options?.excludeUrls || []

  if (!env.SERPER_API_KEY?.trim()) {
    return {
      mode: 'none',
      promptOrQuery: cleanQuery,
      error:
        'Stock image search is not configured. Add SERPER_API_KEY to enable it.'
    }
  }

  try {
    const res = await fetch('https://google.serper.dev/images', {
      method: 'POST',
      headers: {
        'X-API-KEY': env.SERPER_API_KEY,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        q: `${cleanQuery} minimal aesthetic high quality professional`,
        num: 10
      }),
      signal: AbortSignal.timeout(20_000)
    })

    if (!res.ok) {
      return {
        mode: 'none',
        promptOrQuery: cleanQuery,
        error: `Stock image search failed (HTTP ${res.status}).`
      }
    }
    const data = await res.json()
    const images = data.images as Array<{
      imageUrl?: string
      link?: string
      domain?: string
      title?: string
    }>

    if (Array.isArray(images) && images.length > 0) {
      const freshImages = images.filter(
        img =>
          img.imageUrl &&
          !excludeUrls.some(u =>
            img.imageUrl?.includes(u.split('?')[0] || '___')
          )
      )
      const pool = freshImages.length > 0 ? freshImages : images
      const selectedImage = pool[attempt % pool.length] || pool[0]
      if (selectedImage?.imageUrl) {
        // Stored exactly as the provider gave it: many image hosts 404 a URL
        // with query parameters they do not expect. The version and attempt
        // live in the media plan's own fields.
        return {
          mode: 'stock',
          imageUrl: selectedImage.imageUrl,
          sourcePageUrl: selectedImage.link || selectedImage.domain,
          altText: selectedImage.title || altText,
          promptOrQuery: cleanQuery
        }
      }
    }
  } catch (err) {
    console.warn('Serper images search error:', err)
    return {
      mode: 'none',
      promptOrQuery: cleanQuery,
      error: 'Stock image search could not be reached. Try again.'
    }
  }

  return {
    mode: 'none',
    promptOrQuery: cleanQuery,
    error: `No stock image was found for "${cleanQuery}".`
  }
}

/**
 * Every prompt-driven image is produced at one fixed size: the 1.91:1 feed
 * ratio (1200x627), at ~1.7x that resolution so it stays HD when the platform
 * recompresses it.
 *
 * Both dimensions are multiples of 16, so the size stays a clean target for
 * the image models to be trimmed to.
 */
export const FEED_IMAGE = { width: 2048, height: 1072 } as const

/**
 * Concrete pixel sizes per configured aspect ratio.
 *
 * The image models draw at their nearest shape and are trimmed to these.
 * Every dimension is a multiple of 16.
 */
const ASPECT_SIZES = {
  '16:9': { width: 2048, height: 1072 },
  '1:1': { width: 1440, height: 1440 },
  '4:5': { width: 1152, height: 1440 }
} as const

export function sizeForAspectRatio(aspectRatio?: '1:1' | '16:9' | '4:5'): {
  width: number
  height: number
} {
  return ASPECT_SIZES[aspectRatio || '16:9']
}

export function isFeedImageSize(dimensions: {
  width: number
  height: number
}): boolean {
  return (
    dimensions.width === FEED_IMAGE.width &&
    dimensions.height === FEED_IMAGE.height
  )
}

/**
 * Reads pixel dimensions straight from encoded image bytes.
 *
 * Returns null when the format is not recognised, which callers treat as
 * "unverifiable" rather than "too small" — refusing an image we simply cannot
 * measure would be worse than trusting the size we asked for.
 */
export function readImageDimensions(
  buffer: Buffer
): { width: number; height: number } | null {
  // PNG: IHDR width/height are the two big-endian uint32s after the chunk header.
  if (buffer.length > 24 && buffer[0] === 0x89 && buffer[1] === 0x50) {
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
  }

  // JPEG: walk the marker segments to the start-of-frame, which carries the size.
  if (buffer.length > 4 && buffer[0] === 0xff && buffer[1] === 0xd8) {
    let offset = 2
    while (offset + 9 < buffer.length) {
      if (buffer[offset] !== 0xff) {
        offset++
        continue
      }
      const marker = buffer[offset + 1]!
      const isStartOfFrame =
        marker >= 0xc0 &&
        marker <= 0xcf &&
        marker !== 0xc4 &&
        marker !== 0xc8 &&
        marker !== 0xcc
      if (isStartOfFrame) {
        return {
          height: buffer.readUInt16BE(offset + 5),
          width: buffer.readUInt16BE(offset + 7)
        }
      }
      offset += 2 + buffer.readUInt16BE(offset + 2)
    }
  }

  // WebP (VP8X / VP8L / lossy VP8) — 14-bit or 24-bit packed dimensions.
  if (
    buffer.length > 30 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  ) {
    const chunk = buffer.toString('ascii', 12, 16)
    if (chunk === 'VP8X') {
      return {
        width: buffer.readUIntLE(24, 3) + 1,
        height: buffer.readUIntLE(27, 3) + 1
      }
    }
    if (chunk === 'VP8 ') {
      return {
        width: buffer.readUInt16LE(26) & 0x3fff,
        height: buffer.readUInt16LE(28) & 0x3fff
      }
    }
    if (chunk === 'VP8L') {
      const bits = buffer.readUInt32LE(21)
      return {
        width: (bits & 0x3fff) + 1,
        height: ((bits >> 14) & 0x3fff) + 1
      }
    }
  }

  return null
}

export {
  ImageGenerationAbortedError,
  ImageGenerationError,
  randomSeed,
  type RenderedImage
} from './render-image'

interface LogoPlan {
  cornerWords: string
  clearSpace: string
}

/** Where the logo will sit, worked out before the image so its corner stays clear. */
async function planLogo(
  brand: BrandRendering,
  target: { width: number; height: number }
): Promise<LogoPlan | null> {
  if (!brand.logo) return null
  const dimensions = await imageSize(brand.logo)
  if (!dimensions) return null
  const box = logoBox(target, dimensions, LOGO_PLACEMENT)
  return {
    cornerWords: cornerWords(LOGO_PLACEMENT).replace('-', ' '),
    clearSpace: logoClearSpaceInstruction(target, box, LOGO_PLACEMENT)
  }
}

/** Lays the logo over a finished image; the image is kept as-is if that fails. */
async function applyLogo(
  rendered: { buffer: Buffer; mediaType: string },
  brand: BrandRendering
): Promise<
  ImageBytes & {
    logo: MediaLogoInfo | null
    /** The image before the logo went on; only when it did. */
    base?: ImageBytes
    error?: string
  }
> {
  if (!brand.logo) return { ...rendered, logo: null }
  try {
    const composed = await compositeLogo(rendered.buffer, {
      logo: brand.logo,
      placement: LOGO_PLACEMENT
    })
    return {
      buffer: composed.buffer,
      mediaType: composed.mediaType,
      logo: { placement: LOGO_PLACEMENT, plate: composed.plate },
      base: { buffer: rendered.buffer, mediaType: rendered.mediaType }
    }
  } catch (err) {
    console.warn('Could not add the brand logo:', err)
    return {
      ...rendered,
      logo: null,
      error: 'The brand logo could not be added to this image.'
    }
  }
}

export interface ProducedPicture {
  rendered: RenderedImage
  prompt: string
  /** What the vision check still found on the picture kept; empty when none. */
  issues: string[]
  /** False when the check could not run; the picture is then unchecked. */
  checked: boolean
  summary?: string
  /** Pictures generated to get here: 2 when the first one failed the check. */
  images: number
  /** Every model call, including ones that returned nothing usable. */
  attempts: number
}

/**
 * The picture for a designed image, in its style, checked by a vision model
 * before the layout goes around it: no lettering or drawn logo (the headline
 * and the real logo are set by code), none of the flaws that give a
 * generated image away, and the style it was asked for — a photograph that
 * came out looking drawn or rendered is the commonest way an image looks
 * fake. A picture that fails is generated once more with the problems
 * spelled out and a new seed; the better of the two is kept, and whatever is
 * still wrong is reported rather than hidden.
 */
export async function producePicture(opts: {
  prompt: string
  style: PictureStyle
  target: { width: number; height: number }
  seed: number
  postText: string
  /** What the picture was meant to show, for the check. */
  concept: string
  abortSignal?: AbortSignal
  onUsage: (usage: CallUsage) => void
}): Promise<ProducedPicture> {
  const tries: Array<{
    rendered: RenderedImage
    prompt: string
    issues: string[] | null
    summary?: string
  }> = []
  let attempts = 0
  let prompt = opts.prompt

  for (let pass = 0; pass < 2; pass++) {
    let rendered: RenderedImage
    try {
      rendered = await renderImage({
        prompt,
        target: opts.target,
        seed: pass === 0 ? opts.seed : randomSeed(),
        crop: true,
        abortSignal: opts.abortSignal,
        onUsage: opts.onUsage,
        ...(pass > 0 ? { recordAs: 'image_retry' } : {})
      })
    } catch (err) {
      // A retry that fails leaves the first picture standing; a stop does not.
      if (tries.length > 0 && !(err instanceof ImageGenerationAbortedError))
        break
      throw err
    }
    attempts += rendered.attempts

    const review = await reviewImage({
      image: await downscaleForReview(rendered.buffer),
      mediaType: 'image/jpeg',
      postText: opts.postText,
      concept: opts.concept,
      headline: '',
      style: opts.style,
      abortSignal: opts.abortSignal
    })
    opts.onUsage(review.usage)
    const issues = review.review ? pictureIssues(review.review, opts.style) : null
    tries.push({ rendered, prompt, issues, summary: review.review?.summary })
    if (!review.review || issues!.length === 0) break

    const fixes = pictureRetryInstructions(review.review, opts.style)
    prompt = fixes ? `${opts.prompt}\n\n${fixes}` : opts.prompt
  }

  // A clean picture beats one with problems; an unchecked one sits between.
  const rank = (t: (typeof tries)[number]) =>
    t.issues === null ? 50 : t.issues.length * 100
  const best = [...tries].sort((a, b) => rank(a) - rank(b))[0]!
  return {
    rendered: best.rendered,
    prompt: best.prompt,
    issues: best.issues ?? [],
    checked: best.issues !== null,
    summary: best.summary,
    images: tries.length,
    attempts
  }
}

/** An illustration is generated square and cut out onto the canvas (see prepareIllustration). */
const ILLUSTRATION_FRAME = { width: 1024, height: 1024 }

/**
 * Plans and makes the image for a post. The art director writes a brief from
 * the post, its goal and idea, the facts behind it, the audience, the brand
 * colours and the image style, fitting the style to the brand's industry and
 * audience. The canvas then sets the headline, logo and website in real type
 * around the visual: in the photorealistic, 3D and illustration styles a
 * picture from the image model (prompted with the style's own fixed lines,
 * the brand colours and the no-text rule, and checked by a vision model for
 * lettering, artefacts and the style), in minimal graphic design a diagram
 * drawn from the brief's nodes.
 *
 * With a reference image, the art director looks at it and copies its
 * structure into a blueprint (its blocks, where they sit, its arrows), which
 * the canvas draws with the post's words and the brand's colours; the image
 * model never sees its pixels. Given the pixels, the image model copied the reference's own objects and
 * kept its background tint whenever the new subject resembled the old one.
 * The review compares the result with the reference all the same.
 */
export async function createMediaPlan(
  req: MediaPlanRequest
): Promise<MediaPlanResult> {
  if (req.mode === 'none' || !req.mode) {
    return { mode: 'none' }
  }

  const postText = req.postText.trim()
  if (!postText) {
    return { mode: 'none', error: 'No post content to illustrate.' }
  }

  // The reviewer's choice for this image, else the brand's: one style for
  // the first image, every regeneration and the drafting run alike.
  const choice: ImageStyleChoice =
    req.style ?? req.brand.theme.visualStyle ?? DEFAULT_STYLE_CHOICE

  // Like my posts: made like the identity's own example posts, when it has
  // any. A reference image the reviewer attached brings its own look.
  if (
    choice === LIKE_MY_POSTS &&
    req.mode === 'ai_generated' &&
    !req.referenceImage &&
    req.platform &&
    req.examples?.length
  ) {
    const look = await createLookImage({
      postText,
      platform: req.platform,
      target: SHAPE_SIZES[req.shape ?? '1.91:1'],
      context: req.context,
      examples: req.examples,
      brand: req.brand,
      direction: req.direction,
      previousVersions: req.previousVersions,
      rejectionReason: req.rejectionReason,
      recentLooks: req.recentLooks,
      seed: req.seed,
      abortSignal: req.abortSignal
    })
    if ('plan' in look) return lookPlanResult(look.plan)
    // Without it, the post still gets an image: designed in the default style.
    const designed = await createDesignedPlan(
      req,
      postText,
      renderingStyleOf(choice)
    )
    return {
      ...designed,
      issues: [
        `It could not be made like your posts (${look.error.replace(/\.$/, '')}), so it was designed in the ${imageStyleLabel(renderingStyleOf(choice))} style instead.`,
        ...(designed.issues ?? [])
      ],
      usage: addUsage(look.usage, designed.usage)
    }
  }
  return createDesignedPlan(req, postText, renderingStyleOf(choice))
}

/** An image made like the identity's posts, as a media plan. */
function lookPlanResult(plan: LookPlan): MediaPlanResult {
  const { design } = plan
  return {
    mode: 'ai_generated',
    image: plan.image,
    ...(plan.baseImage ? { baseImage: plan.baseImage } : {}),
    altText: design.altText,
    promptOrQuery: design.concept,
    fallbackApplied: false,
    issues: plan.issues,
    usage: plan.usage,
    imageAttempts: plan.rendered.attempts,
    modelId: plan.rendered.modelId,
    width: plan.rendered.width,
    height: plan.rendered.height,
    seed: plan.rendered.seed,
    logo: plan.logo,
    review: plan.review,
    usedReference: false,
    imageStyle: LIKE_MY_POSTS,
    generationPrompt: plan.prompt,
    look: {
      kind: design.kind,
      styleNotes: design.styleNotes,
      text: design.text,
      examplesFollowed: plan.followed.length,
      exampleIds: plan.followedIds
    }
  }
}

/**
 * The designed image: a layout drawn by code (headline, logo, website) around
 * a picture or a diagram, in one of the drawn styles.
 */
async function createDesignedPlan(
  req: MediaPlanRequest,
  postText: string,
  style: ImageStyle
): Promise<MediaPlanResult> {
  let reference: Buffer | null = null
  if (req.mode === 'ai_generated' && req.referenceImage) {
    try {
      reference = await prepareReferenceImage(req.referenceImage)
    } catch (err) {
      return {
        mode: 'none',
        error:
          err instanceof Error
            ? err.message
            : 'The reference image could not be read.'
      }
    }
  }

  // The fonts and the logo do not depend on the brief, so they are prepared
  // while it is written. Awaited where they were read before: a failure is
  // handled there as it always was.
  const canvasAssets =
    req.mode === 'stock'
      ? null
      : (async () => {
          const theme = req.brand.theme
          const fontSet = await loadCanvasFonts(theme)
          let logoSpec: CanvasLogo | null = null
          if (theme.showLogo && req.brand.logo) {
            const dimensions = await imageSize(req.brand.logo)
            if (dimensions) {
              const plate = await isLightLogo(req.brand.logo)
              logoSpec = {
                dataUrl: toDataUrl(req.brand.logo, 'image/png'),
                width: dimensions.width,
                height: dimensions.height,
                plate
              }
            }
          }
          return { fontSet, logoSpec }
        })()
  canvasAssets?.catch(() => {})

  const derived = await deriveMediaBrief(
    {
      ...req.context,
      postText,
      direction: req.direction,
      imageStyle: style,
      allowedTypes: req.allowedTypes,
      previousVersions: req.previousVersions,
      rejectionReason: req.rejectionReason,
      referenceImage: reference
        ? { data: reference, mediaType: 'image/jpeg' }
        : undefined
    },
    { abortSignal: req.abortSignal }
  )

  if (!derived.derived || !derived.guard) {
    // Without a brief an image would be decoration at best; say so rather than
    // attaching something unrelated.
    return {
      mode: 'none',
      error:
        derived.error || 'Could not design a visual concept for this post.',
      usage: derived.usage
    }
  }

  const { brief, copy, visual, altText } = derived.derived
  const guard = derived.guard
  const described = {
    mediaBrief: brief,
    visualType: visual?.type || brief.visualType,
    textOverlay: brief.textOverlay,
    alignedConcepts: guard.alignedConcepts
  }

  if (req.mode === 'stock') {
    const stock = await searchStockImage(
      brief.primaryConcept || brief.postTopic,
      {
        excludeUrls: req.excludeUrls,
        attempt: req.attempt
      }
    )
    return {
      ...stock,
      ...described,
      // A stock image is whatever the search returned, so its own caption is
      // the honest description.
      altText: stock.altText || altText,
      relevanceScore: guard.relevanceScore,
      relevanceExplanation: guard.explanation,
      issues: guard.issues,
      usage: derived.usage
    }
  }

  const theme = req.brand.theme
  let usage = derived.usage
  const seed = req.seed ?? randomSeed()

  try {
    const { fontSet, logoSpec } = await canvasAssets!
    const palette = canvasPalette(theme)

    const copySpec: CanvasCopy = {
      tagline: copy?.tagline || '',
      headline: copy?.headline || brief.textOverlay?.headline || '',
      highlights: copy?.highlightWords || [],
      subheadline: copy?.subheadline || '',
      // Only a website the reviewer typed in: none is added on their behalf.
      footer: theme.footerText?.trim() || null
    }

    // With a reference image, its own structure, drawn block by block at
    // the feed shape nearest its own. Null when it gave nothing to build on;
    // the built-in layout is drawn then, at the post's own shape.
    const canvasSize = reference
      ? canvasSizeFor((await imageSize(reference)) ?? CANVAS_SIZE)
      : SHAPE_SIZES[req.shape ?? '1.91:1']
    const placeOptions = {
      logo: theme.showLogo,
      footer: Boolean(copySpec.footer),
      size: canvasSize
    }
    let blueprint =
      reference && derived.derived.blueprint
        ? placeBlueprint(derived.derived.blueprint, placeOptions)
        : null

    // The layout first: a photograph is generated at exactly the panel it
    // fills. A picture never goes in centered_hero, whose card would hide it.
    let layout: CanvasLayout =
      derived.derived.layout ||
      brief.layout ||
      (visual?.type === 'flow' ? 'top_bottom' : 'split_left')
    if (
      visual?.type === 'picture' &&
      !(PICTURE_LAYOUTS as readonly string[]).includes(layout)
    ) {
      layout = 'split_left'
    }
    const shapeSize = SHAPE_SIZES[req.shape ?? '1.91:1']

    // A blueprint needs a picture only for an image block of its own.
    const imageBlock = blueprint?.blocks.find(b => b.role === 'image')
    const wantsPicture = blueprint
      ? Boolean(imageBlock)
      : visual?.type === 'picture'
    // Minimal graphic design has no picture of its own; a reference's image
    // block gets a clean illustration then.
    const pictureStyle: PictureStyle = isPictureStyle(style)
      ? style
      : 'illustration'
    const display = PICTURE_DISPLAY[pictureStyle]
    // Where a photograph or 3D scene goes, to the pixel.
    const panel =
      display === 'bleed'
        ? imageBlock
          ? {
              width: Math.max(1, Math.round(imageBlock.width)),
              height: Math.max(1, Math.round(imageBlock.height))
            }
          : picturePanel(layout, shapeSize)
        : null

    let canvasVisual: CanvasVisual
    let picture: ProducedPicture | null = null
    let generationPrompt: string | undefined
    const pictureNotes: string[] = []

    if (wantsPicture) {
      const frame = panel ? pictureGenerationSize(panel) : ILLUSTRATION_FRAME
      generationPrompt = buildPicturePrompt({
        style: pictureStyle,
        scene:
          visual?.imagePrompt?.trim() ||
          brief.visualMetaphor ||
          brief.primaryConcept,
        styleDirection: visual?.styleDirection,
        theme,
        frame
      })
      try {
        picture = await producePicture({
          prompt: generationPrompt,
          style: pictureStyle,
          target: frame,
          seed,
          postText,
          concept: [brief.primaryConcept, visual?.imagePrompt]
            .filter(Boolean)
            .join(' — '),
          abortSignal: req.abortSignal,
          onUsage: u => {
            usage = addUsage(usage, u)
          }
        })
        generationPrompt = picture.prompt
        pictureNotes.push(...picture.issues)
      } catch (err) {
        if (err instanceof ImageGenerationAbortedError) throw err
        const reason =
          err instanceof Error ? err.message : 'the image model failed'
        console.warn(`The ${pictureStyle} picture could not be made:`, reason)
        pictureNotes.push(
          `The ${imageStyleLabel(pictureStyle)} picture could not be made (${reason.replace(/\.$/, '')}), so ${blueprint ? 'its image area shows an icon' : 'its key points are drawn as cards'} instead.`
        )
      }
    }

    if (picture && panel) {
      // Cropped to the panel exactly, so it meets the text at a clean edge.
      const fitted = await coverToSize(picture.rendered.buffer, panel)
      canvasVisual = {
        kind: 'picture',
        image: fitted?.buffer ?? picture.rendered.buffer,
        mediaType: fitted?.resized
          ? 'image/jpeg'
          : picture.rendered.mediaType === 'image/png'
            ? 'image/png'
            : 'image/jpeg',
        display: 'bleed',
        badges: []
      }
    } else if (picture) {
      const prepared = await prepareIllustration(picture.rendered.buffer)
      canvasVisual = {
        kind: 'picture',
        image: prepared.image,
        mediaType: 'image/png',
        display: prepared.framed ? 'card' : 'cutout',
        badges: (visual?.nodes || []).slice(0, 3)
      }
    } else {
      const diagramSpec = fitDiagram({
        // A picture brief lands here when its picture could not be made, or
        // when a blueprint has no image block.
        form:
          visual?.type && visual.type !== 'picture' ? visual.type : 'cards',
        hub: visual?.hub,
        nodes: visual?.nodes || [],
        badges: visual?.badges,
        groups:
          visual?.groups && visual.groups.length >= 2
            ? [visual.groups[0]!, visual.groups[1]!]
            : undefined
      }) || {
        form: 'cards',
        nodes: (visual?.nodes || []).slice(0, 4)
      }

      canvasVisual = {
        kind: 'diagram',
        diagram: diagramSpec
      }
    }

    const spec: CanvasSpec = {
      layout,
      blueprint,
      copy: copySpec,
      visual: canvasVisual,
      palette,
      fonts: {
        heading: fontSet.heading,
        body: fontSet.body,
        headingWeight: fontSet.headingWeight
      },
      // A reference image's own background, whatever the brand's setting; and
      // the art director's pick for a brand on Auto.
      pattern:
        reference || theme.backgroundPattern === 'auto'
          ? derived.derived.backgroundPattern
          : theme.backgroundPattern,
      logo: logoSpec,
      wordmark:
        !logoSpec && theme.showLogo
          ? req.context.accountName || null
          : null,
      // A reference's built-in fallback is drawn at the post's shape.
      size: blueprint ? canvasSize : shapeSize
    }

    // A photograph makes a PNG of several megabytes; as a JPEG kept at full
    // colour resolution its type stays as crisp. Drawings stay PNG.
    const photographic =
      canvasVisual.kind === 'picture' && canvasVisual.display === 'bleed'
    const draw = async (drawn: CanvasSpec): Promise<ImageBytes> => {
      const png = await renderCanvas(drawn, fontSet.fonts)
      return photographic
        ? {
            buffer: await sharp(png)
              .jpeg({ quality: 90, chromaSubsampling: '4:4:4', mozjpeg: true })
              .toBuffer(),
            mediaType: 'image/jpeg'
          }
        : { buffer: png, mediaType: 'image/png' }
    }

    let finalImage = await draw(spec)

    // A second look: the reference and the first render side by side, and
    // the blueprint's geometry and styling corrected where they differ.
    if (blueprint && reference && derived.derived.blueprint) {
      const refined = await refineBlueprint(
        {
          blueprint: derived.derived.blueprint,
          reference: { data: reference, mediaType: 'image/jpeg' },
          rendered: {
            data: await downscaleForReview(finalImage.buffer),
            mediaType: 'image/jpeg'
          }
        },
        { abortSignal: req.abortSignal }
      )
      usage = addUsage(usage, refined.usage)
      const placed =
        refined.blueprint && placeBlueprint(refined.blueprint, placeOptions)
      if (placed) {
        blueprint = placed
        spec.blueprint = placed
        brief.blueprint = refined.blueprint!
        finalImage = await draw(spec)
      }
    }

    // The image without the logo or wordmark, kept so an edit never redraws
    // them. With neither on the image it would be the same one, drawn twice.
    const baseImage =
      spec.logo || spec.wordmark
        ? await draw({ ...spec, logo: null, wordmark: null })
        : null

    return {
      mode: 'ai_generated',
      image: finalImage,
      ...(baseImage ? { baseImage } : {}),
      layout,
      altText,
      promptOrQuery: blueprint
        ? `reference layout: ${brief.primaryConcept}`
        : picture
          ? visual?.imagePrompt || brief.primaryConcept
          : `${visual?.type || 'diagram'}: ${brief.primaryConcept}`,
      fallbackApplied: false,
      ...described,
      relevanceScore: guard.relevanceScore,
      relevanceExplanation: guard.explanation,
      issues: [...guard.issues, ...pictureNotes, ...fontSet.issues],
      usage,
      imageAttempts: picture?.attempts ?? 0,
      modelId: picture?.rendered.modelId,
      width: (spec.size ?? CANVAS_SIZE).width,
      height: (spec.size ?? CANVAS_SIZE).height,
      seed,
      logo: logoSpec
        ? { placement: LOGO_PLACEMENT, plate: logoSpec.plate ? 'dark' : 'none' }
        : null,
      // Only a generated picture can carry stray lettering or artefacts; the
      // words and the diagram are drawn by code.
      review: picture
        ? {
            checked: picture.checked,
            passed: picture.checked && picture.issues.length === 0,
            summary: picture.summary,
            images: picture.images
          }
        : {
            checked: false,
            passed: true,
            summary:
              'Drawn by code: every word is set in real type, with no generated picture to check.',
            images: 0
          },
      usedReference: Boolean(reference),
      imageStyle: style,
      generationPrompt
    }
  } catch (err) {
    console.error('Canvas render error in createMediaPlan:', err)
    return {
      mode: 'none',
      ...described,
      promptOrQuery: brief.primaryConcept,
      error:
        err instanceof Error
          ? err.message
          : 'Could not render canvas image for this post.',
      imageAttempts: 1,
      usage
    }
  }
}

export interface RegenerateMediaPlanRequest extends Omit<
  MediaPlanRequest,
  'mode'
> {
  mode?: 'ai_generated' | 'stock'
  /** A stock query the reviewer typed; searched exactly as written. */
  searchQuery?: string
  previousMediaId?: string
  regenerationAttempt?: number
  version?: number
}

export interface RegenerateMediaPlanResult extends MediaPlanResult {
  version: number
  regenerationAttempt: number
  previousMediaId?: string
  rejectionReason?: string
  providerRequestId?: string
}

/**
 * Produces a genuinely different visual: the brief sees every earlier image
 * for the post, must pick a different visual form from the latest one, and
 * the image gets a fresh seed.
 */
export async function regenerateMediaPlan(
  req: RegenerateMediaPlanRequest
): Promise<RegenerateMediaPlanResult> {
  const attempt = (req.regenerationAttempt ?? 0) + 1
  const version = (req.version ?? 0) + 1
  const bookkeeping = {
    version,
    regenerationAttempt: attempt,
    previousMediaId: req.previousMediaId,
    rejectionReason: req.rejectionReason,
    providerRequestId: crypto.randomUUID()
  }

  // The reviewer said what to search for, so search exactly that. A brief the
  // model wrote would describe some other image than the one search returns.
  if (req.mode === 'stock' && req.searchQuery?.trim()) {
    const stock = await searchStockImage(req.searchQuery, {
      excludeUrls: req.excludeUrls,
      attempt
    })
    return { ...stock, ...bookkeeping }
  }

  const plan = await createMediaPlan({
    ...req,
    mode: req.mode || 'ai_generated',
    attempt,
    seed: randomSeed()
  })
  return { ...plan, ...bookkeeping }
}

export interface CustomImageRequest {
  /**
   * Exactly what the user asked for, used verbatim as the generation prompt.
   * An edit with none is a general enhancement (DEFAULT_ENHANCE_INSTRUCTION).
   */
  prompt: string
  /**
   * "Use current image": one of the post's own images, as a data URL, before
   * its logo went on. Its presence switches to edit mode.
   */
  editImage?: string
  /**
   * Whether the brand logo is laid over the result (true when unset). An
   * edit of an image that never had one, such as the reviewer's own photo,
   * leaves it off: the edit changes only what was asked.
   */
  addLogo?: boolean
  /**
   * A new image of a product, from what its page says and up to two photos
   * of it (attached first, so the product looks as it really does), with the
   * prompt as direction. Ignored with editImage or referenceImage.
   */
  product?: { facts: ProductFacts; photos: Buffer[] }
  /**
   * An image the reviewer uploaded, as a data URL: a new image is made from
   * it alone (its layout, composition and style), with the prompt as
   * direction when there is one; the post plays no part. Ignored with
   * editImage.
   */
  referenceImage?: string
  /** The brand colours as a default, and the logo laid over the result. */
  brand?: BrandRendering
  /**
   * The image style, as the default look of an image made from a prompt
   * alone; a prompt that names its own look wins. An edit or an uploaded
   * reference keeps its own look. Unset: the brand theme's style. Like my
   * posts attaches a few of `examples` as the look to follow.
   */
  style?: ImageStyleChoice
  /** The identity's example posts, for Like my posts (loadLookExamples). */
  examples?: LookExample[]
  /** What the lettering check reads the image against; the prompt when unset. */
  postText?: string
  /**
   * The post's platform shape (LinkedIn 1.91:1, X 16:9, Instagram and
   * Facebook 4:5): every image, an edit included, is made at
   * SHAPE_SIZES[shape], so it fits where it is posted.
   */
  shape?: ImageShape
  /**
   * The only words the image should carry: what the reviewer put in quotes,
   * or the headline an edited image already had. Anything else is flagged.
   */
  allowedText?: string
  seed?: number
  /** Cancels the in-flight provider call; no further models are tried once it fires. */
  abortSignal?: AbortSignal
  /**
   * Called with the cost of each image the provider billed, as soon as it is
   * known. An attempt that is discarded, fails the size check or is cancelled
   * afterwards is still billed, so the caller records spend from here rather
   * than from a result that may never come.
   */
  onUsage?: (usage: CallUsage) => void
}

export interface CustomImageResult {
  image: ImageBytes
  /** The image before the logo went on; only when a logo did. */
  baseImage?: ImageBytes
  altText: string
  promptOrQuery: string
  /** 'generate' from a prompt alone, 'edit' when an image to edit was supplied. */
  workflow: 'generate' | 'edit'
  modelId: string
  /** Measured from the returned bytes, not the size that was requested. */
  width: number | null
  height: number | null
  mediaType: string
  bytes: number
  referenceImageCount: number
  seed: number
  logo: MediaLogoInfo | null
  /** Lettering and logo problems the vision check found; empty when none. */
  issues: string[]
  /** False when the check could not run. */
  reviewChecked: boolean
  /** The style the prompt asked for; unset for an edit or a reference image. */
  imageStyle?: ImageStyleChoice
}

/**
 * Wraps an edit instruction so the model changes only what was asked and leaves
 * the rest of the reference untouched.
 *
 * The instruction is quoted rather than merged so a style request ("make it
 * watercolour") still wins — only elements the instruction does not mention are
 * pinned. Without this, edit models tend to redraw the whole scene. They also
 * took a quoted instruction for text to render: "create the image based on the
 * post" became the image's headline, misspelt.
 */
function buildEditPrompt(
  instruction: string,
  target: { width: number; height: number }
): string {
  return [
    `Edit the provided reference image. Apply only this change: "${instruction}".`,
    'That quoted instruction describes the change; it is not text to place in the image.',
    'Add or change lettering only where the instruction gives the exact words in quotation marks.',
    'Keep every element the instruction does not mention exactly as it appears in the reference:',
    'composition, layout, proportions, colours, typography, lighting and background.',
    'Do not redraw, restyle or reinterpret unchanged areas, and reproduce any text you were',
    'not asked to change with its original wording and spelling.',
    // A reference of another shape than the output has to be reframed. Without
    // this the model invents a new background to fill it.
    `The output is ${shapeWords(target)} image. If the reference has a different shape,`,
    'keep the main subject whole and undistorted, and extend the existing background in the',
    'same colour, texture and style to fill the frame rather than stretching or cropping it.'
  ].join(' ')
}

/**
 * Three workflows over one entry point:
 *
 * - generate: a prompt alone produces a new HD image, with the image style
 *   (photorealistic unless chosen otherwise) as its default look and the
 *   brand colours as its default palette.
 * - generate from a reference: an uploaded image, and the prompt if any, make
 *   a new image in its layout and style (see buildReferencePrompt).
 * - edit: a prompt plus the post's own image modifies that image in place,
 *   preserving the original design (see buildEditPrompt).
 *
 * Each is made at the post's platform shape. None of them uses the post.
 *
 * Unlike createMediaPlan this skips the brief and the review — the user stated
 * what they want, so the prompt is honoured as written. It never falls back to
 * stock imagery: an unrelated stock photo is not a useful answer to an explicit
 * prompt, so failures surface as errors. The logo is laid over either.
 */
export async function generateCustomImage(
  req: CustomImageRequest
): Promise<CustomImageResult> {
  const typed = (req.prompt || '').trim()
  const edit = req.editImage?.trim() || ''
  // An uploaded image to build a new one on; an edit takes precedence.
  const guide = edit ? '' : req.referenceImage?.trim() || ''
  // A product to show; an edit or an uploaded reference takes precedence.
  const product = edit || guide ? undefined : req.product
  // An edit with nothing typed enhances the image as it is.
  const prompt = edit && !typed ? DEFAULT_ENHANCE_INSTRUCTION : typed
  if (!prompt && !guide && !product) {
    throw new Error('Describe the image you want before generating.')
  }
  const productName = product
    ? [product.facts.name, product.facts.brand && `by ${product.facts.brand}`]
        .filter(Boolean)
        .join(' ')
    : ''
  // What the image is of, for its alt text and the lettering check.
  const description =
    typed ||
    (edit
      ? 'The current image, enhanced: better light, colour and detail, its content unchanged.'
      : product
        ? `${productName || 'The product'}, shown as the hero of the image.`
        : prompt || 'A new image based on the reviewer’s reference image.')

  const workflow: 'generate' | 'edit' = edit ? 'edit' : 'generate'
  // A prompt alone gets the style as its default look. An edit keeps the
  // image's look and a reference brings its own, so neither is restyled.
  const choice: ImageStyleChoice | undefined =
    workflow === 'generate' && !guide
      ? (req.style ?? req.brand?.theme.visualStyle ?? DEFAULT_STYLE_CHOICE)
      : undefined
  const photos = product?.photos ?? []
  // Like my posts, with examples: a few of them go along as the look (fewer
  // after a product's photos, which come first).
  const followed =
    choice === LIKE_MY_POSTS
      ? (req.examples ?? []).slice(0, photos.length > 0 ? 2 : 3)
      : []
  const style = choice
    ? followed.length > 0
      ? undefined
      : renderingStyleOf(choice)
    : undefined
  const references: Array<string | Buffer> = edit
    ? [edit]
    : guide
      ? [guide]
      : [...photos, ...followed.map(e => e.data)]
  const seed = req.seed ?? randomSeed()
  // Every image takes its post's platform shape, an edit included (the edit
  // prompt reframes an image of another shape), so an Instagram post never
  // gets a LinkedIn-shaped image. Only without a shape does an edit keep its
  // image's own size, when it is one the models hold.
  const editImage =
    workflow === 'edit' && !req.shape ? decodeImageDataUrl(edit) : null
  const editSize = editImage ? readImageDimensions(editImage.buffer) : null
  const target =
    editSize &&
    [...BLUEPRINT_SIZES, ...Object.values(SHAPE_SIZES)].some(
      s => s.width === editSize.width && s.height === editSize.height
    )
      ? editSize
      : SHAPE_SIZES[req.shape ?? '1.91:1']

  let finalPrompt =
    workflow === 'edit'
      ? buildEditPrompt(prompt, target)
      : guide
        ? buildReferencePrompt(prompt, target)
        : product
          ? [
              buildProductPrompt({
                product: product.facts,
                direction: typed,
                photoCount: photos.length,
                lookCount: followed.length,
                target
              }),
              ...(style ? [customStyleSuffix(style)] : [])
            ].join('\n\n')
          : followed.length > 0
          ? `${prompt}\n\nUnless the description above asks for a different look, make it in the style of the attached ${followed.length === 1 ? 'image, a post' : 'images, posts'} from this account: the same kind of image, layout, colours, typography and finish. Do not copy their words, numbers, people, products or logos.`
          : `${prompt}\n\n${customStyleSuffix(style!)}`
  if (workflow === 'generate' && req.brand) {
    const logoPlan = await planLogo(req.brand, target)
    finalPrompt = `${finalPrompt}\n\n${imagePromptSuffix({
      theme: req.brand.theme,
      clearSpace: logoPlan?.clearSpace,
      userPrompt: true
    })}`
  }

  let rendered: RenderedImage
  try {
    rendered = await renderImage({
      prompt: finalPrompt,
      references: references.length > 0 ? references : undefined,
      target,
      seed,
      abortSignal: req.abortSignal,
      onUsage: usage => req.onUsage?.(usage)
    })
  } catch (err) {
    if (err instanceof ImageGenerationAbortedError) throw err
    const reason = err instanceof Error ? err.message : 'the request failed'
    throw new Error(
      workflow === 'edit'
        ? `Could not edit the reference image. ${reason}`
        : guide
          ? `Could not generate an image from your reference image. ${reason}`
          : product
            ? `Could not generate the product image. ${reason}`
            : `Could not generate an image from your prompt. ${reason}`
    )
  }

  const branded =
    req.brand && req.addLogo !== false
      ? await applyLogo(rendered, req.brand)
      : { buffer: rendered.buffer, mediaType: rendered.mediaType, logo: null }

  // What the image was made from and should keep, for the check to compare
  // with: the image it edits, or the product's first photo. Lettering and
  // marks already there are expected; new or garbled ones are not.
  const editBytes = edit ? decodeImageDataUrl(edit) : null
  const sourceBytes = editBytes?.buffer ?? photos[0]
  const source = sourceBytes
    ? await downscaleForReview(sourceBytes)
        .then(data => ({
          data,
          mediaType: 'image/jpeg',
          kind: (edit ? 'edit' : 'product') as 'edit' | 'product'
        }))
        .catch(() => undefined)
    : undefined

  // The reviewer chose the subject and the colours, so only the lettering and
  // the logos are checked: image models misspell and invent words either way.
  // There is no retry; what it finds is shown with the image.
  const allowedText = req.allowedText?.trim() || ''
  const review = await reviewImage({
    image: await downscaleForReview(branded.buffer),
    mediaType: 'image/jpeg',
    postText: req.postText || description,
    concept: description,
    headline: allowedText,
    logoCorner: branded.logo
      ? cornerWords(LOGO_PLACEMENT).replace('-', ' ')
      : undefined,
    style,
    source,
    abortSignal: req.abortSignal
  })
  req.onUsage?.(review.usage)
  const issues = [
    ...(review.review
      ? letteringIssues(review.review, { headline: allowedText })
      : []),
    ...(review.review && style ? lookIssues(review.review, style) : []),
    ...('error' in branded && branded.error ? [branded.error] : [])
  ]

  return {
    image: { buffer: branded.buffer, mediaType: branded.mediaType },
    baseImage: 'base' in branded ? branded.base : undefined,
    altText: description.slice(0, 300),
    promptOrQuery: description,
    workflow,
    modelId: rendered.modelId,
    width: rendered.width,
    height: rendered.height,
    mediaType: branded.mediaType,
    bytes: branded.buffer.length,
    referenceImageCount: references.length,
    seed,
    logo: branded.logo,
    issues,
    reviewChecked: review.review !== null,
    imageStyle: followed.length > 0 ? LIKE_MY_POSTS : style
  }
}
