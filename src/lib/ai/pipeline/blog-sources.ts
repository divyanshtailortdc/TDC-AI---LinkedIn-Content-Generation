import type { Idea } from '@/db/schema'
import { sourceSiteOf } from '@/lib/blogs/author-sources'
import { sentenceRanges } from '@/lib/blogs/citations'
import { countWords } from '@/lib/blogs/doc'
import { sourceQuotes, type BlogSource } from '@/lib/blogs/types'
import {
  rateSource,
  screenFindings,
  type SourceRating
} from '@/lib/research/source-credibility'
import type { Finding } from '@/lib/research/web-search'
import { normalizeUrlForCompare } from '@/lib/urls'
import type { GenerationContext } from '../context-blocks'
import type { KnowledgePassage } from '../embeddings'
import { accountTextOf } from './grounding-corpus'

/**
 * A blog's evidence pool, built from research findings, an idea's evidence
 * and knowledge-base passages. Pure: ./blog-evidence.ts gathers the inputs.
 */

export const MAX_WEB_SOURCES = 10
export const MAX_KNOWLEDGE_SOURCES = 8
/** Knowledge passages shorter than this, once cleaned, say nothing usable. */
export const MIN_KNOWLEDGE_WORDS = 25

/** A research finding, with where its quote was checked when the agent knows. */
export type BlogFinding = Finding & { verifiedOn?: 'page' | 'snippet' }

/**
 * A search result's title as a reference can show it: without the "..."
 * search engines add where they cut it, on one line.
 */
export function cleanSourceTitle(title: string): string {
  return title
    .replace(/\s+/g, ' ')
    .replace(/\s*(?:\.{3}|…)\s*$/, '')
    .trim()
}

/**
 * A source's title: the search result's, unless the search engine cut it
 * ("...") and the page's own title finishes it. A page title that does not
 * start like the search title (a press release's dateline, a site name) is
 * not used.
 */
export function pickSourceTitle(searchTitle: string, pageTitle?: string): string {
  const search = cleanSourceTitle(searchTitle)
  const page = cleanSourceTitle(pageTitle ?? '')
  if (!search) return page
  if (!page) return search
  const cut = /(?:\.{3}|…)\s*$/.test(searchTitle.trim())
  const words = (text: string) => text.toLowerCase().split(/\W+/).filter(Boolean)
  const head = words(search).slice(0, 4).join(' ')
  return cut && head && words(page).join(' ').startsWith(head) ? page : search
}

/**
 * Sources that are one page (found twice, or several quotes from it) made
 * one: its quotes in order, the best rating, and "read on the page" when
 * any of its quotes was.
 */
export function mergeWebSources(sources: BlogSource[]): BlogSource[] {
  const byPage = new Map<string, BlogSource>()
  const order: string[] = []
  for (const source of sources) {
    const key = source.url ? normalizeUrlForCompare(source.url) : `#${order.length}`
    const kept = byPage.get(key)
    if (!kept) {
      byPage.set(key, { ...source, quotes: sourceQuotes(source) })
      order.push(key)
      continue
    }
    const quotes = kept.quotes ?? []
    for (const quote of sourceQuotes(source)) {
      if (!quotes.some(q => q.trim() === quote.trim())) quotes.push(quote)
    }
    const better = (a?: SourceRating, b?: SourceRating) =>
      (b?.score ?? -1) > (a?.score ?? -1) ? b : a
    byPage.set(key, {
      ...kept,
      quotes,
      rating: better(kept.rating, source.rating),
      ...(!kept.publisher && source.publisher && { publisher: source.publisher }),
      ...(!kept.publishedAt &&
        source.publishedAt && { publishedAt: source.publishedAt }),
      ...((kept.verifiedOn === 'page' || source.verifiedOn === 'page') && {
        verifiedOn: 'page' as const
      }),
      // A page the author gave stays theirs when research found it too.
      ...((kept.fromAuthor || source.fromAuthor) && {
        fromAuthor:
          kept.fromAuthor === 'link' || source.fromAuthor === 'link'
            ? ('link' as const)
            : ('site' as const)
      })
    })
  }
  return order.map(key => byPage.get(key)!)
}

/**
 * Research findings worth writing from: pages written to rank and pages about
 * another market dropped (screenFindings), each rated, one source per page
 * with all its quotes, the best first, at most MAX_WEB_SOURCES. A page the
 * agent read is titled as the page titles itself. Pages on a website the
 * author named (`authorSites`) are never screened out and come first. Ids
 * are given by numberSources.
 */
