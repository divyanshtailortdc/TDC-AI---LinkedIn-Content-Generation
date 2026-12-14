import * as cheerio from 'cheerio'
import { readableText } from './html-text'
import {
  readTextCapped,
  resolvePublicHttpUrl,
  safeFetch,
  UnsafeUrlError
} from './safe-url'
import { extractPlatformLinks, extractSiteLinks, type SiteLink } from './site-links'

export type ScrapedContent = {
  title: string
  content: string
  wordCount: number
}

function cleanJinaMarkdown(md: string): string {
  return md
    .replace(/!\[Image \d+:[^\]]*\]\([^)]+\)/g, '') // remove base64/blob icon images
    .replace(/accessible mate[\s\S]*?zoom\s*screen/gi, '') // remove accessibility toolbar
    .replace(/\[toolbox\]\(https:\/\/mickidum\.github\.io\/acc_toolbar\/\)/gi, '')
    .replace(/\[accessibility statement\]\([^)]+\)/gi, '')
    .replace(/\[report an accessibility problem\]\([^)]+\)/gi, '')
    .replace(/reset settings[\s\S]*?learn more about/gi, '')
    .replace(/\[\.avif[^\]]*\]\([^)]+\)/g, '')
    .replace(/!\[Image \d+\]\([^)]+\)/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * Error and placeholder pages scrape "successfully" and then sit in the
 * knowledge base as grounding evidence. Catching them at ingest keeps the
 * corpus honest.
 *
 * A title counts only when one part of it is nothing but these phrases and
 * status codes ("404: Page not found", "Attention Required! | Cloudflare"),
 * and the rest is short enough to be a site name. Matching the start of the
 * title alone rejected real articles such as "Error budgets: …" or
 * "Sign in with Apple: …".
 */
const PLACEHOLDER_TERM =
  '(?:page not found|not found|access denied|forbidden|error|just a moment|attention required|are you a robot|enable javascript|sign in|log in|[45]\\d\\d)'
const PLACEHOLDER_PART = new RegExp(
  `^${PLACEHOLDER_TERM}(?:[\\s:()]+${PLACEHOLDER_TERM})*[\\s!?.…()]*$`,
  'i'
)
/** The separators sites put between a page's title and their own name. */
const TITLE_SEPARATOR = /\s*[|·•]\s*|\s+[-–—]\s+/
const SITE_NAME_MAX_WORDS = 4

function isPlaceholderTitle(title: string): boolean {
  const parts = title.split(TITLE_SEPARATOR).map(part => part.trim())
  const placeholder = parts.findIndex(part => PLACEHOLDER_PART.test(part))
  return (
    placeholder !== -1 &&
    parts.every(
      (part, i) =>
        i === placeholder ||
        part.split(/\s+/).filter(Boolean).length <= SITE_NAME_MAX_WORDS
    )
  )
}

/** Gone for good: Jina would not find it either. */
const GONE_STATUSES = new Set([404, 410, 451])

