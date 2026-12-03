import assert from 'node:assert'
import { describe, it } from 'node:test'
import {
  BLOG_RESEARCH_LIMITS,
  buildBlogResearchPrompt,
  limitsWithSites,
  renderAuthorSourcesForResearch
} from '../src/lib/ai/agents/research/blog-prompt'
import { unreadLinksNote } from '../src/lib/ai/pipeline/blog-evidence'
import {
  authorLinkSource,
  numberSources,
  relevantPassages,
  webSourcesFrom
} from '../src/lib/ai/pipeline/blog-sources'
import { renderBlogSources } from '../src/lib/ai/skills/blog-drafting/prompt'
import {
  checkReferenceLink,
  checkSourceSite,
  normalizeReferenceLinks,
  normalizeSourceSites,
  sameEntries,
  sourceSiteOf
} from '../src/lib/blogs/author-sources'
import { parseAuthorSources, parseCreateInput } from '../src/lib/blogs/input'
import type { BlogSource } from '../src/lib/blogs/types'
import type { Finding } from '../src/lib/research/web-search'
import { account, context } from './fixtures/generation'

const REQUEST_ID = '0b6f7c5e-2f4a-4c2b-9a51-6c3a0d2f9e11'
const BRIEF = { topic: 'Cart abandonment', length: 'medium', style: 'how_to' }

const finding = (url: string, title: string): Finding => ({
  url,
  title,
  snippet: `Verbatim words from ${title}.`,
  provider: 'serper_search'
})

describe("the author's reference links and websites", () => {
  it('takes a link typed without https, and drops its fragment and tracking', () => {
    assert.deepStrictEqual(checkReferenceLink('example.com/report#top'), {
      ok: true,
      url: 'https://example.com/report'
    })
    assert.deepStrictEqual(
      checkReferenceLink('https://www.example.com/a?utm_source=x&id=2'),
      { ok: true, url: 'https://www.example.com/a?id=2' }
    )
    for (const bad of ['', 'not a link', 'ftp://example.com/x', 'https://user:pw@example.com/', 'localhost']) {
      assert.strictEqual(checkReferenceLink(bad).ok, false, bad)
    }
  })

  it('keeps a website as its host', () => {
    assert.deepStrictEqual(checkSourceSite('https://www.Gartner.com/en/articles'), {
      ok: true,
      site: 'gartner.com'
    })
    assert.deepStrictEqual(checkSourceSite('data.gov.in'), { ok: true, site: 'data.gov.in' })
    for (const bad of ['', 'gartner', 'not a site', 'https://']) {
      assert.strictEqual(checkSourceSite(bad).ok, false, bad)
    }
  })

  it('keeps each page and site once, in order, within the limits', () => {
    const links = normalizeReferenceLinks([
      'https://a.example/x',
      'a.example/x/',
      'https://b.example/y',
      7,
      ''
    ])
    assert.deepStrictEqual(links, {
      links: ['https://a.example/x', 'https://b.example/y'],
      error: null
    })
    const many = normalizeReferenceLinks(
      Array.from({ length: 10 }, (_, i) => `https://s${i}.example/p`)
    )
    assert.strictEqual(many.links.length, 8)
    assert.match(many.error ?? '', /at most 8/)
    const sites = normalizeSourceSites(['statista.com', 'www.statista.com', 'bad', 'mckinsey.com'])
    assert.deepStrictEqual(sites.sites, ['statista.com', 'mckinsey.com'])
    assert.strictEqual(sites.error, '“bad”: Enter a website like example.com.')
  })

  it('matches a page to the website it is on, subdomains included', () => {
    const sites = ['gartner.com', 'gov.in']
    assert.strictEqual(sourceSiteOf('https://www.gartner.com/en/x', sites), 'gartner.com')
    assert.strictEqual(sourceSiteOf('https://data.gov.in/a', sites), 'gov.in')
    assert.strictEqual(sourceSiteOf('https://notgartner.com/x', sites), null)
    assert.strictEqual(sourceSiteOf(null, sites), null)
    assert.ok(sameEntries(['https://a.example/x'], ['a.example/x/']))
    assert.ok(!sameEntries(['a.example'], ['b.example']))
  })

  it('are part of the brief, and a bad link is refused with its reason', () => {
    const parsed = parseCreateInput({
      requestId: REQUEST_ID,
      kind: 'blog',
      brief: {
        ...BRIEF,
        referenceLinks: ['example.com/study'],
        sourceSites: ['https://www.statista.com/']
      }
    })
    assert.ok(parsed.ok)
    assert.deepStrictEqual(parsed.value.brief.referenceLinks, ['https://example.com/study'])
    assert.deepStrictEqual(parsed.value.brief.sourceSites, ['statista.com'])
    const bad = parseCreateInput({
      requestId: REQUEST_ID,
      kind: 'blog',
      brief: { ...BRIEF, referenceLinks: ['ftp://example.com/x'] }
    })
    assert.deepStrictEqual(bad, {
      ok: false,
      error: '“ftp://example.com/x”: Only web links (https://…) can be used.'
    })
  })

  it('can be changed for a new version, or left as they are', () => {
    assert.deepStrictEqual(parseAuthorSources({}), {
      ok: true,
      referenceLinks: null,
      sourceSites: null
    })
    assert.deepStrictEqual(
      parseAuthorSources({ referenceLinks: [], sourceSites: ['www.who.int'] }),
      { ok: true, referenceLinks: [], sourceSites: ['who.int'] }
    )
    assert.strictEqual(parseAuthorSources({ referenceLinks: 'x' }).ok, false)
  })
})

