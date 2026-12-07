import * as cheerio from 'cheerio'
import type { PageStructuredData } from '../types'

// domhandler's node types, reached through cheerio (domhandler itself is not
// a direct dependency).
type ElementOf<C> = C extends cheerio.Cheerio<infer T> ? T : never
type Element = ElementOf<
  ReturnType<ReturnType<cheerio.CheerioAPI['root']>['children']>
>
type AnyNode = Element['children'][number]

/**
 * A page's main content as markdown, with what its HTML says about it:
 * title, canonical address, language, noindex, dates, links, and the facts
 * in its JSON-LD (FAQ pairs, prices, dates, author, organisation).
 *
 * The main content is <main>, <article> or [role=main] when the page has
 * one with real text, otherwise the body; menus, sidebars, footers, cookie
 * banners, dialogs and form controls are left out. Headings become "#"
 * lines, list items "- " lines and table rows "| a | b |" lines, so the
 * chunker (../index/chunk.ts) can split by structure. Links keep their text
 * only. FAQ pairs and prices from JSON-LD are written into the text when the
 * page does not show them, so they are chunked and searchable.
 */

export interface MainContent {
  title: string
  description: string | null
  markdown: string
  wordCount: number
  canonicalUrl: string | null
  language: string | null
  noindex: boolean
  publishedAt: string | null
  modifiedAt: string | null
  author: string | null
  structured: PageStructuredData
  jsonLdTypes: string[]
  /** Every link on the page, resolved: for discovery on sites without a sitemap. */
  links: string[]
  /** Links in the page's header and navigation: its menu. */
  navLinks: string[]
}

const DROP = [
  'script',
  'style',
  'noscript',
  'template',
  'svg',
  'canvas',
  'iframe',
  'object',
  'embed',
  'video',
  'audio',
  'picture',
  'img',
  'button',
  'input',
  'select',
  'textarea',
  'option',
  'nav',
  'aside',
  '[role="navigation"]',
  '[role="banner"]',
  '[role="contentinfo"]',
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[aria-modal="true"]',
  '[aria-hidden="true"]',
  '[hidden]'
].join(', ')

const CONSENT = /(cookie|consent|gdpr|onetrust|cookiebot|cc-banner|truste)/i
const HIDDEN_STYLE = /display\s*:\s*none|visibility\s*:\s*hidden/i

const BLOCK_TAGS = new Set([
  'address',
  'article',
  'body',
  'center',
  'dd',
  'details',
  'dialog',
  'div',
  'dl',
  'dt',
  'fieldset',
  'figcaption',
  'figure',
  'footer',
  'form',
  'header',
  'hgroup',
  'html',
  'legend',
  'li',
  'main',
  'section',
  'summary'
])

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim()
/** One line, without the space a link's end added before punctuation ("team ." → "team."). */
const inlineLine = (text: string) =>
  oneLine(text).replace(/ ([.,;:!?)])/g, '$1')
const countWords = (text: string) =>
  text.split(/\s+/).filter(w => /[\p{L}\p{N}]/u.test(w)).length

function isElement(node: AnyNode): node is Element {
  return 'name' in node && Array.isArray((node as Element).children)
}

/** The inline text of an element: words with single spaces, links as their text. */
function inlineText($: cheerio.CheerioAPI, el: Element): string {
  const parts: string[] = []
  const walk = (node: AnyNode) => {
    if (node.type === 'text') {
      parts.push(node.data)
      return
    }
    if (!isElement(node)) return
    if (node.name === 'br') {
      parts.push(' ')
      return
    }
    for (const child of node.children) walk(child)
    if (node.name === 'a' || BLOCK_TAGS.has(node.name) || node.name === 'p')
      parts.push(' ')
  }
  for (const child of el.children) walk(child)
  return inlineLine(parts.join(''))
}