export function looksLikePlaceholderPage(
  title: string,
  content: string
): boolean {
  if (isPlaceholderTitle(title)) return true
  const body = content.slice(0, 600).toLowerCase()
  return (
    /\b(404|page (?:could not be|cannot be|not) found|this page (?:does not|doesn't) exist)\b/.test(
      body
    ) && content.split(/\s+/).filter(Boolean).length < 200
  )
}

const BOT_CHECK_TITLE_PART =
  /^(?:just a moment|attention required|are you a robot|security check|one more step|verifying you are human)[\s!?.…]*$/i
const BOT_CHECK_BODY =
  /\b(?:performing security verification|verif(?:y|ies|ying) (?:that )?you are (?:not a bot|human)|checking (?:your browser|if the site connection is secure)|enable javascript and cookies to continue)\b/

/**
 * True when the page is a bot check (Cloudflare's "Just a moment…" and the
 * like) rather than the site itself. The link is fine; the site turns away
 * automated readers, so the only way in is the person copying the text.
 */
export function looksLikeBotCheck(title: string, content: string): boolean {
  const parts = title.split(TITLE_SEPARATOR).map(part => part.trim())
  if (
    parts.some(part => BOT_CHECK_TITLE_PART.test(part)) &&
    parts.every(
      part =>
        BOT_CHECK_TITLE_PART.test(part) ||
        part.split(/\s+/).filter(Boolean).length <= SITE_NAME_MAX_WORDS
    )
  ) {
    return true
  }
  return (
    BOT_CHECK_BODY.test(content.slice(0, 1000).toLowerCase()) &&
    content.split(/\s+/).filter(Boolean).length < 200
  )
}

const MISSING_PROFILE_TITLE_TERM =
  '(?:page not found|not found|profile not found|user not found|channel not found|account suspended|404)'
const MISSING_PROFILE_TITLE_PART = new RegExp(
  `^${MISSING_PROFILE_TITLE_TERM}(?:[\\s:()]+${MISSING_PROFILE_TITLE_TERM})*[\\s!?.…()]*$`,
  'i'
)

/**
 * True when a social profile page says the profile or account does not exist
 * or is unavailable, without rejecting logged-out sign-in walls.
 */
export function looksLikeMissingProfilePage(
  title: string,
  content: string
): boolean {
  const parts = title.split(TITLE_SEPARATOR).map(part => part.trim())
  const hasMissingTitle = parts.some(part => MISSING_PROFILE_TITLE_PART.test(part))
  if (
    hasMissingTitle &&
    parts.every(
      part =>
        MISSING_PROFILE_TITLE_PART.test(part) ||
        part.split(/\s+/).filter(Boolean).length <= SITE_NAME_MAX_WORDS
    )
  ) {
    return true
  }
  const body = content.slice(0, 1500).toLowerCase()
  return /\b(?:this page isn['’]t available|sorry, this page isn['’]t available|this page doesn['’]t exist|this account doesn['’]t exist|account suspended|profile isn['’]t available|this content isn['’]t available|channel isn['’]t available|page could not be found|page cannot be found|page was not found)\b/.test(
    body
  )
}

/**
 * Pages fetched in the last few minutes. AI setup reads a page during analysis
 * and the user may add it to the knowledge base right after; this saves the
 * second download, which can take several seconds. Error and placeholder pages
 * are not kept, so a retry after the site recovers fetches the page again.
 */
const CACHE_TTL_MS = 10 * 60 * 1000
const recentPages = new Map<string, { at: number; page: ScrapedContent }>()

export async function scrapeUrl(url: string): Promise<ScrapedContent> {
  // Rejects private-network and non-http targets before either strategy runs.
  const validUrl = (await resolvePublicHttpUrl(url)).toString()

  const cached = recentPages.get(validUrl)
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.page
  const page = await scrapeUncached(validUrl)
  if (looksLikePlaceholderPage(page.title, page.content)) return page
  recentPages.set(validUrl, { at: Date.now(), page })
  if (recentPages.size > 50) {
    const oldest = recentPages.keys().next().value
    if (oldest) recentPages.delete(oldest)
  }
  return page
}

/** What a browser sends, so sites serve the page they show people. */
export const BROWSER_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
  Accept:
    'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
  'Sec-Fetch-Dest': 'document',
  'Sec-Fetch-Mode': 'navigate',
  'Sec-Fetch-Site': 'none',
  'Sec-Fetch-User': '?1',
  'Upgrade-Insecure-Requests': '1'
}

/** A homepage with its scripts inlined can run to a few megabytes; menus come early. */
const MAX_HTML_CHARS = 3_000_000
/** Pages are downloaded no further; UTF-8 never has fewer bytes than characters. */
export const MAX_HTML_BYTES = MAX_HTML_CHARS
/** Jina's JSON reply, which holds the page's whole text; only 50k characters are kept. */
const MAX_READER_BYTES = 5_000_000

/** A page's readable text from its HTML, or null when it has too little to read. */
function readHtml(html: string, pageUrl: string): ScrapedContent | null {
  const $ = cheerio.load(html)
  let bodyText = readableText($)

  const title =
    $('meta[property="og:title"]').attr('content')?.trim() ||
    $('title').text().trim() ||
    pageUrl

  const metaDesc =
    $('meta[name="description"]').attr('content') ||
    $('meta[property="og:description"]').attr('content') ||
    ''

  if (metaDesc && !bodyText.includes(metaDesc)) {
    bodyText = `**Overview:** ${metaDesc}\n\n${bodyText}`
  }

  const words = bodyText.split(/\s+/).filter(Boolean)
  if (
    words.length < 25 ||
    bodyText.toLowerCase().includes('enable javascript and cookies to continue')
  ) {
    return null
  }
  return {
    title,
    content: bodyText.slice(0, 50000),
    wordCount: words.length
  }
}

/**
 * A page read straight from its HTML: its text, when it has enough to read,
 * and its links, menus that only open on a click included (see
 * site-links.ts). scrapeUrl prefers a reader that renders the page, which
 * suits sites built in the browser but gives text only, and can be slow; this
 * gives a business's own site both its links and a fallback for its text.
 * `platformLinks` are its links to social platforms, its own accounts among
 * them. Null when the page is not HTML or turns the request away.
 */
export async function scrapeHtml(url: string): Promise<{
  page: ScrapedContent | null
  links: SiteLink[]
  platformLinks: string[]
  gone?: boolean
} | null> {
  const response = await safeFetch(url, {
    headers: BROWSER_HEADERS,
    signal: AbortSignal.timeout(10000)
  })
  if (GONE_STATUSES.has(response.status)) {
    await response.body?.cancel().catch(() => {})
    return { page: null, links: [], platformLinks: [], gone: true }
  }
  if (
    !response.ok ||
    !/html/i.test(response.headers.get('content-type') ?? '')
  ) {
    await response.body?.cancel().catch(() => {})
    return null
  }
  const { text: html } = await readTextCapped(response, MAX_HTML_BYTES)
  // Relative links resolve against where the page ended up after redirects.
  const pageUrl = response.url || url
  return {
    page: readHtml(html, pageUrl),
    links: extractSiteLinks(html, pageUrl),
    platformLinks: extractPlatformLinks(html, pageUrl)
  }
}

/**
 * Jina Reader renders the page first, so it reads sites built in the browser
 * and many behind Cloudflare. Null when it cannot read the page.
 */
/**
 * A page read through Jina Reader, which runs its scripts: for pages built in
 * the browser. With JINA_API_KEY set it is sent as a bearer token, which
 * lifts Jina's rate limit (read from process.env so this module stays free
 * of the env schema).
 */
export async function readWithJina(
  validUrl: string
): Promise<ScrapedContent | null> {
  try {
    const key = process.env.JINA_API_KEY?.trim()
    const jinaResponse = await fetch(`https://r.jina.ai/${validUrl}`, {
      headers: {
        Accept: 'application/json',
        'X-No-Cache': 'true',
        ...(key ? { Authorization: `Bearer ${key}` } : {})
      },
      signal: AbortSignal.timeout(12000),
    })

    if (jinaResponse.ok) {
      const reply = await readTextCapped(jinaResponse, MAX_READER_BYTES)
      // Cut short, the JSON cannot be parsed; the page is read directly instead.
      if (reply.truncated) throw new Error('Jina reply too large')
      const jinaData = JSON.parse(reply.text)
      const payload = jinaData.data || jinaData
      const rawContent = (payload.content || '').trim()

      if (rawContent.length > 100) {
        const cleanedContent = cleanJinaMarkdown(rawContent)
        const title = payload.title?.trim() || validUrl
        const description = payload.description?.trim() || ''

        // Prepend overview if available and not already in text
        let fullText = cleanedContent
        if (description && !cleanedContent.includes(description)) {
          fullText = `**Overview:** ${description}\n\n${cleanedContent}`
        }

        const words = fullText.split(/\s+/).filter(Boolean)
        if (words.length >= 30) {
          return {
            title,
            content: fullText.slice(0, 50000),
            wordCount: words.length,
          }
        }
      }
    }
  } catch (jinaErr) {
    console.warn(`Jina reader proxy failed or timed out for ${validUrl}:`, jinaErr)
  }
  return null
}

export type ScrapeDeps = {
  readJina: (validUrl: string) => Promise<ScrapedContent | null>
  readDirect: (validUrl: string) => Promise<ScrapedContent | null>
}

async function readDirectDefault(validUrl: string): Promise<ScrapedContent | null> {
  try {
    const response = await safeFetch(validUrl, {
      headers: BROWSER_HEADERS,
      signal: AbortSignal.timeout(10000)
    })

    if (response.ok) {
      const { text: html } = await readTextCapped(response, MAX_HTML_BYTES)
      return readHtml(html, response.url || validUrl)
    }
    await response.body?.cancel().catch(() => {})
  } catch (directErr) {
    console.warn(`Direct fetch failed for ${validUrl}:`, directErr)
  }
  return null
}

/**
 * Scrapes a URL using Jina Reader first (for JS-rendered pages), falling back
 * to direct HTTP fetch whenever Jina fails OR returns an error/placeholder
 * page (such as a Cloudflare challenge or login prompt against Jina's proxy).
 */
export async function scrapeWithDeps(
  validUrl: string,
  deps: ScrapeDeps
): Promise<ScrapedContent> {
  const viaJina = await deps.readJina(validUrl)
  if (viaJina && !looksLikePlaceholderPage(viaJina.title, viaJina.content)) {
    return viaJina
  }

  const viaDirect = await deps.readDirect(validUrl)
  if (viaDirect && !looksLikePlaceholderPage(viaDirect.title, viaDirect.content)) {
    return viaDirect
  }

  if (viaDirect) return viaDirect
  if (viaJina) return viaJina

  throw new Error(
    'Unable to extract content from this URL. Please copy and paste the text directly into the "Paste text" tab.'
  )
}

async function scrapeUncached(validUrl: string): Promise<ScrapedContent> {
  return scrapeWithDeps(validUrl, {
    readJina: readWithJina,
    readDirect: readDirectDefault
  })
}

export type ScrapedArticle = ScrapedContent & {
  /** Where the page ended up after redirects. */
  url: string
  /** The address the page names as its own (rel=canonical or og:url). */
  canonicalUrl: string | null
  siteName: string | null
  author: string | null
  publishedAt: Date | null
}

/** A page that could not be read; `permanent` when trying again will not help. */
export class ArticleFetchError extends Error {
  constructor(
    message: string,
    readonly permanent: boolean
  ) {
    super(message)
    this.name = 'ArticleFetchError'
  }
}

/** Where an article's own text usually is, best first. */
const ARTICLE_BODY = [
  '[itemprop="articleBody"]',
  'article',
  'main',
  '[role="main"]',
  '.post-content',
  '.entry-content',
  '.article-body',
  '.article-content'
]
/** The page around an article: menus, footers, sidebars, forms. */
const PAGE_FURNITURE =
  'nav, header, footer, aside, form, [role="navigation"], [role="contentinfo"], [role="complementary"]'
const ARTICLE_BODY_MIN_WORDS = 80

const countWords = (text: string) => text.split(/\s+/).filter(Boolean).length

function absoluteHttpUrl(value: string | null | undefined, base: string) {
  if (!value) return null
  try {
    const url = new URL(value.trim(), base)
    return url.protocol === 'http:' || url.protocol === 'https:'
      ? url.toString()
      : null
  } catch {
    return null
  }
}

/** A date a page gives for itself, when it is plausible: after 1995, not in the future. */
function pageDate(value: string | null | undefined): Date | null {
  if (!value) return null
  const time = new Date(value.trim()).getTime()
  if (
    Number.isNaN(time) ||
    time < Date.UTC(1995, 0, 1) ||
    time > Date.now() + 24 * 60 * 60 * 1000
  ) {
    return null
  }
  return new Date(time)
}

/** The first article facts in the page's JSON-LD blocks. */
function readJsonLd($: cheerio.CheerioAPI) {
  const facts: { datePublished?: string; author?: string; headline?: string } =
    {}
  const visit = (node: unknown): void => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) return node.forEach(visit)
    const item = node as Record<string, unknown>
    if (!facts.datePublished && typeof item.datePublished === 'string')
      facts.datePublished = item.datePublished
    if (!facts.headline && typeof item.headline === 'string')
      facts.headline = item.headline
    if (!facts.author && item.author) {
      const names = (Array.isArray(item.author) ? item.author : [item.author])
        .map(a => (typeof a === 'string' ? a : (a as { name?: unknown })?.name))
        .filter((n): n is string => typeof n === 'string' && n.trim() !== '')
      if (names.length > 0) facts.author = names.join(', ')
    }
    visit(item['@graph'])
  }
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      visit(JSON.parse($(el).text()))
    } catch {
      // A broken block says nothing.
    }
  })
  return facts
}