export function webSourcesFrom(
  findings: BlogFinding[],
  options: {
    regionCode?: string
    regionName?: string
    ownHosts: string[]
    /** Titles of the pages the agent read, by URL. */
    pageTitles?: Record<string, string>
    /** Websites the author asked research to use (hosts). */
    authorSites?: string[]
  }
): BlogSource[] {
  const sites = options.authorSites ?? []
  const onAuthorSite = (finding: BlogFinding) => sourceSiteOf(finding.url, sites) !== null
  const { kept } = screenFindings(findings, {
    regionCode: options.regionCode,
    regionName: options.regionName
  })
  const screened = new Set<BlogFinding>(kept as BlogFinding[])
  const rated = findings
    .filter(finding => screened.has(finding) || onAuthorSite(finding))
    .map(finding => ({
      finding,
      rating: rateSource({
        url: finding.url,
        origin: 'web',
        ownHosts: options.ownHosts,
        regionCode: options.regionCode,
        publisher: finding.publisher,
        fromNewsSearch: finding.provider === 'serper_news'
      })
    }))
    .filter(({ finding, rating }) => rating.tier !== 'low' || onAuthorSite(finding))
    .map(({ finding, rating }) => ({
      id: '',
      origin: 'web' as const,
      title:
        pickSourceTitle(finding.title, options.pageTitles?.[finding.url]) ||
        finding.url,
      url: finding.url,
      ...(finding.publisher && { publisher: finding.publisher }),
      quote: finding.snippet,
      ...(finding.verifiedOn && { verifiedOn: finding.verifiedOn }),
      ...(finding.publishedAt && { publishedAt: finding.publishedAt }),
      rating,
      ...(onAuthorSite(finding) && { fromAuthor: 'site' as const }),
      cited: false
    }))
  return mergeWebSources(rated)
    .sort(
      (a, b) =>
        Number(Boolean(b.fromAuthor)) - Number(Boolean(a.fromAuthor)) ||
        (b.rating?.score ?? 0) - (a.rating?.score ?? 0)
    )
    .slice(0, MAX_WEB_SOURCES)
}

/** Passages taken from one of the author's reference links, at most. */
export const MAX_AUTHOR_PASSAGES = 5
/** A passage of a reference link grows to about this many characters. */
const AUTHOR_PASSAGE_CHARS = 700
/** Shorter passages are joined with the next line. */
const AUTHOR_PASSAGE_MIN_CHARS = 250
/** A line shorter than this is a heading, a caption or a button. */
const MIN_LINE_WORDS = 6

const COMMON_WORDS = new Set(
  'a an and are as at be but by can do for from has have how in into is it its more most not of on or our than that the their them they this to was we what when which who why will with without you your'.split(
    ' '
  )
)

/** The words a passage is matched on: lowercase, no common words, a plural's "s" off. */
function matchWords(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter(word => word.length > 2 && !COMMON_WORDS.has(word))
    .map(word => (word.length > 4 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word))
}

/** A long paragraph cut into runs of whole sentences of at most `max` characters. */
function sentenceChunks(text: string, max: number): string[] {
  const chunks: string[] = []
  let current = ''
  for (const [from, to] of sentenceRanges(text)) {
    const sentence = text.slice(from, to)
    if (current && current.length + sentence.length + 1 > max) {
      chunks.push(current)
      current = ''
    }
    current = current ? `${current} ${sentence}` : sentence
  }
  if (current) chunks.push(current)
  return chunks
}

/**
 * The passages of a page the author gave that bear on the piece: the page
 * cleaned of menus and link lists, cut into passages of whole lines (a long
 * paragraph into whole sentences), each scored by the topic's and keywords'
 * words it holds, with a figure counting extra (a figure is what a citation
 * needs most). The best `max` in page order; the page's opening when none
 * names the topic. Every word is the page's own.
 */
