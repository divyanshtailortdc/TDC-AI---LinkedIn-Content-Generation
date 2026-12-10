import { IMAGE_STYLE_CHOICES, type ImageStyleChoice } from '~/lib/brand/theme'
import { ImageGenerationAbortedError, readImageDimensions } from '~/lib/media'
import { DIAGRAM_FORMS } from '~/lib/media/canvas/spec'
import {
  MAX_REFERENCE_IMAGES,
  REFERENCE_IMAGE_MAX_BYTES,
  parseReferenceDataUrl,
  validateImagePrompt,
  validateProductLink,
  validateReferenceDimensions
} from '~/lib/media/image-input'
import { createPostMedia } from '~/lib/media/post-media'
import { createPromptMediaForDraft } from '~/lib/media/prompt-media'
import { ProductLinkError } from '~/lib/media/product-source'
import { withAiSpend } from '~/lib/ai/spend'
import { requireIdentityId } from '@/lib/identity'
import { PostLockedError } from '@/lib/publishing/post-lock'
import { getSessionUser } from '@/lib/session'
import { isUuid } from '~/lib/ids'
import { z } from 'zod'
import { publicErrorMessage } from '@/lib/public-error'
import { readTextCapped } from '@/lib/safe-url'

/**
 * Image generation for a post draft from the reviewer's own input:
 *
 * - fromPost (prompt optional, as direction): a new image designed from the
 *   post's own text, in the image style the reviewer picked (and, for minimal
 *   graphic design, the diagram form), else the brand theme's style. The page
 *   sends this when nothing is typed and no reference is attached;
 * - a reference image (prompt optional): a new image made from the reference
 *   and the prompt alone, in its layout and style and the brand's colours;
 * - referenceMediaId ("Use current image"), with a prompt: that image
 *   edited; without one, enhanced (light, colour, detail) as it is;
 * - product (a link to its page or photo, a description in the prompt, or
 *   both): a new image showing the product, its real photos attached;
 * - a prompt alone: an image of exactly that, in the brand's colours.
 *
 * Only fromPost uses the post's text. Every one is made at the post's
 * platform shape (LinkedIn 1.91:1, X 16:9, Instagram and Facebook 4:5) and
 * gets the brand logo. A route handler rather than a server action
 * because generation must be stoppable: when the browser aborts its fetch,
 * `request.signal` fires and the provider calls are cancelled before anything
 * is saved. Server actions expose no such signal.
 */

// One base64-encoded reference at the size cap, plus room for the prompt and JSON.
const MAX_BODY_BYTES = Math.ceil((REFERENCE_IMAGE_MAX_BYTES * 4) / 3) + 64 * 1024

const bodySchema = z.object(
  {
    prompt: z.string({ error: 'Describe the image you want.' }).default(''),
    referenceImages: z
      .array(z.string({ error: 'Reference images must be image data.' }), {
        error: 'Reference images must be a list.'
      })
      .max(MAX_REFERENCE_IMAGES, `Attach at most ${MAX_REFERENCE_IMAGES} reference image.`)
      .optional(),
    // "Use current image": the server loads it, before its logo went on.
    referenceMediaId: z
      .string()
      .refine(isUuid, 'Invalid image reference.')
      .optional(),
    // "Generate from post text": designed from the post, the prompt as direction.
    fromPost: z.boolean().optional(),
    // "From a product": its page or photo link, if any; the prompt describes it.
    product: z
      .object(
        { link: z.string({ error: 'The product link must be text.' }).optional() },
        { error: 'Product must be an object.' }
      )
      .optional(),
    // How the image is rendered, for a design from the post or a prompt
    // alone; the brand theme's style when absent.
    style: z
      .enum(
        IMAGE_STYLE_CHOICES.map(s => s.value) as [
          ImageStyleChoice,
          ...ImageStyleChoice[]
        ],
        { error: 'Unknown image style.' }
      )
      .optional(),
    // A diagram form, for minimal graphic design. "illustration" is what the
    // page sent before image styles; it asks for the illustration style.
    visualType: z
      .enum([...DIAGRAM_FORMS, 'illustration'], { error: 'Unknown image type.' })
      .optional()
  },
  { error: 'Request body must be a JSON object.' }
)

function fail(status: number, error: string) {
  return Response.json({ success: false, error }, { status })
}

/**
 * Decodes an uploaded reference image, or says what is wrong with it. Only
 * image data is accepted: this server reads the bytes, and fetching a URL the
 * browser sent would let anyone make it request any address.
 */