/**
 * An article page's text and what it says about itself, from its HTML. The
 * text is its article element's when that has enough words, otherwise the
 * whole page's without menus and footer. Null when there is too little.
 */
export function readArticleHtml(
  html: string,
  pageUrl: string
): Omit<ScrapedArticle, 'url'> | null {
  const $ = cheerio.load(html.slice(0, MAX_HTML_CHARS))
  const meta = (selector: string) =>
    $(selector).first().attr('content')?.trim() || null
  const ld = readJsonLd($)

  const title =
    meta('meta[property="og:title"]') ||
    meta('meta[name="twitter:title"]') ||
    ld.headline?.trim() ||
    $('title').first().text().trim() ||
    $('h1').first().text().trim() ||
    pageUrl
  const author =
    [
      meta('meta[name="author"]'),
      meta('meta[property="article:author"]'),
      ld.author?.trim()
    ].find(name => name && !/^https?:\/\//i.test(name)) ?? null
  const publishedAt = pageDate(
    meta('meta[property="article:published_time"]') ??
      meta('meta[name="date"]') ??
      meta('meta[itemprop="datePublished"]') ??
      ld.datePublished ??
      $('time[datetime]').first().attr('datetime')
  )
  const canonicalUrl =
    absoluteHttpUrl($('link[rel="canonical"]').attr('href'), pageUrl) ??
    absoluteHttpUrl(meta('meta[property="og:url"]'), pageUrl)
  const siteName = meta('meta[property="og:site_name"]')

  $(PAGE_FURNITURE).remove()
  const body = ARTICLE_BODY.map(selector => $(selector).first()).find(
    el => el.length > 0 && countWords(el.text()) >= ARTICLE_BODY_MIN_WORDS
  )
  const content = readableText(
    body ? cheerio.load(`<body>${$.html(body)}</body>`) : $
  )
  const wordCount = countWords(content)
  if (wordCount < 25) return null
  return {
    title,
    content: content.slice(0, 50000),
    wordCount,
    canonicalUrl,
    siteName,
    author,
    publishedAt
  }
}

/**
 * An article's text and facts, for the newsletter pipeline (src/lib/intel).
 * The page is read directly first, which gives its canonical address, date
 * and author; Jina Reader fills in when the site turns the request away,
 * builds the page in the browser, or gives too little text. Throws
 * ArticleFetchError, permanent when the page is gone, unsafe, not a web page
 * or unreadable both ways, and otherwise worth retrying later.
 */
export async function scrapeArticle(
  url: string,
  opts: { minWords: number; maxRedirects: number; timeoutMs: number }
): Promise<ScrapedArticle> {
  let direct: Omit<ScrapedArticle, 'url'> | null = null
  let finalUrl = url
  let failure: ArticleFetchError | null = null
  try {
    const response = await safeFetch(
      url,
      { headers: BROWSER_HEADERS, signal: AbortSignal.timeout(opts.timeoutMs) },
      opts.maxRedirects
    )
    finalUrl = response.url || url
    const type = response.headers.get('content-type') ?? ''
    if (GONE_STATUSES.has(response.status)) {
      await response.body?.cancel()
      throw new ArticleFetchError(
        `The page is gone (HTTP ${response.status}).`,
        true
      )
    }
    if (!response.ok) {
      await response.body?.cancel()
      const retryable =
        [408, 425, 429].includes(response.status) || response.status >= 500
      failure = new ArticleFetchError(
        `The site answered HTTP ${response.status}.`,
        !retryable
      )
    } else if (!/html/i.test(type)) {
      await response.body?.cancel()
      throw new ArticleFetchError(
        `Not a web page (${type.split(';')[0] || 'unknown type'}).`,
        true
      )
    } else {
      const { text: html } = await readTextCapped(response, MAX_HTML_BYTES)
      direct = readArticleHtml(html, finalUrl)
      if (direct && direct.wordCount >= opts.minWords) {
        return { ...direct, url: finalUrl }
      }
    }
  } catch (err) {
    if (err instanceof ArticleFetchError) throw err
    if (err instanceof UnsafeUrlError) {
      throw new ArticleFetchError(err.message, true)
    }
    failure = new ArticleFetchError(
      `Could not reach the page: ${err instanceof Error ? err.message : String(err)}`,
      false
    )
  }

  const viaReader = await readWithJina(finalUrl)
  if (viaReader && viaReader.wordCount >= opts.minWords) {
    return {
      title: direct?.title ?? viaReader.title,
      content: viaReader.content,
      wordCount: viaReader.wordCount,
      url: finalUrl,
      canonicalUrl: direct?.canonicalUrl ?? null,
      siteName: direct?.siteName ?? null,
      author: direct?.author ?? null,
      publishedAt: direct?.publishedAt ?? null
    }
  }
  throw (
    failure ??
    new ArticleFetchError(
      'Too little text to read: a paywall, a sign-in page or a teaser.',
      true
    )
  )
}