export function relevantPassages(
  text: string,
  terms: string[],
  max: number = MAX_AUTHOR_PASSAGES
): string[] {
  const lines = cleanKnowledgePassage(text)
    .split('\n')
    .filter(line => countWords(line) >= MIN_LINE_WORDS)
  const passages: string[] = []
  let current = ''
  for (const line of lines) {
    if (line.length > AUTHOR_PASSAGE_CHARS) {
      if (current) passages.push(current)
      current = ''
      passages.push(...sentenceChunks(line, AUTHOR_PASSAGE_CHARS))
      continue
    }
    if (current && current.length + line.length + 1 > AUTHOR_PASSAGE_CHARS) {
      passages.push(current)
      current = ''
    }
    current = current ? `${current}\n${line}` : line
    if (current.length >= AUTHOR_PASSAGE_MIN_CHARS) {
      passages.push(current)
      current = ''
    }
  }
  if (current) passages.push(current)
  if (passages.length === 0) return []

  const wanted = new Set(terms.flatMap(matchWords))
  const scored = passages.map((passage, index) => {
    const words = new Set(matchWords(passage))
    let hits = 0
    for (const word of wanted) if (words.has(word)) hits++
    const figure = /\d/.test(passage) ? 0.5 : 0
    return { passage, index, score: hits > 0 ? hits + figure : 0 }
  })
  const matching = scored.filter(p => p.score > 0)
  const chosen =
    matching.length > 0
      ? matching.sort((a, b) => b.score - a.score || a.index - b.index).slice(0, max)
      : scored.slice(0, Math.min(3, max))
  return chosen.sort((a, b) => a.index - b.index).map(p => p.passage)
}

/**
 * A page the author gave as a reference, as a source: its passages that bear
 * on the piece (relevantPassages) as its quotes, read on the page, rated
 * like any web page but never dropped for its rating. Null when the page
 * has no passage of text.
 */
export function authorLinkSource(input: {
  url: string
  title: string
  text: string
  terms: string[]
  siteName?: string | null
  publishedAt?: Date | null
  ownHosts: string[]
  regionCode?: string
}): BlogSource | null {
  const quotes = relevantPassages(input.text, input.terms)
  if (quotes.length === 0) return null
  const publishedAt =
    input.publishedAt && !Number.isNaN(input.publishedAt.getTime())
      ? input.publishedAt.toISOString().slice(0, 10)
      : null
  return {
    id: '',
    origin: 'web',
    title: cleanSourceTitle(input.title) || input.url,
    url: input.url,
    ...(input.siteName?.trim() && { publisher: input.siteName.trim() }),
    quote: quotes[0]!,
    quotes,
    verifiedOn: 'page',
    ...(publishedAt && { publishedAt }),
    rating: rateSource({
      url: input.url,
      origin: 'web',
      ownHosts: input.ownHosts,
      regionCode: input.regionCode
    }),
    fromAuthor: 'link',
    cited: false
  }
}

const normalizeForSearch = (text: string) =>
  text.toLowerCase().replace(/\s+/g, ' ').trim()

/** Pages fetched at most, to confirm what was seen only in search snippets. */
export const MAX_PAGE_CONFIRMATIONS = 14

/**
 * Web and idea sources seen only in a search snippet, checked on the page itself: a
 * source is marked read on the page when every one of its quotes is there,
 * and the page's text is kept (by URL, in `pageTexts`) so its quotes can be
 * given their context. Pages that cannot be fetched stay as they were.
 * `fetchText` returns the page's text, or null.
 */
export async function confirmSnippetSources(
  sources: BlogSource[],
  fetchText: (url: string) => Promise<string | null>,
  options: { max?: number } = {}
): Promise<{ sources: BlogSource[]; pageTexts: Record<string, string> }> {
  const toCheck = sources
    .filter(
      source => source.origin !== 'knowledge' && source.url && source.verifiedOn === 'snippet'
    )
    .slice(0, options.max ?? MAX_PAGE_CONFIRMATIONS)
  const confirmed = new Set<BlogSource>()
  const pageTexts: Record<string, string> = {}
  // Two sources on one page (a research finding and the idea's evidence)
  // read it once.
  const reads = new Map<string, Promise<string | null>>()
  const read = (url: string) => {
    let text = reads.get(url)
    if (!text) {
      text = fetchText(url).catch(() => null)
      reads.set(url, text)
    }
    return text
  }
  await Promise.all(
    toCheck.map(async source => {
      const text = await read(source.url!)
      if (!text) return
      const page = normalizeForSearch(text)
      if (sourceQuotes(source).every(quote => page.includes(normalizeForSearch(quote)))) {
        confirmed.add(source)
        pageTexts[source.url!] = text
      }
    })
  )
  return {
    sources: sources.map(source =>
      confirmed.has(source) ? { ...source, verifiedOn: 'page' as const } : source
    ),
    pageTexts
  }
}

/**
 * Sources a piece may rely on: a web page whose words were seen only in a
 * search snippet is left out. A snippet is the search engine's cut of a page,
 * often stale, out of context or cut mid-sentence; a piece that leaned on
 * one either stated it as fact or filled the text with "according to a
 * search snippet". `dropped` names what was left out, for the author.
 */
