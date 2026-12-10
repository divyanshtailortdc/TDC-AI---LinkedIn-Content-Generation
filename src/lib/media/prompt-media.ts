import 'server-only'

import { db } from '@/db'
import { postDraftsTable, postMediaTable } from '@/db/schema'
import { and, desc, eq } from 'drizzle-orm'
import { addUsage, EMPTY_USAGE, type CallUsage } from '~/lib/ai/usage'
import { loadBrandTheme } from '~/lib/ai/context'
import { recordReviewMediaSpend } from '~/lib/ai/run-accounting'
import { LIKE_MY_POSTS, type ImageStyleChoice } from '~/lib/brand/theme'
import { FORMATS, formatOf } from '@/lib/formats'
import { lockPost } from '@/lib/post-revisions'
import { assertPostChangeable, PostLockedError } from '@/lib/publishing/post-lock'
import { loadBrandRendering } from './brand-assets'
import {
  deleteStoredImages,
  loadImageDataUrl,
  storeMediaImages,
  viewableImageUrl
} from './image-store'
import { generateCustomImage } from './index'
import { loadProductSource, type ProductSource } from './product-source'
import { loadLookExamples } from '@/lib/visual-examples/store'

export type PromptMediaOutcome =
  | { status: 'created'; media: PromptMediaRecord }
  | { status: 'draft_not_found' }
  | { status: 'reference_not_found' }
  | { status: 'aborted' }

export interface PromptMediaRecord {
  id: string
  version: number
  status: string
  mode: 'ai_generated'
  imageUrl: string
  altText: string
  promptOrQuery: string
  source: 'user_prompt'
  workflow: 'generate' | 'edit'
  /** Made of a product, from its link and/or the reviewer's description. */
  fromProduct?: boolean
  width: number | null
  height: number | null
  fallbackApplied: false
  seed: number
  regenerationAttempt: number
  hasLogo: boolean
  /** Lettering and logo problems the vision check found. */
  issues: string[]
  reviewChecked: boolean
  /** The style a prompt alone was made in; unset for an edit or a reference. */
  imageStyle?: ImageStyleChoice
}

/**
 * Generates a visual from what the reviewer gave (a prompt, an uploaded
 * reference image, or both), or edits one of the post's own images with a
 * prompt, and makes the result the post's active media. The post's text plays
 * no part: only its platform, whose shape the image is made at. The brand
 * colours are the default palette and the logo is laid over it. (An image
 * designed from the post goes through createPostMedia.)
 *
 * The provider call runs before any database write, and the abort signal is
 * checked again right before saving, so a failed or stopped generation leaves the
 * currently attached media untouched. Generation failures are thrown.
 */