function decodeReference(reference: string): { bytes: Buffer } | { error: string } {
  const parsed = parseReferenceDataUrl(reference)
  if (!parsed) return { error: 'Reference image must be a PNG, JPEG or WebP.' }

  const bytes = Buffer.from(parsed.base64, 'base64')
  if (bytes.length === 0) return { error: 'Reference image is empty.' }
  if (bytes.length > REFERENCE_IMAGE_MAX_BYTES) {
    return { error: 'Reference image must be under 3 MB.' }
  }

  // The declared type proves nothing; the bytes must decode as a real image.
  const dimensions = readImageDimensions(bytes)
  if (!dimensions) {
    return { error: 'Reference image could not be read — the file may be corrupt.' }
  }
  const sizeError = validateReferenceDimensions(dimensions.width, dimensions.height)
  return sizeError ? { error: sizeError } : { bytes }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  // Checked here so a missing session is a 401, not a redirect to sign-in.
  if (!(await getSessionUser())) return fail(401, 'Please sign in again.')

  const { id } = await params
  if (!isUuid(id)) {
    return fail(400, 'Invalid post identifier.')
  }

  // The identity the request is made as, like every post action: the
  // signed-in user's identity. createPromptMediaForDraft only finds the
  // draft when it belongs to that identity, so no one can have images
  // generated, and billed, for another user's post.
  let accountId: string
  try {
    accountId = await requireIdentityId()
  } catch {
    return fail(403, 'Set up your identity first.')
  }

  const tooLarge = 'Request is too large. Use a reference image under 3 MB.'
  if (Number(request.headers.get('content-length')) > MAX_BODY_BYTES) {
    return fail(413, tooLarge)
  }

  // Content-Length can be missing (a chunked request): the read stops at the limit.
  let raw: string
  try {
    const read = await readTextCapped(request, MAX_BODY_BYTES)
    if (read.truncated) return fail(413, tooLarge)
    raw = read.text
  } catch {
    return fail(400, 'Could not read the request.')
  }

  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch {
    return fail(400, 'Request body must be valid JSON.')
  }

  const parsed = bodySchema.safeParse(json)
  if (!parsed.success) {
    return fail(400, parsed.error.issues[0]?.message || 'Invalid request.')
  }

  const prompt = parsed.data.prompt.trim()
  const { visualType } = parsed.data
  const style =
    parsed.data.style ?? (visualType === 'illustration' ? 'illustration' : undefined)
  const diagramType =
    visualType && visualType !== 'illustration' ? visualType : undefined
  const referenceMediaId = parsed.data.referenceMediaId
  const fromPost = Boolean(parsed.data.fromPost) && !referenceMediaId
  const product =
    parsed.data.product && !referenceMediaId && !fromPost
      ? { link: parsed.data.product.link?.trim() || undefined }
      : undefined
  const upload =
    !referenceMediaId && !fromPost && !product
      ? parsed.data.referenceImages?.[0]
      : undefined

  if (product) {
    const linkError = validateProductLink(product.link ?? '')
    if (linkError) return fail(400, linkError)
    if (!product.link && !prompt) {
      return fail(400, 'Paste the product’s link or describe the product.')
    }
  }

  // A design from the post, a reference, a product link and an enhancement
  // of the current image need no words; a plain prompt does.
  if (prompt || (!upload && !fromPost && !referenceMediaId && !product)) {
    const promptError = validateImagePrompt(prompt)
    if (promptError) return fail(400, promptError)
  }

  // A route handler rather than the server action it once was: an action
  // holds up every other action on the page for the minute this takes, and
  // cannot be stopped.
  if (fromPost) {
    try {
      const outcome = await withAiSpend({ source: 'posts', accountId, draftId: id }, () =>
        createPostMedia({
          draftId: id,
          accountId,
          mode: 'ai_generated',
          customPrompt: prompt || undefined,
          style,
          diagramType,
          abortSignal: request.signal
        })
      )
      if (outcome.status === 'draft_not_found') return fail(404, 'Post draft not found.')
      if (outcome.status === 'aborted') return fail(499, 'Image generation was stopped.')
      if (outcome.status === 'failed') return fail(502, outcome.error)
      return Response.json({ success: true, media: outcome.media })
    } catch (err: any) {
      // Published or marked posted: nothing was generated.
      if (err instanceof PostLockedError) return fail(409, err.message)
      if (request.signal.aborted) return fail(499, 'Image generation was stopped.')
      console.error('Error generating post media from the post text:', err)
      return fail(502, publicErrorMessage(err, 'Failed to generate image.'))
    }
  }

  // An uploaded reference is only checked here: the image model is given it
  // as sent, with the prompt, and never the post.
  if (upload) {
    const reference = decodeReference(upload)
    if ('error' in reference) return fail(400, reference.error)
  }

  try {
    const outcome = await withAiSpend({ source: 'posts', accountId, draftId: id }, () =>
      createPromptMediaForDraft({
        draftId: id,
        accountId,
        prompt,
        referenceMediaId,
        referenceImage: upload,
        product,
        style,
        abortSignal: request.signal
      })
    )

    if (outcome.status === 'draft_not_found') return fail(404, 'Post draft not found.')
    if (outcome.status === 'reference_not_found') {
      return fail(404, 'The image to edit is no longer on this post.')
    }
    // 499: client closed the request. Nobody reads this, but nothing was saved.
    if (outcome.status === 'aborted') return fail(499, 'Image generation was stopped.')

    return Response.json({ success: true, media: outcome.media })
  } catch (err: any) {
    if (err instanceof PostLockedError) return fail(409, err.message)
    if (err instanceof ImageGenerationAbortedError || request.signal.aborted) {
      return fail(499, 'Image generation was stopped.')
    }
    // The product link gave nothing to work from: nothing was generated.
    if (err instanceof ProductLinkError) return fail(422, err.message)
    console.error(
      upload
        ? 'Error generating post media from a reference image:'
        : product
          ? 'Error generating a product image for post media:'
          : 'Error generating post media from prompt:',
      err
    )
    return fail(502, publicErrorMessage(err, 'Failed to generate image.'))
  }
}