function tableMarkdown($: cheerio.CheerioAPI, table: Element): string[] {
  const rows: string[] = []
  let headerDone = false
  $(table)
    .find('tr')
    .each((_, tr) => {
      const cells = $(tr)
        .children('th, td')
        .toArray()
        .map(cell => inlineText($, cell).replace(/\|/g, '/'))
      if (cells.length === 0 || cells.every(c => !c)) return
      rows.push(`| ${cells.join(' | ')} |`)
      if (!headerDone) {
        headerDone = true
        if ($(tr).children('th').length > 0)
          rows.push(`|${cells.map(() => ' --- |').join('')}`)
      }
    })
  return rows
}

function listMarkdown(
  $: cheerio.CheerioAPI,
  list: Element,
  depth: number,
  out: string[]
) {
  const ordered = list.name === 'ol'
  let n = 0
  for (const li of $(list).children('li').toArray()) {
    n++
    const clone = $(li).clone()
    clone.find('ul, ol').remove()
    const text = inlineText($, clone[0] as Element)
    const indent = '  '.repeat(depth)
    if (text) out.push(`${indent}${ordered ? `${n}.` : '-'} ${text}`)
    for (const nested of $(li).children('ul, ol').toArray()) {
      listMarkdown($, nested, depth + 1, out)
    }
  }
}

/** Markdown blocks of an element's content, separated by blank lines. */
function toMarkdown($: cheerio.CheerioAPI, root: Element): string {
  const blocks: string[] = []
  let paragraph: string[] = []
  const flush = () => {
    const text = inlineLine(paragraph.join(''))
    if (text) blocks.push(text)
    paragraph = []
  }
  const walk = (node: AnyNode) => {
    if (node.type === 'text') {
      paragraph.push(node.data)
      return
    }
    if (!isElement(node)) return
    const tag = node.name
    const heading = /^h([1-6])$/.exec(tag)
    if (heading) {
      flush()
      const text = inlineText($, node)
      if (text) blocks.push(`${'#'.repeat(Number(heading[1]))} ${text}`)
      return
    }
    if (tag === 'p' || tag === 'blockquote' || tag === 'pre') {
      flush()
      const text = tag === 'pre' ? $(node).text().trim() : inlineText($, node)
      if (text) blocks.push(tag === 'blockquote' ? `> ${text}` : text)
      return
    }
    if (tag === 'ul' || tag === 'ol') {
      flush()
      const lines: string[] = []
      listMarkdown($, node, 0, lines)
      if (lines.length > 0) blocks.push(lines.join('\n'))
      return
    }
    if (tag === 'table') {
      flush()
      const rows = tableMarkdown($, node)
      if (rows.length > 0) blocks.push(rows.join('\n'))
      return
    }
    if (tag === 'br' || tag === 'hr') {
      flush()
      return
    }
    if (BLOCK_TAGS.has(tag)) {
      flush()
      for (const child of node.children) walk(child)
      flush()
      return
    }
    for (const child of node.children) walk(child)
    if (tag === 'a') paragraph.push(' ')
  }
  walk(root)
  flush()
  // The same line twice in a row (a heading repeated by a carousel or a
  // responsive copy) is kept once.
  return blocks.filter((b, i) => b !== blocks[i - 1]).join('\n\n')
}

function resolveUrl(href: string | undefined, base: string): string | null {
  if (!href) return null
  try {
    const url = new URL(href.trim(), base)
    return url.protocol === 'http:' || url.protocol === 'https:'
      ? url.toString()
      : null
  } catch {
    return null
  }
}

type LdNode = Record<string, unknown>

function ldNodes(value: unknown, out: LdNode[] = [], depth = 0): LdNode[] {
  if (depth > 4 || !value || typeof value !== 'object') return out
  if (Array.isArray(value)) {
    for (const v of value) ldNodes(v, out, depth + 1)
    return out
  }
  const node = value as LdNode
  if (node['@type']) out.push(node)
  if (node['@graph']) ldNodes(node['@graph'], out, depth + 1)
  return out
}

const typesOf = (node: LdNode): string[] => {
  const t = node['@type']
  return (Array.isArray(t) ? t : [t]).filter(
    (x): x is string => typeof x === 'string'
  )
}

const textOf = (value: unknown): string | undefined => {
  if (typeof value === 'string')
    return oneLine(cheerio.load(value).text()) || undefined
  if (typeof value === 'number') return String(value)
  return undefined
}