export function readSourcesOnly(sources: BlogSource[]): {
  kept: BlogSource[]
  dropped: BlogSource[]
} {
  const kept: BlogSource[] = []
  const dropped: BlogSource[] = []
  for (const source of sources) {
    if (source.origin !== 'knowledge' && source.verifiedOn === 'snippet') dropped.push(source)
    else kept.push(source)
  }
  return { kept, dropped }
}

/** A quote with its context grows to at most this many characters. */
export const QUOTE_CONTEXT_CHARS = 900

/**
 * A quote with the whole sentences around it on its page, so the writer
 * reads a finding with what it measured and what the page says next,
 * instead of a fragment it then has to apologise for ("the quotation is cut
 * off"). Every word is still the page's own. The quote itself when it is not
 * on the page, or already long.
 */
export function quoteInContext(
  pageText: string,
  quote: string,
  maxChars: number = QUOTE_CONTEXT_CHARS
): string {
  const wanted = quote.replace(/\s+/g, ' ').trim()
  if (!wanted || wanted.length >= maxChars) return quote
  const page = pageText.replace(/\s+/g, ' ')
  // Lower-casing keeps the length of the Latin text pages are; check it.
  const lowered = page.toLowerCase()
  if (lowered.length !== page.length) return quote
  const at = lowered.indexOf(wanted.toLowerCase())
  if (at < 0) return quote
  const ranges = sentenceRanges(page)
  const end = at + wanted.length
  let first = ranges.findIndex(([, to]) => to > at)
  let last = ranges.findIndex(([, to]) => to >= end)
  if (first < 0 || last < 0) return quote
  const span = () => ranges[last]![1] - ranges[first]![0]
  // The sentences the quote is in; a sentence too long to show is not added.
  if (span() > maxChars) return quote
  // Then the sentences around it, the next one first, while they fit.
  for (;;) {
    const canNext = last + 1 < ranges.length && ranges[last + 1]![1] - ranges[first]![0] <= maxChars
    if (canNext) last++
    const canPrevious = first > 0 && ranges[last]![1] - ranges[first - 1]![0] <= maxChars
    if (canPrevious) first--
    if (!canNext && !canPrevious) break
  }
  return page.slice(ranges[first]![0], ranges[last]![1]).trim() || quote
}

/**
 * Web sources whose pages were read, each quote given its context on the
 * page; quotes that overlap once widened are kept once.
 */
export function withPageContext(
  sources: BlogSource[],
  pageTexts: Record<string, string>
): BlogSource[] {
  return sources.map(source => {
    const text = source.url ? pageTexts[source.url] : undefined
    if (source.origin === 'knowledge' || source.verifiedOn !== 'page' || !text) return source
    const quotes: string[] = []
    for (const quote of sourceQuotes(source)) {
      const wide = quoteInContext(text, quote)
      const key = normalizeForSearch(wide)
      if (quotes.some(kept => normalizeForSearch(kept).includes(key))) continue
      // A wider quote replaces the ones it holds.
      for (let i = quotes.length - 1; i >= 0; i--) {
        if (key.includes(normalizeForSearch(quotes[i]!))) quotes.splice(i, 1)
      }
      quotes.push(wide)
    }
    return { ...source, quote: quotes[0] ?? source.quote, quotes }
  })
}

/** The idea's evidence that names a page, as sources. */
export function ideaSourcesFrom(
  idea: Pick<Idea, 'supportingEvidence'> | null
): BlogSource[] {
  return (idea?.supportingEvidence ?? []).flatMap(evidence => {
    const url = evidence.sourceUrl?.trim()
    if (!url) return []
    return [
      {
        id: '',
        origin: 'idea' as const,
        title: evidence.sourceTitle?.trim() || url,
        url,
        ...(evidence.publisher && { publisher: evidence.publisher }),
        quote: (evidence.quote || evidence.claim).trim(),
        ...(evidence.publishedAt && { publishedAt: evidence.publishedAt }),
        ...(evidence.credibility && { rating: evidence.credibility }),
        cited: false
      }
    ]
  })
}

const MARKDOWN_LINK = /\[([^\]\n]*)\]\((?:[^()\s]|\([^()\s]*\))*\)/g
/** Four or more single letters spaced apart: a heading styled "O n e S e t". */
const SPACED_LETTERS = /(?<![\p{L}\p{N}])(?:\p{L}[ \t]){3,}\p{L}(?![\p{L}\p{N}])/gu