describe('reading a reference link', () => {
  const PAGE = [
    'Home | Products | Pricing | Contact',
    'Welcome to our annual retail report, written for store owners everywhere.',
    'Cart abandonment rose to 70 percent of online carts in 2025, the highest rate we have measured since the survey began.',
    'Our offices moved to a new building in the spring, with more room for the team and a larger kitchen.',
    'Shoppers who abandon a cart most often cite unexpected shipping costs at checkout, according to the 2,000 people we asked.',
    'Short'
  ].join('\n')

  it('keeps the passages on the topic, in page order, word for word', () => {
    const passages = relevantPassages(PAGE, ['Cart abandonment', 'checkout costs'], 2)
    assert.strictEqual(passages.length, 2)
    assert.ok(passages[0]!.includes('Cart abandonment rose to 70 percent'))
    assert.ok(passages.some(p => p.includes('unexpected shipping costs at checkout')))
    assert.ok(passages.every(p => !p.includes('larger kitchen') || p.includes('abandon')))
    assert.ok(passages.every(p => PAGE.replace(/\n/g, ' ').includes(p.replace(/\n/g, ' '))))
  })

  it("takes the page's opening when nothing names the topic", () => {
    const passages = relevantPassages(PAGE, ['quantum computing'], 5)
    assert.ok(passages.length > 0)
    assert.ok(passages[0]!.startsWith('Welcome to our annual retail report'))
  })

  it('is a source read on the page, marked as the author’s', () => {
    const source = authorLinkSource({
      url: 'https://example.com/report',
      title: 'Retail report 2025 ...',
      text: PAGE,
      terms: ['cart abandonment'],
      siteName: 'Example Research',
      publishedAt: new Date('2025-03-04T00:00:00Z'),
      ownHosts: []
    })
    assert.ok(source)
    assert.strictEqual(source.fromAuthor, 'link')
    assert.strictEqual(source.verifiedOn, 'page')
    assert.strictEqual(source.title, 'Retail report 2025')
    assert.strictEqual(source.publisher, 'Example Research')
    assert.strictEqual(source.publishedAt, '2025-03-04')
    assert.strictEqual(source.quote, source.quotes![0])
    assert.strictEqual(
      authorLinkSource({ url: 'https://x.example/', title: '', text: 'Tiny', terms: [], ownHosts: [] }),
      null
    )
  })

  it('names the links it could not use and why', () => {
    const note = unreadLinksNote([
      { url: 'https://www.example.com/a', reason: 'the site refused it (HTTP 403)' }
    ])
    assert.strictEqual(
      note,
      'One of your reference links could not be used (example.com: the site refused it (HTTP 403)). Nothing in the piece comes from it: add a page that can be read, or put the facts you need in the instructions.'
    )
  })
})