const nameOf = (value: unknown): string | undefined => {
  if (Array.isArray(value))
    return value.map(nameOf).filter(Boolean).join(', ') || undefined
  if (value && typeof value === 'object') return textOf((value as LdNode).name)
  return textOf(value)
}

function readJsonLd($: cheerio.CheerioAPI): {
  structured: PageStructuredData
  types: string[]
} {
  const structured: PageStructuredData = {}
  const types = new Set<string>()
  const faq: NonNullable<PageStructuredData['faq']> = []
  const offers: NonNullable<PageStructuredData['offers']> = []
  $('script[type="application/ld+json"]').each((_, el) => {
    let parsed: unknown
    try {
      parsed = JSON.parse($(el).text())
    } catch {
      return
    }
    for (const node of ldNodes(parsed)) {
      const nodeTypes = typesOf(node)
      for (const t of nodeTypes) types.add(t)
      const is = (re: RegExp) => nodeTypes.some(t => re.test(t))
      if (is(/^FAQPage$/i)) {
        const entities = Array.isArray(node.mainEntity)
          ? node.mainEntity
          : [node.mainEntity]
        for (const q of entities) {
          if (!q || typeof q !== 'object') continue
          const question = textOf((q as LdNode).name)
          const answerNode = (q as LdNode).acceptedAnswer
          const answer = textOf(
            Array.isArray(answerNode)
              ? (answerNode[0] as LdNode | undefined)?.text
              : (answerNode as LdNode | undefined)?.text
          )
          if (question && answer && faq.length < 40)
            faq.push({ question, answer })
        }
      }
      if (is(/^(Product|ProductGroup|SoftwareApplication|Service)$/i)) {
        const name = textOf(node.name)
        const list = Array.isArray(node.offers)
          ? node.offers
          : node.offers
            ? [node.offers]
            : []
        for (const o of list) {
          if (!o || typeof o !== 'object') continue
          const offer = o as LdNode
          const price = textOf(offer.price) ?? textOf(offer.lowPrice)
          const currency = textOf(offer.priceCurrency)
          const offerName = textOf(offer.name) ?? name
          if (offerName && price && offers.length < 30) {
            offers.push({
              name: offerName,
              price,
              ...(currency ? { currency } : {})
            })
          }
        }
      }
      if (
        is(
          /^(Article|BlogPosting|NewsArticle|TechArticle|Report|PressRelease|WebPage)$/i
        )
      ) {
        structured.datePublished ??= textOf(node.datePublished)
        structured.dateModified ??= textOf(node.dateModified)
        if (!is(/^WebPage$/i)) structured.author ??= nameOf(node.author)
        structured.description ??= textOf(node.description)
      }
      if (
        is(
          /^(Organization|Corporation|LocalBusiness|OnlineBusiness|ProfessionalService)$/i
        )
      ) {
        const sameAs = Array.isArray(node.sameAs)
          ? node.sameAs.filter((s): s is string => typeof s === 'string')
          : typeof node.sameAs === 'string'
            ? [node.sameAs]
            : []
        structured.organization ??= {
          ...(textOf(node.name) ? { name: textOf(node.name) } : {}),
          ...(sameAs.length > 0 ? { sameAs: sameAs.slice(0, 20) } : {})
        }
      }
    }
  })
  if (faq.length > 0) structured.faq = faq
  if (offers.length > 0) structured.offers = offers
  for (const key of Object.keys(structured) as Array<
    keyof PageStructuredData
  >) {
    if (structured[key] === undefined) delete structured[key]
  }
  return { structured, types: [...types] }
}

