import { readTextCapped, safeFetch, UnsafeUrlError } from '../../safe-url'
import { BROWSER_HEADERS, MAX_HTML_BYTES, readWithJina } from '../../scraper'
import { readMainContent, type MainContent } from './main-content'

/**
 * Reading one page for the knowledge base (docs/KNOWLEDGE_BASE_RAG.md §5.2):
 * a direct, conditional GET first (a 304 ends the work), Jina Reader only
 * when the HTML has almost no text (a page built in the browser), and the
 * outcome sorted into what the pass does with it.
 *
 * The fetcher is injectable: production uses safeFetch (public hosts only,
 * every redirect re-checked), tests a local fixture server.
 */

export type Fetcher = (url: string, init: RequestInit) => Promise<Response>

export const webFetcher: Fetcher = (url, init) => safeFetch(url, init)

export type JinaReader = (
  url: string
) => Promise<{ title: string; content: string; wordCount: number } | null>

const PAGE_TIMEOUT_MS = 15_000
/** Below this many words of main text, the page is probably built in the browser. */
const THIN_PAGE_WORDS = 80

export type PageFetchResult =
  | { kind: 'not_modified'; etag: string | null; lastModified: string | null }
  | { kind: 'gone'; status: number }
  | { kind: 'excluded'; reason: string }
  | { kind: 'error'; message: string; status?: number }
  | {
      kind: 'ok'
      /** Where the page was read after redirects. */
      finalUrl: string
      content: MainContent
      etag: string | null
      lastModified: string | null
      via: 'direct' | 'jina'
    }

export async function fetchText(
  fetcher: Fetcher,
  url: string,
  options: {
    headers?: Record<string, string>
    timeoutMs?: number
    maxBytes?: number
  } = {}
): Promise<{ status: number; url: string; headers: Headers; text: string }> {
  const response = await fetcher(url, {
    headers: { ...BROWSER_HEADERS, ...options.headers },
    signal: AbortSignal.timeout(options.timeoutMs ?? PAGE_TIMEOUT_MS)
  })
  const ok = response.status >= 200 && response.status < 300
  const { text } = ok
    ? await readTextCapped(response, options.maxBytes ?? MAX_HTML_BYTES)
    : { text: '' }
  if (!ok) await response.body?.cancel().catch(() => {})
  return {
    status: response.status,
    url: response.url || url,
    headers: response.headers,
    text
  }
}

const errorText = (err: unknown) =>
  err instanceof Error
    ? err.name === 'TimeoutError' || err.name === 'AbortError'
      ? 'The page took too long to answer'
      : err.message.slice(0, 300)
    : String(err).slice(0, 300)

export async function fetchPage(
  url: string,
  options: {
    fetcher?: Fetcher
    etag?: string | null
    lastModified?: string | null
    /** Jina Reader for pages built in the browser; null to never use it. */
    readJina?: JinaReader | null
  } = {}
): Promise<PageFetchResult> {
  const fetcher = options.fetcher ?? webFetcher
  const headers: Record<string, string> = {}
  if (options.etag) headers['If-None-Match'] = options.etag
  if (options.lastModified) headers['If-Modified-Since'] = options.lastModified

  let response: Response
  try {
    response = await fetcher(url, {
      headers: { ...BROWSER_HEADERS, ...headers },
      signal: AbortSignal.timeout(PAGE_TIMEOUT_MS)
    })
  } catch (err) {
    if (err instanceof UnsafeUrlError)
      return { kind: 'excluded', reason: err.message }
    return { kind: 'error', message: errorText(err) }
  }
  const etag = response.headers.get('etag')
  const lastModified = response.headers.get('last-modified')
  if (response.status === 304) {
    await response.body?.cancel().catch(() => {})
    return {
      kind: 'not_modified',
      etag: etag ?? options.etag ?? null,
      lastModified: lastModified ?? options.lastModified ?? null
    }
  }
  if (response.status === 404 || response.status === 410) {
    await response.body?.cancel().catch(() => {})
    return { kind: 'gone', status: response.status }
  }
  if (response.status < 200 || response.status >= 300) {
    await response.body?.cancel().catch(() => {})
    return {
      kind: 'error',
      status: response.status,
      message:
        response.status === 401 || response.status === 403
          ? `The site refused the request (${response.status})`
          : response.status === 429
            ? 'The site asked us to slow down (429)'
            : `The site answered ${response.status}`
    }
  }
  const type = (response.headers.get('content-type') ?? '').toLowerCase()
  if (type && !/text\/html|application\/xhtml|text\/plain/.test(type)) {
    await response.body?.cancel().catch(() => {})
    return {
      kind: 'excluded',
      reason: `Not a web page (${type.split(';')[0]})`
    }
  }
  if (/\bnoindex\b/i.test(response.headers.get('x-robots-tag') ?? '')) {
    await response.body?.cancel().catch(() => {})
    return {
      kind: 'excluded',
      reason: 'The page asks not to be indexed (noindex)'
    }
  }

  let html: string
  try {
    html = (await readTextCapped(response, MAX_HTML_BYTES)).text
  } catch (err) {
    return { kind: 'error', message: errorText(err) }
  }
  const finalUrl = response.url || url
  const content = readMainContent(html, finalUrl)
  if (content.noindex)
    return {
      kind: 'excluded',
      reason: 'The page asks not to be indexed (noindex)'
    }

  let via: 'direct' | 'jina' = 'direct'
  const readJina =
    options.readJina === undefined ? readWithJina : options.readJina
  if (content.wordCount < THIN_PAGE_WORDS && readJina) {
    const read = await readJina(finalUrl).catch(() => null)
    if (read && read.wordCount > content.wordCount) {
      content.markdown = read.content
      content.wordCount = read.wordCount
      if (!content.title || content.title === finalUrl)
        content.title = read.title
      via = 'jina'
    }
  }
  return { kind: 'ok', finalUrl, content, etag, lastModified, via }
}