/** A line that is mostly links: a menu, a footer, a list of pages. */
function isLinkLine(line: string): boolean {
  const links = [...line.matchAll(MARKDOWN_LINK)]
  if (links.length === 0) return false
  const labels = links.reduce((sum, match) => sum + match[1]!.trim().length, 0)
  const rest = line
    .replace(MARKDOWN_LINK, '')
    .replace(/[*•|·>#-]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!rest) return true
  return links.length >= 3 && labels / (labels + rest.length) >= 0.3
}

/**
 * A knowledge passage as the writer should read it: without the page's
 * menus, footers, images and link lists, letter-spaced display headings or
 * heading marks; links kept as their words only.
 */
export function cleanKnowledgePassage(text: string): string {
  return text
    .split(/\n/)
    .map(line => line.replace(/!\[[^\]]*\]\([^)]*\)/g, ''))
    .filter(line => !isLinkLine(line))
    .map(line =>
      line
        .replace(MARKDOWN_LINK, (_, label: string) => label)
        .replace(SPACED_LETTERS, '')
        .replace(/^\s*(?:#{1,6}|[*•-])\s+/, '')
        .replace(/\s+/g, ' ')
        .replace(/^[\s,.;:]+(?=\S)/, '')
        .trim()
    )
    .filter(line => /[\p{L}\p{N}]/u.test(line))
    .join('\n')
}

/**
 * Knowledge-base passages as sources, one per document (its passages as the
 * source's quotes), cleaned, and titled by their document. A passage that is
 * only navigation is left out. `ownPage` says whether the document is the
 * company's own page or a third party's page about it (a directory listing
 * is the vendor's own claim, not independent proof).
 */
export function knowledgeSourcesFrom(
  passages: KnowledgePassage[],
  docs: Array<{ id: string; title: string; sourceUrl: string | null }>,
  ownHosts: string[] = []
): BlogSource[] {
  const own = new Set(ownHosts.map(host => host.toLowerCase().replace(/^www\./, '')))
  const isOwn = (url: string) => {
    try {
      return own.has(new URL(url).hostname.toLowerCase().replace(/^www\./, ''))
    } catch {
      return false
    }
  }
  const byDoc = new Map<string, BlogSource>()
  for (const passage of passages) {
    const quote = cleanKnowledgePassage(passage.content)
    if (countWords(quote) < MIN_KNOWLEDGE_WORDS) continue
    const kept = byDoc.get(passage.documentId)
    if (kept) {
      kept.quotes = [...(kept.quotes ?? []), quote]
      continue
    }
    if (byDoc.size >= MAX_KNOWLEDGE_SOURCES) continue
    const doc = docs.find(d => d.id === passage.documentId)
    const url = doc?.sourceUrl ?? null
    byDoc.set(passage.documentId, {
      id: '',
      origin: 'knowledge',
      title: doc?.title || 'Knowledge base',
      url,
      quote,
      quotes: [quote],
      ...(url && { ownPage: isOwn(url) }),
      cited: false
    })
  }
  return [...byDoc.values()]
}

/**
 * The pool, numbered: the author's reference links, web then idea sources
 * S1, S2…, knowledge K1, K2…. A page found twice (by research and in the
 * idea, or given by the author too) is kept once.
 */
export function numberSources(
  web: BlogSource[],
  idea: BlogSource[],
  knowledge: BlogSource[],
  author: BlogSource[] = []
): BlogSource[] {
  // A page found by research and named in the idea is one source with both quotes.
  const external = mergeWebSources([...author, ...web, ...idea])
  return [
    ...external.map((source, i) => ({
      ...source,
      id: `S${i + 1}`,
      cited: false
    })),
    ...knowledge.map((source, i) => ({
      ...source,
      id: `K${i + 1}`,
      cited: false
    }))
  ]
}

/** Everything a figure in the blog may come from: the author's details and the pool. */
export function figureSourcesText(
  ctx: GenerationContext,
  sources: BlogSource[],
  /** The author's own words in the brief (instructions, reader note): theirs to state. */
  authorTexts: string[] = []
): string {
  return [
    accountTextOf(ctx),
    ...authorTexts.filter(Boolean),
    ...sources.map(
      source => `${source.title}\n${sourceQuotes(source).join('\n')}`
    )
  ].join('\n')
}

/** Other people's words the blog must not lift: web and idea quotes. */
export function thirdPartyTexts(sources: BlogSource[]): string[] {
  return sources
    .filter(source => source.origin !== 'knowledge')
    .flatMap(sourceQuotes)
    .filter(Boolean)
}