const isoOrNull = (value: string | null | undefined) => {
  if (!value) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

/** The main content and metadata of a page's HTML. */
export function readMainContent(html: string, pageUrl: string): MainContent {
  const $ = cheerio.load(html)
  const meta = (selector: string) =>
    $(selector).first().attr('content')?.trim() || null

  const { structured, types } = readJsonLd($)
  const robots = [
    meta('meta[name="robots" i]'),
    meta('meta[name="googlebot" i]')
  ]
    .filter(Boolean)
    .join(',')
    .toLowerCase()
  const canonical =
    resolveUrl($('link[rel="canonical" i]').first().attr('href'), pageUrl) ??
    resolveUrl(meta('meta[property="og:url" i]') ?? undefined, pageUrl)
  const language = $('html').attr('lang')?.trim().slice(0, 12) || null

  const siteName = meta('meta[property="og:site_name" i]')
  let title =
    meta('meta[property="og:title" i]') ||
    oneLine($('title').first().text()) ||
    oneLine($('h1').first().text())
  if (siteName && title.length > siteName.length + 3) {
    const suffix = new RegExp(
      `\\s*[|\\-–—:·•]\\s*${siteName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`,
      'i'
    )
    title = title.replace(suffix, '')
  }
  const description =
    meta('meta[name="description" i]') ||
    meta('meta[property="og:description" i]') ||
    structured.description ||
    null

  const links: string[] = []
  const navLinks: string[] = []
  const seen = new Set<string>()
  $('a[href]').each((_, a) => {
    const url = resolveUrl($(a).attr('href'), pageUrl)
    if (!url) return
    const key = url.replace(/#.*$/, '')
    const inNav =
      $(a).closest('header, nav, [role="navigation"], [role="banner"]').length >
      0
    if (inNav && !navLinks.includes(key)) navLinks.push(key)
    if (!seen.has(key)) {
      seen.add(key)
      links.push(key)
    }
  })

  // The main content, without the page's chrome.
  $(DROP).remove()
  $('[style]').each((_, el) => {
    if (HIDDEN_STYLE.test($(el).attr('style') ?? '')) $(el).remove()
  })
  $('[id], [class]').each((_, el) => {
    const marker = `${$(el).attr('id') ?? ''} ${$(el).attr('class') ?? ''}`
    if (CONSENT.test(marker)) $(el).remove()
  })
  const bodyWords = countWords($('body').text())
  const candidates = ['main', '[role="main"]', 'article']
    .map(selector => $(selector).toArray())
    .flat()
    .filter(isElement)
    .filter(el => countWords($(el).text()) >= Math.max(50, bodyWords * 0.3))
  let root: Element | undefined = candidates[0]
  if (!candidates[0]) {
    // No main element: the site's header and footer are chrome too.
    $('body header, body footer').each((_, el) => {
      if ($(el).closest('article, main').length === 0) $(el).remove()
    })
    root = $('body').toArray()[0]
  }
  let markdown = root ? toMarkdown($, root) : ''

  // JSON-LD facts the page's text does not show.
  const shown = markdown.toLowerCase().replace(/\s+/g, ' ')
  const missingFaq = (structured.faq ?? []).filter(
    pair =>
      !shown.includes(
        pair.question.toLowerCase().replace(/\s+/g, ' ').slice(0, 80)
      )
  )
  if (missingFaq.length > 0) {
    markdown += `\n\n## Frequently asked questions\n\n${missingFaq
      .map(pair => `### ${pair.question}\n\n${pair.answer}`)
      .join('\n\n')}`
  }
  const missingOffers = (structured.offers ?? []).filter(
    offer =>
      !shown.includes(`${offer.price}`.toLowerCase()) ||
      !shown.includes(offer.name.toLowerCase())
  )
  if (missingOffers.length > 0) {
    markdown += `\n\n## Prices\n\n${missingOffers
      .map(
        offer =>
          `- ${offer.name}: ${offer.price}${offer.currency ? ` ${offer.currency}` : ''}`
      )
      .join('\n')}`
  }
  markdown = markdown.trim()

  return {
    title: title || pageUrl,
    description,
    markdown,
    wordCount: countWords(markdown),
    canonicalUrl: canonical,
    language,
    noindex: /\bnoindex\b|\bnone\b/.test(robots),
    publishedAt: isoOrNull(
      structured.datePublished ??
        meta('meta[property="article:published_time" i]')
    ),
    modifiedAt: isoOrNull(
      structured.dateModified ??
        meta('meta[property="article:modified_time" i]')
    ),
    author: structured.author ?? meta('meta[name="author" i]'),
    structured,
    jsonLdTypes: types,
    links,
    navLinks
  }
}
