import 'server-only'

import type { Idea } from '@/db/schema'
import type { BlogBrief, BlogKind, BlogSource } from '@/lib/blogs/types'
import { ownHosts } from '@/lib/research/source-credibility'
import { isWebSearchConfigured } from '@/lib/research/web-search'
import { ArticleFetchError, looksLikePlaceholderPage, scrapeArticle, scrapeUrl } from '@/lib/scraper'
import { ResearchAgentError, runResearchAgent } from '../agents/research'
import {
  blogFreshnessDays,
  blogResearchInstructions,
  buildBlogResearchPrompt,
  limitsWithSites,
  researchLimitsFor
} from '../agents/research/blog-prompt'
import type { GenerationContext } from '../context-blocks'
import { retrieveKnowledgePassages } from '../embeddings'
import { inferRegion } from '../region'
import { addUsage, EMPTY_USAGE, type CallUsage } from '../usage'
import {
  authorLinkSource,
  confirmSnippetSources,
  ideaSourcesFrom,
  knowledgeSourcesFrom,
  MAX_KNOWLEDGE_SOURCES,
  numberSources,
  readSourcesOnly,
  webSourcesFrom,
  withPageContext
} from './blog-sources'

/** Research may take this long; planning and writing follow inside the 300 s limit. */
export const BLOG_RESEARCH_TIMEOUT_MS = 100_000
/** Confirming snippet-only sources on their pages, all at once. */
const CONFIRM_TIMEOUT_MS = 10_000

/** A page's text for confirming a quote, or null when it cannot be read in time. */
async function pageText(url: string): Promise<string | null> {
  const page = await Promise.race([
    scrapeUrl(url),
    new Promise<null>(resolve => setTimeout(() => resolve(null), CONFIRM_TIMEOUT_MS))
  ]).catch(() => null)
  return page?.content ?? null
}

export const NO_SEARCH_KEY_NOTE =
  'Web research is not set up (no search key), so this was written without web sources.'
export const RESEARCH_FAILED_NOTE =
  'Web research failed, so this was written without web sources.'

/** What the author is told about sources left out because their pages could not be read. */
export function unreadSourcesNote(dropped: BlogSource[]): string {
  const names = dropped
    .slice(0, 3)
    .map(source => source.publisher || hostOf(source.url) || source.title)
  const more = dropped.length > 3 ? ` and ${dropped.length - 3} more` : ''
  return `Left out ${dropped.length} search result${dropped.length === 1 ? '' : 's'} whose page${dropped.length === 1 ? '' : 's'} could not be read (${names.join(', ')}${more}): nothing in the piece rests on a search snippet.`
}

