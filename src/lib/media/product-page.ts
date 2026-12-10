import { load, type CheerioAPI } from 'cheerio'

/**
 * A product read from its web page, for an image made from a product link:
 * its name, maker, what the page says about it and its photos, best first.
 * Pure, so tests can pin the rules; the fetching is in ./product-source.
 */
export interface ProductPage {
  /** Where the page ended up, after redirects. */
  url: string
  name: string
  brand: string
  /** What the page says about it, cut to a few sentences. */
  description: string
  /** Absolute http(s) photo links: the product's own (JSON-LD), else the share images. */
  images: string[]
}

/** The most a description carries into the image prompt. */
export const PRODUCT_DESCRIPTION_MAX_CHARS = 600
/** Photo links kept from a page; the first ones that download are used. */
const MAX_IMAGE_LINKS = 6

const clean = (value: unknown): string =>
  typeof value === 'string'
    ? value
        .replace(/<[^>]*>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    : ''

function absoluteHttp(value: string, base: string): string | null {
  const trimmed = value.trim()
  if (!trimmed || trimmed.startsWith('data:')) return null
  try {
    const url = new URL(trimmed, base)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null
  } catch {
    return null
  }
}

/** Cut at a sentence end near the limit when there is one, else at a word. */
export function shortenDescription(text: string, max = PRODUCT_DESCRIPTION_MAX_CHARS): string {
  const value = clean(text)
  if (value.length <= max) return value
  const cut = value.slice(0, max)
  const sentence = cut.lastIndexOf('. ')
  if (sentence > max * 0.5) return cut.slice(0, sentence + 1)
  const word = cut.lastIndexOf(' ')
  return `${cut.slice(0, word > 0 ? word : max).trim()}…`
}

const typesOf = (node: Record<string, unknown>): string[] => {
  const type = node['@type']
  return (Array.isArray(type) ? type : [type])
    .filter((t): t is string => typeof t === 'string')
    .map(t => t.toLowerCase())
}

/** Every object in a JSON-LD document, @graph and nested values included. */
function* jsonLdNodes(value: unknown, depth = 0): Generator<Record<string, unknown>> {
  if (depth > 6 || !value || typeof value !== 'object') return
  if (Array.isArray(value)) {
    for (const item of value) yield* jsonLdNodes(item, depth + 1)
    return
  }
  const node = value as Record<string, unknown>
  yield node
  for (const key of ['@graph', 'mainEntity', 'itemListElement', 'item', 'hasVariant']) {
    if (key in node) yield* jsonLdNodes(node[key], depth + 1)
  }
}

/** The page's first JSON-LD Product (or a product group), if it has one. */
function jsonLdProduct($: CheerioAPI): Record<string, unknown> | null {
  for (const el of $('script[type="application/ld+json"]').toArray()) {
    let parsed: unknown
    try {
      parsed = JSON.parse($(el).text())
    } catch {
      continue
    }
    for (const node of jsonLdNodes(parsed)) {
      const types = typesOf(node)
      if (types.includes('product') || types.includes('productgroup')) return node
    }
  }
  return null
}

/** JSON-LD image values: a link, a list of links, or ImageObjects. */
function jsonLdImages(value: unknown): string[] {
  if (!value) return []
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.flatMap(jsonLdImages)
  if (typeof value === 'object') {
    const image = value as Record<string, unknown>
    return jsonLdImages(image.contentUrl ?? image.url)
  }
  return []
}

function jsonLdBrand(value: unknown): string {
  if (typeof value === 'string') return clean(value)
  if (Array.isArray(value)) return jsonLdBrand(value[0])
  if (value && typeof value === 'object') return clean((value as { name?: unknown }).name)
  return ''
}

/**
 * The product on a page, from its structured data (schema.org Product) where
 * it has some, else from what it shows when shared (Open Graph, Twitter cards,
 * the title and meta description).
 */
export function readProductPage(html: string, pageUrl: string): ProductPage {
  const $ = load(html)
  const meta = (selector: string) =>
    $(selector)
      .map((_, el) => $(el).attr('content') ?? $(el).attr('href') ?? '')
      .get()
      .map(v => v.trim())
      .filter(Boolean)
  const product = jsonLdProduct($)

  const name =
    clean(product?.name) ||
    clean(meta('meta[property="og:title"]')[0]) ||
    clean(meta('meta[name="twitter:title"]')[0]) ||
    clean($('title').first().text())
  const brand =
    jsonLdBrand(product?.brand) ||
    jsonLdBrand(product?.manufacturer) ||
    clean(meta('meta[property="product:brand"]')[0]) ||
    clean(meta('meta[property="og:brand"]')[0])
  const description = shortenDescription(
    clean(product?.description) ||
      clean(meta('meta[property="og:description"]')[0]) ||
      clean(meta('meta[name="description"]')[0]) ||
      clean(meta('meta[name="twitter:description"]')[0])
  )

  // The product's own photos when the page lists them; its share image (often
  // a banner, with words and a price on it) only when it does not.
  const own = jsonLdImages(product?.image)
  const candidates = own.length > 0 ? own : [
    ...meta('meta[property="og:image:secure_url"]'),
    ...meta('meta[property="og:image:url"]'),
    ...meta('meta[property="og:image"]'),
    ...meta('meta[name="twitter:image"]'),
    ...meta('meta[name="twitter:image:src"]'),
    ...meta('link[rel="image_src"]')
  ]
  const images: string[] = []
  for (const value of candidates) {
    const absolute = absoluteHttp(value, pageUrl)
    if (absolute && !images.includes(absolute)) images.push(absolute)
    if (images.length >= MAX_IMAGE_LINKS) break
  }

  return { url: pageUrl, name: name.slice(0, 200), brand: brand.slice(0, 100), description, images }
}

/** True when the page gave something to make an image from. */
export const productPageIsUsable = (page: ProductPage) =>
  Boolean(page.name || page.description || page.images.length)
