import 'server-only'

import { platformPageName } from '@/lib/media-upload/link'
import { readBodyCapped, readTextCapped, safeFetch, UnsafeUrlError } from '@/lib/safe-url'
import { BROWSER_HEADERS, MAX_HTML_BYTES } from '@/lib/scraper'
import { imageSize, prepareReferenceImage } from './brand-logo'
import { productPageIsUsable, readProductPage, type ProductPage } from './product-page'

/**
 * A product link, read for an image of the product: the page's facts and up
 * to two of its photos, ready to attach to the image model. Nothing is
 * retried past a refusal: a shop that turns the request away is reported, and
 * the reviewer can describe the product instead.
 */

/** A product link that could not be used; the message is for the reviewer. */
export class ProductLinkError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ProductLinkError'
  }
}

export interface ProductSource extends ProductPage {
  /** The product's photos as JPEG, upright and at most 1280px: the first that downloaded. */
  photos: Buffer[]
}

const PAGE_TIMEOUT_MS = 15_000
const PHOTO_TIMEOUT_MS = 10_000
const PHOTO_MAX_BYTES = 10 * 1024 * 1024
/** Photos attached to the image model: enough to show the product from two sides. */
const MAX_PHOTOS = 2
/** Photo links tried at once; the first MAX_PHOTOS that work are kept. */
const PHOTO_TRIES = 4
/** A thumbnail or icon cannot show what the product looks like. */
const PHOTO_MIN_EDGE = 200

const signalFor = (ms: number, abortSignal?: AbortSignal) =>
  AbortSignal.any(
    [AbortSignal.timeout(ms), abortSignal].filter((s): s is AbortSignal => Boolean(s))
  )

function statusProblem(status: number): string {
  if (status === 401 || status === 403) {
    return `That site turned the request away (${status}), as some shops do. Describe the product in the box instead.`
  }
  if (status === 404 || status === 410) {
    return `Nothing was found at that link (${status}). Check that it is complete.`
  }
  if (status === 429) {
    return 'That site is limiting requests right now (429). Try again in a minute, or describe the product instead.'
  }
  if (status >= 500) {
    return `That site had a problem answering (${status}). Try again later, or describe the product instead.`
  }
  return `That link answered ${status}. Check it, or describe the product instead.`
}

/** One photo, downloaded and prepared, or null when it is unusable. */
async function loadPhoto(
  link: string,
  pageUrl: string,
  abortSignal?: AbortSignal
): Promise<Buffer | null> {
  try {
    const response = await safeFetch(link, {
      headers: {
        'User-Agent': BROWSER_HEADERS['User-Agent'],
        Accept: 'image/webp,image/png,image/jpeg,image/*;q=0.8',
        Referer: pageUrl
      },
      signal: signalFor(PHOTO_TIMEOUT_MS, abortSignal)
    })
    if (!response.ok) return null
    return await photoFromResponse(response)
  } catch {
    return null
  }
}

async function photoFromResponse(response: Response): Promise<Buffer | null> {
  const type = response.headers.get('content-type') ?? ''
  if (!/^image\//i.test(type) || /svg/i.test(type)) return null
  const { bytes, truncated } = await readBodyCapped(response, PHOTO_MAX_BYTES)
  if (truncated || bytes.length === 0) return null
  const buffer = Buffer.from(bytes)
  const size = await imageSize(buffer)
  if (!size || Math.min(size.width, size.height) < PHOTO_MIN_EDGE) return null
  return prepareReferenceImage(buffer).catch(() => null)
}

/**
 * Reads a product link. A web page gives its product's facts and photos; a
 * link straight to a photo gives that photo alone. Throws ProductLinkError,
 * with what to do instead, when the link gives nothing to work from.
 */
export async function loadProductSource(
  link: string,
  abortSignal?: AbortSignal
): Promise<ProductSource> {
  const platform = platformPageName(link)
  if (platform) {
    throw new ProductLinkError(
      `${platform} pages cannot be read here. Use the product’s page on its own website or shop, or describe the product instead.`
    )
  }

  let response: Response
  try {
    response = await safeFetch(link, {
      headers: BROWSER_HEADERS,
      signal: signalFor(PAGE_TIMEOUT_MS, abortSignal)
    })
  } catch (err) {
    if (abortSignal?.aborted) throw err
    if (err instanceof UnsafeUrlError) {
      throw new ProductLinkError('That link cannot be used. Paste a public web address (https://…).')
    }
    throw new ProductLinkError(
      'That product page did not answer. Check the link, or describe the product instead.'
    )
  }
  if (!response.ok) throw new ProductLinkError(statusProblem(response.status))

  const pageUrl = response.url || link
  const type = response.headers.get('content-type') ?? ''

  // A link straight to the product's photo.
  if (/^image\//i.test(type)) {
    const photo = await photoFromResponse(response)
    if (!photo) {
      throw new ProductLinkError(
        `That image could not be used: it must be a PNG, JPEG or WebP at least ${PHOTO_MIN_EDGE}px on each side.`
      )
    }
    return { url: pageUrl, name: '', brand: '', description: '', images: [pageUrl], photos: [photo] }
  }
  if (!/html/i.test(type)) {
    throw new ProductLinkError('That link is not a web page or an image. Paste the product’s page address.')
  }

  const { text: html } = await readTextCapped(response, MAX_HTML_BYTES)
  const page = readProductPage(html, pageUrl)

  // Tried together; the earliest links (the product's own photos) win.
  const tried = await Promise.all(
    page.images.slice(0, PHOTO_TRIES).map(image => loadPhoto(image, pageUrl, abortSignal))
  )
  const photos = tried.filter((p): p is Buffer => p !== null).slice(0, MAX_PHOTOS)

  if (!productPageIsUsable(page) && photos.length === 0) {
    throw new ProductLinkError(
      'That page shows no product details or photos that can be read. Describe the product instead.'
    )
  }
  return { ...page, photos }
}