function hostOf(url: string | null | undefined): string {
  if (!url) return ''
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

/** Each of the author's reference links is read within this long. */
const AUTHOR_LINK_TIMEOUT_MS = 25_000

/** A reference link that could not be used, and why, in the author's words. */
export type UnreadLink = { url: string; reason: string }

/** What the author is told about reference links that could not be used. */
export function unreadLinksNote(unread: UnreadLink[]): string {
  const listed = unread
    .slice(0, 3)
    .map(link => `${hostOf(link.url) || link.url}: ${link.reason}`)
  const more = unread.length > 3 ? `; and ${unread.length - 3} more` : ''
  const one = unread.length === 1
  return `${one ? 'One of your reference links' : `${unread.length} of your reference links`} could not be used (${listed.join('; ')}${more}). Nothing in the piece comes from ${one ? 'it' : 'them'}: add a page that can be read, or put the facts you need in the instructions.`
}

/** Why a reference link could not be read, said plainly. */
function unreadReason(err: unknown): string {
  if (err instanceof ArticleFetchError) {
    const said = err.message
      .replace(/\.$/, '')
      .replace(/^The site answered HTTP (40[13])$/, 'the site refused it (HTTP $1)')
    return said.charAt(0).toLowerCase() + said.slice(1)
  }
  if (err instanceof Error && err.name === 'TimeoutError') return 'it took too long to load'
  return 'it could not be opened'
}

/**
 * The author's reference links, each read (public pages only, as research
 * reads them) and made a source of its passages on the piece's subject
 * (authorLinkSource). Links that cannot be read, or hold no text, are named
 * in `unread`; reading never fails the generation.
 */
export async function readAuthorLinks(
  links: string[],
  input: {
    terms: string[]
    ownHosts: string[]
    regionCode?: string
  }
): Promise<{ sources: BlogSource[]; unread: UnreadLink[] }> {
  const read = await Promise.all(
    links.map(async (url): Promise<BlogSource | UnreadLink> => {
      try {
        const page = await scrapeArticle(url, {
          minWords: 40,
          maxRedirects: 4,
          timeoutMs: AUTHOR_LINK_TIMEOUT_MS
        })
        if (looksLikePlaceholderPage(page.title, page.content)) {
          return { url, reason: 'the site showed a bot check instead of the page' }
        }
        const source = authorLinkSource({
          url,
          title: page.title,
          text: page.content,
          terms: input.terms,
          siteName: page.siteName,
          publishedAt: page.publishedAt,
          ownHosts: input.ownHosts,
          regionCode: input.regionCode
        })
        return source ?? { url, reason: 'the page has no text to quote' }
      } catch (err) {
        return { url, reason: unreadReason(err) }
      }
    })
  )
  return {
    sources: read.filter((item): item is BlogSource => 'origin' in item),
    unread: read.filter((item): item is UnreadLink => !('origin' in item))
  }
}

/** The words the author's pages are searched for: the topic and its keywords. */
const termsOf = (brief: BlogBrief) => [
  brief.topic,
  brief.primaryKeyword,
  ...brief.secondaryKeywords
]

/**
 * A regeneration's sources when only the author's reference links changed:
 * the saved pool without the links it had, the brief's links read again, and
 * the whole numbered anew (the text is written again, so ids may move).
 */
export async function refreshAuthorLinks(
  ctx: GenerationContext,
  input: { brief: BlogBrief; saved: BlogSource[] }
): Promise<{ sources: BlogSource[]; notes: string[] }> {
  const hosts = ownHosts([ctx.account.websiteUrl, ...ctx.offerings.map(o => o.url)])
  const { sources: author, unread } = await readAuthorLinks(input.brief.referenceLinks ?? [], {
    terms: termsOf(input.brief),
    ownHosts: hosts,
    regionCode: inferRegion(ctx)?.code
  })
  const kept = input.saved.filter(source => source.fromAuthor !== 'link')
  return {
    sources: numberSources(
      kept.filter(source => source.origin === 'web'),
      kept.filter(source => source.origin === 'idea'),
      kept.filter(source => source.origin === 'knowledge'),
      author
    ),
    notes: unread.length > 0 ? [unreadLinksNote(unread)] : []
  }
}

/**
 * The evidence a blog is written from: web research on its topic (when
 * asked for and set up), the identity's knowledge passages closest to it
 * (when asked for), and the evidence of the idea it came from. A research
 * failure is not fatal: the blog is written without web sources and a note
 * says so. `usage` is what the research cost.
 */
export async function gatherBlogSources(
  ctx: GenerationContext,
  input: {
    brief: BlogBrief
    idea: Idea | null
    onStage: (stage: 'research' | 'knowledge') => Promise<unknown>
    /** Absent: a blog post's research depth. */
    kind?: BlogKind
    abortSignal?: AbortSignal
  }
): Promise<{ sources: BlogSource[]; usage: CallUsage; notes: string[] }> {
  const { brief } = input
  const limits = researchLimitsFor(input.kind ?? 'blog')
  let usage: CallUsage = EMPTY_USAGE
  const notes: string[] = []

  const hosts = ownHosts([
    ctx.account.websiteUrl,
    ...ctx.offerings.map(o => o.url)
  ])
  const region = inferRegion(ctx)
  // The author's reference links are read whatever the research setting,
  // while research runs.
  const referenceLinks = brief.referenceLinks ?? []
  const authorJob = referenceLinks.length
    ? readAuthorLinks(referenceLinks, {
        terms: termsOf(brief),
        ownHosts: hosts,
        regionCode: region?.code
      })
    : Promise.resolve({ sources: [] as BlogSource[], unread: [] as UnreadLink[] })
  // The author's knowledge base needs nothing from research, so its passages
  // are found while research runs. Awaited where they are used: a failure
  // still fails the step there, and goes unhandled nowhere meanwhile.
  const knowledgeJob =
    brief.knowledge && ctx.knowledgeDocs.length > 0
      ? retrieveKnowledgePassages(ctx, ctx.knowledgeDocs, {
          queries: [brief.topic, brief.primaryKeyword, ...brief.secondaryKeywords],
          // More passages than sources: cleaning drops menus, and one
          // document's passages become one source.
          limit: MAX_KNOWLEDGE_SOURCES * 2,
          purpose: 'blog'
        })
      : null
  knowledgeJob?.catch(() => {})
  // Websites to search first only mean something to web research.
  const sourceSites = brief.research ? (brief.sourceSites ?? []) : []
  const researchLimits = limitsWithSites(limits, sourceSites.length)
  let web: BlogSource[] = []
  // The text of each page research read, by URL.
  let pageTexts: Record<string, string> = {}
  // Whether web research ran and returned (its findings may still be none).
  let researched = false
  // Without research, the research stage is the reading of the author's links.
  if (referenceLinks.length > 0 && !brief.research) await input.onStage('research')
  if (brief.research) {
    if (!isWebSearchConfigured) {
      notes.push(NO_SEARCH_KEY_NOTE)
    } else {
      await input.onStage('research')
      try {
        const result = await runResearchAgent(ctx, {
          instructions: blogResearchInstructions(researchLimits),
          prompt: buildBlogResearchPrompt(ctx, {
            topic: brief.topic,
            primaryKeyword: brief.primaryKeyword,
            secondaryKeywords: brief.secondaryKeywords,
            style: brief.style,
            freshnessDays: blogFreshnessDays(brief.style),
            kind: input.kind,
            sourceSites,
            referenceLinks
          }),
          timeoutMs: BLOG_RESEARCH_TIMEOUT_MS,
          abortSignal: input.abortSignal,
          freshnessDays: blogFreshnessDays(brief.style),
          limits: researchLimits
        })
        usage = addUsage(usage, result.usage)
        web = webSourcesFrom(
          result.findings.map((finding, i) => ({
            ...finding,
            verifiedOn: result.pageVerified[i] ? 'page' : 'snippet'
          })),
          {
            regionCode: region?.code,
            regionName: region?.name,
            ownHosts: hosts,
            pageTitles: result.pageTitles,
            authorSites: sourceSites
          }
        )
        pageTexts = result.pageTexts
        researched = true
      } catch (err) {
        if (err instanceof ResearchAgentError)
          usage = addUsage(usage, err.usage)
        if (input.abortSignal?.aborted) throw err
        console.warn('Blog research failed; writing without web sources:', err)
        notes.push(RESEARCH_FAILED_NOTE)
      }
    }
  }

  let knowledge: BlogSource[] = []
  if (knowledgeJob) {
    await input.onStage('knowledge')
    knowledge = knowledgeSourcesFrom(await knowledgeJob, ctx.knowledgeDocs, hosts)
  }

  // What was seen only in a search snippet (research's, and the idea's
  // evidence, which never says) is checked on its page; what still cannot be
  // read is left out, and every quote from a page read comes with its
  // context there.
  const ideaSources = ideaSourcesFrom(input.idea).map(source => ({
    ...source,
    verifiedOn: 'snippet' as const
  }))
  let external: BlogSource[] = [...web, ...ideaSources]
  if (external.length > 0) {
    const confirmed = await confirmSnippetSources(external, async url =>
      pageTexts[url] ?? pageText(url)
    )
    const { kept, dropped } = readSourcesOnly(confirmed.sources)
    if (dropped.length > 0) notes.push(unreadSourcesNote(dropped))
    external = withPageContext(kept, { ...pageTexts, ...confirmed.pageTexts })
  }

  const author = await authorJob
  if (author.unread.length > 0) notes.push(unreadLinksNote(author.unread))
  if (
    researched &&
    sourceSites.length > 0 &&
    !external.some(source => source.fromAuthor === 'site')
  ) {
    notes.push(
      `Web research found nothing it could use on ${sourceSites.join(', ')}, so the piece draws on other sources.`
    )
  }

  return {
    sources: numberSources(
      external.filter(source => source.origin === 'web'),
      external.filter(source => source.origin === 'idea'),
      knowledge,
      author.sources
    ),
    usage,
    notes
  }
}
