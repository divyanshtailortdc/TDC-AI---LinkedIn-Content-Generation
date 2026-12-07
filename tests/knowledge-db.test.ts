import { and, eq, inArray, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/postgres-js'
import assert from 'node:assert'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { after, before, describe, it } from 'node:test'
import postgres from 'postgres'
import * as schema from '../src/db/schema'
import type { KnowledgeExtractionResult } from '../src/lib/ai/skills/knowledge-extraction/schema'
import type { Fetcher } from '../src/lib/knowledge/crawl/fetch-page'
import type { KnowledgeEmbedder } from '../src/lib/knowledge/index/embedder'
import { defaultSourceSettings } from '../src/lib/knowledge/types'

// The knowledge pass end to end against the local development database: a
// website served from memory (no request leaves the machine), a
// bag-of-words embedder and a stub extraction (no model is called). The
// pass is limited to this test's identities and runs on a clock a year
// ahead, so a dev server's own pass never sees its pages as due. Every row
// it makes hangs off two test identities, removed at the end.
const url =
  process.env.DATABASE_URL ??
  fs.readFileSync('.env', 'utf8').match(/^DATABASE_URL=["']?([^"'\n]+)/m)?.[1]
const tag = `qa-kb-${Date.now().toString(36)}`
const SITE = 'https://acme-kb.test'

// ---------------------------------------------------------------------------
// The website
// ---------------------------------------------------------------------------

const page = (title: string, body: string) => `<!doctype html>
<html lang="en"><head><title>${title} | Acme</title></head><body>
<header><nav><a href="/">Home</a> <a href="/pricing">Pricing</a> <a href="/products/widget">Widget</a> <a href="/blog/launch">Blog</a></nav></header>
<main>${body}</main>
<footer><p>Acme Widgets Ltd, 1 Long Street, Leeds. All rights reserved.</p></footer>
</body></html>`

const filler = (topic: string, n: number) =>
  Array.from(
    { length: n },
    (_, i) =>
      `<p>Paragraph ${i + 1} about ${topic}: teams in retail, logistics and healthcare use it daily, and each of them told us something different about ${topic} number ${i + 1}.</p>`
  ).join('\n')

const pricing = (pro: string) =>
  page(
    'Pricing',
    `<h1>Pricing</h1>
<h2>Starter</h2>
<p>The Starter plan costs $19 per month for one team, with every widget feature included and email support on weekdays.</p>
${filler('the starter plan', 6)}
<h2>Pro</h2>
<p>The Pro plan costs ${pro} per month and adds single sign-on, audit logs and a named account manager for larger companies.</p>
${filler('the pro plan', 6)}`
  )

const SITEMAP = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${[
  '/',
  '/pricing',
  '/products/widget',
  '/blog/launch',
  '/private/secret',
  '/careers',
  '/contact'
]
  .map(
    (p, i) =>
      `<url><loc>${SITE}${p}</loc><lastmod>2026-0${i + 1}-1${i % 10}</lastmod></url>`
  )
  .join('\n')}
</urlset>`

const site = new Map<string, { body: string; type?: string; status?: number }>([
  [
    '/robots.txt',
    {
      body: `User-agent: *\nDisallow: /private\nSitemap: ${SITE}/sitemap.xml\n`,
      type: 'text/plain'
    }
  ],
  ['/sitemap.xml', { body: SITEMAP, type: 'application/xml' }],
  [
    '/',
    {
      body: page(
        'Acme Widgets',
        `<h1>Acme Widgets</h1><p>Acme makes widgets that count stock on shelves.</p>${filler('acme widgets', 8)}`
      )
    }
  ],
  ['/pricing', { body: pricing('$49') }],
  [
    '/products/widget',
    {
      body: page(
        'Widget',
        `<h1>The Widget</h1><p>The Widget reads a shelf in four seconds.</p>${filler('the widget', 8)}`
      )
    }
  ],
  [
    '/blog/launch',
    {
      body: page(
        'We launched',
        `<h1>We launched</h1><p>Acme launched the Widget in March 2026.</p>${filler('the launch', 8)}`
      )
    }
  ],
  [
    '/private/secret',
    { body: page('Secret', `<h1>Secret</h1>${filler('secrets', 8)}`) }
  ],
  [
    '/careers',
    {
      body: page(
        'Careers',
        `<h1>Careers</h1><p>We hire engineers in Leeds.</p>${filler('jobs at acme', 8)}`
      )
    }
  ],
  [
    '/contact',
    {
      body: page(
        'Contact',
        `<h1>Contact us</h1><p>Write to hello@acme-kb.test or call the Leeds office.</p>${filler('getting in touch', 8)}`
      )
    }
  ]
])

const requested: string[] = []
const fetcher: Fetcher = async target => {
  requested.push(target)
  const u = new URL(target)
  if (u.origin !== SITE)
    throw new Error(`The test site was asked for ${target}`)
  const entry = site.get(u.pathname)
  if (!entry || entry.status === 404) {
    return new Response('Not found', {
      status: 404,
      headers: { 'content-type': 'text/html' }
    })
  }
  return new Response(entry.body, {
    status: entry.status ?? 200,
    headers: { 'content-type': entry.type ?? 'text/html; charset=utf-8' }
  })
}

// ---------------------------------------------------------------------------
// The models
// ---------------------------------------------------------------------------

const DIMENSIONS = schema.EMBEDDING_DIMENSIONS

/** Words hashed into a normalised vector: texts sharing words are close. */
function bagOfWords(text: string): number[] {
  const v = new Array<number>(DIMENSIONS).fill(0)
  for (const word of text.toLowerCase().match(/[\p{L}\p{N}$]+/gu) ?? []) {
    v[
      parseInt(createHash('sha1').update(word).digest('hex').slice(0, 8), 16) %
        DIMENSIONS
    ]! += 1
  }
  const norm = Math.hypot(...v) || 1
  return v.map(x => x / norm)
}

const counts = { embedCalls: 0, embeddedTexts: 0, extractions: 0 }
let embedder: KnowledgeEmbedder

const extract = async (
  title: string,
  text: string
): Promise<KnowledgeExtractionResult> => {
  counts.extractions++
  const sentence =
    text.split(/(?<=\.)\s+/).find(s => /\d/.test(s) && s.length < 200) ??
    text.slice(0, 120)
  return {
    summary: `${title}: what the page says.`,
    topics: [],
    claims: [{ claim: sentence, quote: sentence }]
  }
}

describe('the knowledge base on the database', { skip: !url }, () => {
  const client = postgres(url!, { max: 2, prepare: false, onnotice: () => {} })
  const db = drizzle(client, { schema })
  let accountA = ''
  let accountB = ''
  let sourceA = ''
  let clock = Date.now() + 365 * 86_400_000
  const now = () => new Date(clock)

  // Loaded once DATABASE_URL is set: the app's own pool reads it on import.
  let pass: typeof import('../src/lib/knowledge/refresh/pass')
  let sources: typeof import('../src/lib/knowledge/sources')
  let search: typeof import('../src/lib/knowledge/search/search')
  let indexer: typeof import('../src/lib/knowledge/index/index-document')
  let scopeFor: typeof import('../src/lib/knowledge/scope').scopeForRow
  let reader: typeof import('../src/lib/knowledge/read-document')

  /** Passes until the source's latest crawl is finished (at most eight). */
  async function crawlToTheEnd() {
    for (let i = 0; i < 8; i++) {
      clock += 60_000
      await pass.runKnowledgePass({
        fetcher,
        readJina: null,
        now,
        requestGapMs: 0,
        maxPages: 50,
        embedder,
        extract,
        accountIds: [accountA, accountB]
      })
      const [crawl] = await db
        .select()
        .from(schema.knowledgeCrawlsTable)
        .where(eq(schema.knowledgeCrawlsTable.sourceId, sourceA))
        .orderBy(sql`${schema.knowledgeCrawlsTable.startedAt} desc`)
        .limit(1)
      if (crawl && crawl.status !== 'fetching') return crawl
    }
    assert.fail('The crawl did not finish in eight passes')
  }

  const pagesOf = async () => {
    const rows = await db
      .select()
      .from(schema.knowledgeDocumentsTable)
      .where(eq(schema.knowledgeDocumentsTable.sourceId, sourceA))
    return new Map(rows.map(r => [new URL(r.canonicalUrl!).pathname, r]))
  }

  const chunksOf = (documentId: string) =>
    db
      .select()
      .from(schema.documentChunksTable)
      .where(eq(schema.documentChunksTable.documentId, documentId))

  before(async () => {
    process.env.DATABASE_URL = url
    pass = await import('../src/lib/knowledge/refresh/pass')
    sources = await import('../src/lib/knowledge/sources')
    search = await import('../src/lib/knowledge/search/search')
    indexer = await import('../src/lib/knowledge/index/index-document')
    scopeFor = (await import('../src/lib/knowledge/scope')).scopeForRow
    reader = await import('../src/lib/knowledge/read-document')
    // The configured model's id: chunks under it count as embedded, so a dev
    // server's pass never re-embeds this test's chunks with the real model.
    const { EMBEDDING_MODEL_ID } = await import('../src/lib/ai')
    embedder = {
      modelId: EMBEDDING_MODEL_ID,
      embed: async values => {
        counts.embedCalls++
        counts.embeddedTexts += values.length
        return values.map(bagOfWords)
      }
    }

    await client`delete from accounts where handle like 'qa-kb-%'`
    const [a, b] = await db
      .insert(schema.accountsTable)
      .values([
        {
          name: 'QA Acme',
          accountType: 'company',
          handle: `${tag}-a`,
          headline: 'QA'
        },
        {
          name: 'QA Other',
          accountType: 'company',
          handle: `${tag}-b`,
          headline: 'QA'
        }
      ])
      .returning()
    accountA = a!.id
    accountB = b!.id
    const [source] = await db
      .insert(schema.knowledgeSourcesTable)
      .values({
        accountId: accountA,
        kind: 'website',
        url: SITE,
        host: 'acme-kb.test',
        label: 'Acme',
        isOwn: true,
        settings: {
          maxPages: 100,
          includePaths: [],
          excludePaths: [],
          refreshDays: 7,
          blogPostsKept: 20
        },
        nextRefreshAt: now()
      })
      .returning()
    sourceA = source!.id
  })

  after(async () => {
    await client`delete from accounts where handle like 'qa-kb-%'`
    await client.end()
    await (globalThis as { conn?: { end: () => Promise<void> } }).conn?.end()
  })

  it('reads a website: robots, sitemap, page types, chunks with vectors', async () => {
    const crawl = await crawlToTheEnd()
    assert.equal(crawl.status, 'done')
    assert.equal(crawl.trigger, 'initial')

    const pages = await pagesOf()
    for (const path of [
      '/',
      '/pricing',
      '/products/widget',
      '/blog/launch',
      '/contact'
    ]) {
      assert.equal(pages.get(path)?.status, 'active', `${path} was read`)
    }
    assert.equal(pages.get('/pricing')?.pageType, 'pricing')
    assert.equal(pages.get('/blog/launch')?.pageType, 'blog')
    assert.equal(pages.get('/')?.pageType, 'home')
    assert.equal(pages.get('/contact')?.pageType, 'contact')

    // robots.txt keeps /private out, and it was never fetched; careers,
    // legal and sign-in pages are never taken at all.
    assert.notEqual(pages.get('/private/secret')?.status, 'active')
    assert.ok(
      !requested.some(r => r.includes('/private/')),
      'a disallowed page was fetched'
    )
    assert.equal(pages.get('/careers'), undefined)

    // A model extraction for every page but the low-value one (contact).
    assert.equal(counts.extractions, 4)

    const chunks = await db
      .select()
      .from(schema.documentChunksTable)
      .where(eq(schema.documentChunksTable.sourceId, sourceA))
    assert.ok(chunks.length >= 5)
    assert.ok(
      chunks.every(c => c.embedding && c.embeddingModel === embedder.modelId)
    )
    assert.ok(
      !chunks.some(c => c.content.includes('All rights reserved')),
      'the footer was indexed'
    )
    assert.ok(chunks.some(c => c.content.includes('$49')))

    const [saved] = await db
      .select()
      .from(schema.knowledgeSourcesTable)
      .where(eq(schema.knowledgeSourcesTable.id, sourceA))
    assert.equal(saved!.pageCount, 5)
    assert.ok(saved!.lastSuccessAt)
    assert.ok(saved!.nextRefreshAt && saved!.nextRefreshAt > now())
  })

  it('reads it again: only the changed page is re-indexed, removed pages lose their chunks', async () => {
    site.set('/pricing', { body: pricing('$59') })
    site.set('/blog/launch', { body: '', status: 404 })
    const before = { ...counts }
    const blogId = (await pagesOf()).get('/blog/launch')!.id
    const pricingChunks = (
      await chunksOf((await pagesOf()).get('/pricing')!.id)
    ).length

    await db
      .update(schema.knowledgeSourcesTable)
      .set({
        nextRefreshAt: now(),
        crawlState: sql`${schema.knowledgeSourcesTable.crawlState} || ${JSON.stringify(
          {
            request: { trigger: 'manual', by: null, at: now().toISOString() }
          }
        )}::jsonb`
      })
      .where(eq(schema.knowledgeSourcesTable.id, sourceA))
    const crawl = await crawlToTheEnd()

    assert.equal(crawl.trigger, 'manual')
    assert.equal(crawl.stats.changed, 1, 'only pricing changed')
    assert.equal(crawl.stats.removed, 1, 'the blog post is gone')
    assert.ok(crawl.stats.unchanged + crawl.stats.notModified >= 3)
    // Unchanged pages are not extracted or embedded again; the pricing page's
    // unchanged sections keep their vectors.
    assert.ok(counts.extractions - before.extractions <= 1)
    assert.ok(crawl.stats.chunksReused > 0, 'no vector was reused')
    assert.ok(counts.embeddedTexts - before.embeddedTexts < pricingChunks)

    const pages = await pagesOf()
    assert.equal(pages.get('/blog/launch')?.status, 'gone')
    assert.equal((await chunksOf(blogId)).length, 0)
    const pricingNow = await chunksOf(pages.get('/pricing')!.id)
    assert.ok(pricingNow.some(c => c.content.includes('$59')))
    assert.ok(!pricingNow.some(c => c.content.includes('$49')))
  })

  it('finds the current price, and never another identity’s passages', async () => {
    // Identity B has its own document, with a price for a plan of the same name.
    const [bSource] = await db
      .insert(schema.knowledgeSourcesTable)
      .values({
        accountId: accountB,
        kind: 'text',
        label: 'B notes',
        settings: defaultSourceSettings('text', false)
      })
      .returning()
    const [bDoc] = await db
      .insert(schema.knowledgeDocumentsTable)
      .values({
        accountId: accountB,
        sourceId: bSource!.id,
        title: 'B pricing',
        sourceType: 'artifact',
        content: 'The Pro plan costs $999 per month at the other company.',
        status: 'active'
      })
      .returning()
    await indexer.indexDocument(
      {
        id: bDoc!.id,
        accountId: accountB,
        sourceId: bSource!.id,
        title: 'B pricing',
        content: bDoc!.content,
        summary: null,
        pageType: null,
        docDate: null
      },
      { embedder }
    )

    const scopeA = scopeFor({ accountId: accountA })
    const scopeB = scopeFor({ accountId: accountB })
    const ask = (
      scope: typeof scopeA,
      filters?: Parameters<typeof search.searchKnowledge>[1]['filters']
    ) =>
      search.searchKnowledge(scope, {
        queries: ['How much does the Pro plan cost per month?'],
        purpose: 'agent',
        minSimilarity: 0,
        embedder,
        filters
      })

    const hitsA = await ask(scopeA)
    assert.ok(hitsA.length > 0)
    assert.ok(
      hitsA.some(h => h.content.includes('$59')),
      'the new price was not found'
    )
    assert.ok(
      !hitsA.some(h => h.documentId === bDoc!.id || h.content.includes('$999'))
    )
    // Another identity's ids as filters find nothing.
    assert.deepEqual(await ask(scopeA, { documentIds: [bDoc!.id] }), [])
    assert.deepEqual(await ask(scopeA, { sourceIds: [bSource!.id] }), [])

    const hitsB = await ask(scopeB)
    assert.ok(hitsB.some(h => h.documentId === bDoc!.id))
    assert.ok(!hitsB.some(h => h.sourceId === sourceA))
    // Nor can B list or change A's pages.
    const widgetId = (await pagesOf()).get('/products/widget')!.id
    await assert.rejects(sources.listSourcePages(scopeB, sourceA), {
      name: 'NotFoundError'
    })
    await assert.rejects(sources.excludeDocument(scopeB, widgetId), {
      name: 'NotFoundError'
    })
  })

  it('reads a page by its outline and sections, only within the identity', async () => {
    const pricingId = (await pagesOf()).get('/pricing')!.id
    const scopeA = scopeFor({ accountId: accountA })
    const outline = await reader.readKnowledgeDocument(scopeA, pricingId)
    const headings = outline.outline.sections.map(s => s.heading)
    assert.ok(
      headings.includes('Starter') && headings.includes('Pro'),
      headings.join(', ')
    )
    assert.equal(outline.outline.url, `${SITE}/pricing`)

    const pro = await reader.readKnowledgeDocument(scopeA, pricingId, 'pro')
    assert.ok(pro.text?.content.includes('$59'))
    assert.ok(!pro.text?.content.includes('$19'))
    const missing = await reader.readKnowledgeDocument(
      scopeA,
      pricingId,
      'Enterprise'
    )
    assert.equal(missing.text, null)
    assert.match(missing.error ?? '', /no section/)

    await assert.rejects(
      reader.readKnowledgeDocument(
        scopeFor({ accountId: accountB }),
        pricingId
      ),
      {
        name: 'NotFoundError'
      }
    )
    const blogId = (await pagesOf()).get('/blog/launch')!.id
    await assert.rejects(reader.readKnowledgeDocument(scopeA, blogId), {
      name: 'NotFoundError'
    })
  })

  it('leaving a page out removes its passages; putting it back queues it', async () => {
    const scopeA = scopeFor({ accountId: accountA })
    const widgetId = (await pagesOf()).get('/products/widget')!.id
    await sources.excludeDocument(scopeA, widgetId)
    let widget = (await pagesOf()).get('/products/widget')!
    assert.equal(widget.status, 'excluded')
    assert.equal((await chunksOf(widgetId)).length, 0)

    await sources.restoreDocument(scopeA, widgetId)
    widget = (await pagesOf()).get('/products/widget')!
    assert.equal(widget.status, 'pending')
    assert.ok(widget.refreshDueAt)
  })

  it('only active documents have passages', async () => {
    const stray = await db
      .select({ id: schema.documentChunksTable.id })
      .from(schema.documentChunksTable)
      .innerJoin(
        schema.knowledgeDocumentsTable,
        eq(
          schema.knowledgeDocumentsTable.id,
          schema.documentChunksTable.documentId
        )
      )
      .where(
        and(
          inArray(schema.knowledgeDocumentsTable.accountId, [
            accountA,
            accountB
          ]),
          sql`${schema.knowledgeDocumentsTable.status} <> 'active'`
        )
      )
    assert.deepEqual(stray, [])
  })
})