export async function createPromptMediaForDraft(input: {
  draftId: string
  /** The identity the request is made as; the post must belong to it. */
  accountId: string
  /**
   * Optional with a reference image or a product link, which are then
   * enough on their own, and with "Use current image", which then enhances it.
   */
  prompt: string
  /**
   * "Use current image": one of this post's own images, edited as it was
   * generated, before the logo went on, so the logo is never redrawn.
   */
  referenceMediaId?: string
  /**
   * An image the reviewer uploaded (a validated data URL): the new image is
   * made from it and the prompt alone. Ignored with referenceMediaId.
   */
  referenceImage?: string
  /**
   * A new image of a product: from its page when `link` is given (its name,
   * details and photos, so the real product is shown), with the prompt as
   * what the product is and the picture wanted. Ignored with either reference.
   * A link that gives nothing usable throws ProductLinkError.
   */
  product?: { link?: string }
  /**
   * The default look of an image made from a prompt alone (the brand
   * theme's when unset); an edit or a reference keeps its own.
   */
  style?: ImageStyleChoice
  abortSignal?: AbortSignal
}): Promise<PromptMediaOutcome> {
  // The same check every other post action makes: a post of someone else's
  // identity is reported as not found, so nothing is generated or billed for it.
  // Only its format (the image's shape) and whether it went out are read.
  const draft = await db.query.postDraftsTable.findFirst({
    where: and(
      eq(postDraftsTable.id, input.draftId),
      eq(postDraftsTable.accountId, input.accountId)
    ),
    columns: { id: true, formatId: true, postedAt: true }
  })
  if (!draft) return { status: 'draft_not_found' }
  // Before anything is generated (and paid for): a post that went out keeps
  // its image. Throws PostLockedError.
  await assertPostChangeable(draft)

  // Words in quotes are the lettering the reviewer asked for.
  const quoted = /["“]([^"”]{1,120})["”]/.exec(input.prompt)?.[1]?.trim()
  let allowedText = quoted
  let editImage: string | undefined
  // An edit keeps the logo only where the image had one, and its alt text.
  let addLogo = true
  let keptAltText: string | null = null
  if (input.referenceMediaId) {
    const reference = await db.query.postMediaTable.findFirst({
      where: and(
        eq(postMediaTable.id, input.referenceMediaId),
        eq(postMediaTable.draftId, input.draftId)
      ),
      columns: { imageUrl: true, baseImageUrl: true, altText: true, metadata: true }
    })
    const image = reference?.baseImageUrl || reference?.imageUrl
    if (!image) return { status: 'reference_not_found' }
    editImage = await loadImageDataUrl(image)
    const metadata = reference?.metadata as {
      textOverlay?: { headline?: string }
      logo?: unknown
    } | null
    // An edit keeps the image's own headline unless it says otherwise.
    allowedText ||= metadata?.textOverlay?.headline
    // The reviewer's own photo, a stock or a linked image never had the
    // logo: an edit of it changes only what was asked.
    addLogo = Boolean(reference?.baseImageUrl || metadata?.logo)
    // It still shows what it showed; the instruction is no description.
    keptAltText = reference?.altText?.trim() || null
  }

  const brand = await loadBrandRendering(
    input.accountId,
    await loadBrandTheme(input.accountId)
  )

  // Like my posts follows the identity's example posts for this platform.
  const choice = input.style ?? brand.theme.visualStyle
  const examples =
    choice === LIKE_MY_POSTS && !editImage && !input.referenceImage
      ? await loadLookExamples(
          input.accountId,
          FORMATS[formatOf(draft.formatId)].platform
        ).catch(err => {
          console.warn('The example posts could not be loaded:', err)
          return []
        })
      : []

  // An uploaded image guides a new one; with "Use current image" it is unused.
  const referenceImage = editImage ? undefined : input.referenceImage
  const wantsProduct = Boolean(input.product) && !editImage && !referenceImage
  const summary = referenceImage
    ? 'Image from reviewer reference image (post review)'
    : wantsProduct
      ? 'Product image from reviewer link or description (post review)'
      : editImage
        ? 'Image edit from reviewer instruction (post review)'
        : 'Image from reviewer prompt (post review)'

  // Read before anything is billed: a link that gives nothing stops here.
  const productLink = input.product?.link?.trim()
  let productSource: ProductSource | null = null
  if (wantsProduct && productLink) {
    productSource = await loadProductSource(productLink, input.abortSignal)
  }
  if (input.abortSignal?.aborted) return { status: 'aborted' }
  const product = wantsProduct
    ? {
        facts: {
          name: productSource?.name ?? '',
          brand: productSource?.brand ?? '',
          description: productSource?.description ?? ''
        },
        photos: productSource?.photos ?? []
      }
    : undefined

  // Every image the provider billed is charged to the post's run, including
  // ones that fail, are discarded, or finish after the reviewer cancelled.
  let spent: CallUsage = EMPTY_USAGE
  let generated: Awaited<ReturnType<typeof generateCustomImage>>
  try {
    generated = await generateCustomImage({
      prompt: input.prompt,
      editImage,
      addLogo,
      referenceImage,
      product,
      brand,
      style: input.style,
      examples,
      // No postText: the image is checked against what the reviewer asked
      // for, not the post.
      // The shape the post's platform shows (X 16:9, Instagram 4:5…).
      shape: FORMATS[formatOf(draft.formatId)].imageShape,
      allowedText,
      abortSignal: input.abortSignal,
      onUsage: usage => {
        spent = addUsage(spent, usage)
      }
    })
  } catch (err) {
    await recordReviewMediaSpend(input.draftId, spent, {
      summary,
      error: err instanceof Error ? err.message : 'Image generation failed'
    })
    throw err
  }
  await recordReviewMediaSpend(input.draftId, spent, { summary })

  if (input.abortSignal?.aborted) return { status: 'aborted' }

  const storedImages = await storeMediaImages(input.draftId, generated)

  // Superseding and inserting together: if the insert failed on its own, the post
  // would be left with no active image at all.
  const newMedia = await db.transaction(async (tx) => {
    // Again on the locked row: a post that went out while its image was being
    // made keeps the one it went out with.
    const current = await lockPost(tx, input.draftId)
    if (current) await assertPostChangeable(current, tx)
    // Only what the new version needs; the image columns are left unread.
    const columns = { id: true, version: true, regenerationAttempt: true } as const
    const existingMedia =
      (await tx.query.postMediaTable.findFirst({
        columns,
        where: and(
          eq(postMediaTable.draftId, input.draftId),
          eq(postMediaTable.status, 'active')
        ),
        orderBy: desc(postMediaTable.createdAt)
      })) ||
      (await tx.query.postMediaTable.findFirst({
        columns,
        where: eq(postMediaTable.draftId, input.draftId),
        orderBy: desc(postMediaTable.createdAt)
      }))

    if (existingMedia) {
      await tx
        .update(postMediaTable)
        .set({
          status: 'superseded',
          rejectionReason: 'Replaced by a user-prompted visual',
          updatedAt: new Date()
        })
        .where(eq(postMediaTable.id, existingMedia.id))
    }

    const [inserted] = await tx
      .insert(postMediaTable)
      .values({
        draftId: input.draftId,
        version: (existingMedia?.version || 0) + 1,
        status: 'active',
        previousMediaId: existingMedia?.id || null,
        regenerationAttempt: (existingMedia?.regenerationAttempt || 0) + 1,
        mode: 'ai_generated',
        imageUrl: storedImages.imageUrl,
        baseImageUrl: storedImages.baseImageUrl,
        altText: keptAltText || generated.altText,
        promptOrQuery: generated.promptOrQuery,
        metadata: {
          // The edited image is not copied here: it is the post's own earlier
          // version, which the history keeps.
          source: 'user_prompt',
          workflow: generated.workflow,
          modelId: generated.modelId,
          width: generated.width,
          height: generated.height,
          mediaType: generated.mediaType,
          bytes: generated.bytes,
          referenceImageCount: generated.referenceImageCount,
          ...(referenceImage ? { usedReference: true } : {}),
          // The page it was made from, and how many of its photos were used.
          ...(product
            ? {
                product: {
                  link: productSource?.url ?? null,
                  name: product.facts.name || null,
                  photos: product.photos.length
                }
              }
            : {}),
          ...(generated.imageStyle ? { imageStyle: generated.imageStyle } : {}),
          seed: generated.seed,
          logo: generated.logo,
          // Shown with the image; the subject is the reviewer's own choice.
          issues: generated.issues,
          review: { checked: generated.reviewChecked },
          ...(allowedText ? { textOverlay: { headline: allowedText } } : {}),
          fallbackApplied: false
        }
      })
      .returning()

    if (!inserted) throw new Error('Failed to save the generated image')
    return inserted
  }).catch((err: unknown) => {
    // Not saved: nothing points at the image just stored for it.
    if (err instanceof PostLockedError) {
      void deleteStoredImages([storedImages.imageUrl, storedImages.baseImageUrl])
    }
    throw err
  })

  // No revalidatePath: the Posts page shows the returned media itself.
  return {
    status: 'created',
    media: {
      id: newMedia.id,
      version: newMedia.version,
      status: newMedia.status,
      mode: 'ai_generated',
      // The saved image, by a signed link when it is in the bucket. Always
      // set: a generated image is stored in the bucket or inline.
      imageUrl: await viewableImageUrl(newMedia.imageUrl!),
      altText: keptAltText || generated.altText,
      promptOrQuery: generated.promptOrQuery,
      source: 'user_prompt',
      workflow: generated.workflow,
      ...(product ? { fromProduct: true } : {}),
      width: generated.width,
      height: generated.height,
      fallbackApplied: false,
      seed: generated.seed,
      regenerationAttempt: newMedia.regenerationAttempt,
      hasLogo: Boolean(generated.logo),
      issues: generated.issues,
      reviewChecked: generated.reviewChecked,
      imageStyle: generated.imageStyle
    }
  }
}