describe('the pool with the author’s sources', () => {
  it("keeps what research found on the author's websites first, even pages it would drop", () => {
    const sources = webSourcesFrom(
      [
        finding('https://www.reuters.com/business/retail/cart', 'Reuters story'),
        finding('https://www.grandviewresearch.com/industry/cart', 'Market report')
      ],
      { ownHosts: [], authorSites: ['grandviewresearch.com'] }
    )
    assert.deepStrictEqual(
      sources.map(s => [s.title, s.fromAuthor ?? null]),
      [
        ['Market report', 'site'],
        ['Reuters story', null]
      ]
    )
  })

  it('numbers the reference links first and keeps a page found twice as theirs', () => {
    const author: BlogSource = {
      id: '',
      origin: 'web',
      title: 'The study',
      url: 'https://example.com/study',
      quote: 'Passage one.',
      quotes: ['Passage one.'],
      verifiedOn: 'page',
      fromAuthor: 'link',
      cited: false
    }
    const web: BlogSource[] = [
      { ...author, fromAuthor: undefined, quote: 'Research quote.', quotes: ['Research quote.'] },
      { id: '', origin: 'web', title: 'Other', url: 'https://other.example/', quote: 'Q', cited: false }
    ]
    const pool = numberSources(web, [], [], [author])
    assert.deepStrictEqual(
      pool.map(s => [s.id, s.title, s.fromAuthor ?? null]),
      [
        ['S1', 'The study', 'link'],
        ['S2', 'Other', null]
      ]
    )
    assert.deepStrictEqual(pool[0]!.quotes, ['Passage one.', 'Research quote.'])
  })

  it('tells the writer which sources the author chose', () => {
    const text = renderBlogSources([
      {
        id: 'S1',
        origin: 'web',
        title: 'The study',
        url: 'https://example.com/study',
        quote: 'Passage one.',
        verifiedOn: 'page',
        fromAuthor: 'link',
        cited: false
      },
      {
        id: 'S2',
        origin: 'web',
        title: 'Found',
        url: 'https://statista.com/x',
        quote: 'Passage two.',
        verifiedOn: 'page',
        fromAuthor: 'site',
        cited: false
      }
    ])
    assert.ok(text.includes('Chosen by the author'))
    assert.ok(text.includes('From a website the author asked research to use'))
    assert.ok(
      !renderBlogSources([
        { id: 'S1', origin: 'web', title: 'T', url: 'https://a.example/', quote: 'Q', cited: false }
      ]).includes('author')
    )
  })
})

describe('research with the author’s websites', () => {
  it('searches them first and leaves the given links alone', () => {
    const text = renderAuthorSourcesForResearch({
      sourceSites: ['statista.com', 'who.int'],
      referenceLinks: ['https://example.com/study']
    })
    assert.ok(text.includes('statista.com, who.int'))
    assert.ok(text.includes('"site:statista.com <the fact you need>"'))
    assert.ok(text.includes('- https://example.com/study'))
    assert.strictEqual(renderAuthorSourcesForResearch({}), '')

    const prompt = buildBlogResearchPrompt(context({ account: account({ name: 'Northwind' }) }), {
      topic: 'Cart abandonment',
      primaryKeyword: '',
      secondaryKeywords: [],
      style: 'how_to',
      freshnessDays: 0,
      sourceSites: ['statista.com']
    })
    assert.ok(prompt.includes('Websites the author wants evidence from: statista.com.'))
    const plain = buildBlogResearchPrompt(context({ account: account({ name: 'Northwind' }) }), {
      topic: 'Cart abandonment',
      primaryKeyword: '',
      secondaryKeywords: [],
      style: 'how_to',
      freshnessDays: 0
    })
    assert.ok(!plain.includes('Websites the author'))
  })

  it('gets a search and a page read more per website, for up to three', () => {
    assert.strictEqual(limitsWithSites(BLOG_RESEARCH_LIMITS, 0), BLOG_RESEARCH_LIMITS)
    const two = limitsWithSites(BLOG_RESEARCH_LIMITS, 2)
    assert.strictEqual(two.maxSearches, BLOG_RESEARCH_LIMITS.maxSearches + 2)
    assert.strictEqual(two.maxPageReads, BLOG_RESEARCH_LIMITS.maxPageReads + 2)
    assert.strictEqual(two.maxSteps, BLOG_RESEARCH_LIMITS.maxSteps + 1)
    assert.strictEqual(
      limitsWithSites(BLOG_RESEARCH_LIMITS, 5).maxSearches,
      BLOG_RESEARCH_LIMITS.maxSearches + 3
    )
  })
})
