import assert from 'node:assert'
import { describe, it } from 'node:test'
import {
  findBoilerplate,
  removeBoilerplate
} from '../src/lib/knowledge/crawl/boilerplate'
import { readMainContent } from '../src/lib/knowledge/crawl/main-content'
import {
  detectPageType,
  pageTypeFromUrl
} from '../src/lib/knowledge/crawl/page-type'
import {
  isAllowedByRobots,
  parseRobots
} from '../src/lib/knowledge/crawl/robots'
import {
  lastmodsLookReal,
  parseSitemapEntries
} from '../src/lib/knowledge/crawl/sitemap'
import {
  isWantedPage,
  normalizePageUrl,
  pagePriority,
  selectPages
} from '../src/lib/knowledge/crawl/urls'
import {
  decideExtraction,
  nextPageRefresh,
  nextSourceRefresh,
  sourceJitterMs
} from '../src/lib/knowledge/refresh/decide'
import { normalizeSourceSettings } from '../src/lib/knowledge/types'

describe('robots.txt', () => {
  const rules = parseRobots(`
User-agent: Googlebot
Disallow: /

User-agent: *
Disallow: /admin
Disallow: /*.pdf$
Allow: /admin/public
Crawl-delay: 10
Sitemap: https://example.com/sitemap.xml
`)

  it('follows the group for every user agent, not one for a named bot', () => {
    assert.ok(isAllowedByRobots(rules, '/products'))
    assert.ok(!isAllowedByRobots(rules, '/admin/settings'))
  })

  it('lets the longest match win, with Allow winning a tie', () => {
    assert.ok(isAllowedByRobots(rules, '/admin/public/page'))
  })

  it('supports wildcards and end anchors', () => {
    assert.ok(!isAllowedByRobots(rules, '/files/report.pdf'))
    assert.ok(isAllowedByRobots(rules, '/files/report.pdf?x=1'))
  })

  it('caps the crawl delay and keeps the sitemaps', () => {
    assert.strictEqual(rules.crawlDelay, 5)
    assert.deepStrictEqual(rules.sitemaps, ['https://example.com/sitemap.xml'])
  })

  it('allows everything when there are no rules', () => {
    assert.ok(isAllowedByRobots(parseRobots(''), '/anything'))
  })
})

describe('sitemaps', () => {
  it('reads each page with its lastmod, and the sitemaps of an index', () => {
    const { urls } = parseSitemapEntries(`<?xml version="1.0"?><urlset>
      <url><loc>https://example.com/a</loc><lastmod>2026-11-01</lastmod></url>
      <url><loc><![CDATA[https://example.com/b?x=1&amp;y=2]]></loc></url>
      <url><loc>mailto:someone@example.com</loc></url>
    </urlset>`)
    assert.deepStrictEqual(
      urls.map(u => [u.url, u.lastmod?.toISOString().slice(0, 10) ?? null]),
      [
        ['https://example.com/a', '2026-11-01'],
        ['https://example.com/b?x=1&y=2', null]
      ]
    )
    const index = parseSitemapEntries(
      '<sitemapindex><sitemap><loc>https://example.com/posts.xml</loc></sitemap></sitemapindex>'
    )
    assert.deepStrictEqual(
      index.sitemaps.map(s => s.url),
      ['https://example.com/posts.xml']
    )
  })

  it('trusts lastmods only when they look like real edit dates', () => {
    const now = new Date('2026-12-04T12:00:00Z')
    const at = (iso: string) => ({
      url: 'https://x.com',
      lastmod: new Date(iso)
    })
    assert.ok(
      lastmodsLookReal(
        [at('2026-10-01'), at('2026-11-12'), at('2026-12-01')],
        now
      )
    )
    // All the same date: stamped when the sitemap was built.
    assert.ok(
      !lastmodsLookReal(
        [at('2026-10-01'), at('2026-10-01'), at('2026-10-01')],
        now
      )
    )
    // All within the last day.
    assert.ok(
      !lastmodsLookReal(
        [
          at('2026-12-04T01:00:00Z'),
          at('2026-12-04T02:00:00Z'),
          at('2026-12-04T03:00:00Z')
        ],
        now
      )
    )
    assert.ok(!lastmodsLookReal([at('2026-10-01')], now))
  })
})

describe('page addresses', () => {
  const origin = 'https://www.example.com'

  it('writes every address of a page one way, on the source’s origin', () => {
    assert.strictEqual(
      normalizePageUrl(
        'http://example.com/About/?utm_source=x&b=2&a=1#team',
        origin
      ),
      'https://www.example.com/About?a=1&b=2'
    )
    assert.strictEqual(
      normalizePageUrl('/pricing/', origin),
      'https://www.example.com/pricing'
    )
    assert.strictEqual(
      normalizePageUrl('https://www.example.com/', origin),
      'https://www.example.com/'
    )
  })

  it('refuses other sites and other schemes', () => {
    assert.strictEqual(normalizePageUrl('https://other.com/a', origin), null)
    assert.strictEqual(normalizePageUrl('mailto:a@example.com', origin), null)
  })

  it('keeps pages, not sign-in, cart, legal pages or files, within the include and exclude paths', () => {
    const none = { includePaths: [], excludePaths: [] }
    assert.ok(
      isWantedPage('https://www.example.com/products/crm', origin, none)
    )
    assert.ok(!isWantedPage('https://www.example.com/login', origin, none))
    assert.ok(
      !isWantedPage('https://www.example.com/brochure.pdf', origin, none)
    )
    assert.ok(
      !isWantedPage('https://www.example.com/privacy-policy', origin, none)
    )
    const scoped = {
      includePaths: ['/products'],
      excludePaths: ['/products/old']
    }
    assert.ok(
      isWantedPage('https://www.example.com/products/crm', origin, scoped)
    )
    assert.ok(
      !isWantedPage('https://www.example.com/products/old/x', origin, scoped)
    )
    assert.ok(
      !isWantedPage('https://www.example.com/blog/post', origin, scoped)
    )
    assert.ok(
      !isWantedPage('https://www.example.com/productsx', origin, scoped)
    )
    // The homepage is kept whatever the include paths say.
    assert.ok(isWantedPage('https://www.example.com/', origin, scoped))
  })

  it('orders pages: home, menu, key pages, posts, the rest', () => {
    assert.strictEqual(pagePriority('https://x.com/'), 100)
    assert.strictEqual(
      pagePriority('https://x.com/anything', { inNav: true }),
      80
    )
    assert.strictEqual(pagePriority('https://x.com/pricing'), 60)
    assert.strictEqual(pagePriority('https://x.com/blog/launch'), 40)
    assert.strictEqual(pagePriority('https://x.com/random'), 20)
  })

  it('keeps the newest posts and the highest priorities up to the cap', () => {
    const c = (
      url: string,
      priority: number,
      lastmod: string | null = null
    ) => ({
      url,
      priority,
      lastmod: lastmod ? new Date(lastmod) : null,
      depth: 1
    })
    const kept = selectPages(
      [
        c('https://x.com/', 100),
        c('https://x.com/blog/old', 40, '2025-01-01'),
        c('https://x.com/blog/new', 40, '2026-11-01'),
        c('https://x.com/blog/mid', 40, '2026-01-01'),
        c('https://x.com/pricing', 60),
        c('https://x.com/misc', 20)
      ],
      { blogPostsKept: 2 },
      4
    )
    assert.deepStrictEqual(
      kept.map(k => k.url),
      [
        'https://x.com/',
        'https://x.com/pricing',
        'https://x.com/blog/new',
        'https://x.com/blog/mid'
      ]
    )
  })
})

describe('page types', () => {
  it('reads the type from the address, skipping a language prefix', () => {
    assert.strictEqual(pageTypeFromUrl('https://x.com/'), 'home')
    assert.strictEqual(pageTypeFromUrl('https://x.com/en/'), 'home')
    assert.strictEqual(
      pageTypeFromUrl('https://x.com/en-us/pricing'),
      'pricing'
    )
    assert.strictEqual(
      pageTypeFromUrl('https://x.com/customers/acme'),
      'case_study'
    )
    assert.strictEqual(pageTypeFromUrl('https://x.com/ai'), 'other')
    assert.strictEqual(
      pageTypeFromUrl('https://x.com/solutions/retail'),
      'product'
    )
  })

  it('falls back to the JSON-LD type when the address says nothing', () => {
    assert.strictEqual(
      detectPageType('https://x.com/acme-cloud', ['Product']),
      'product'
    )
    assert.strictEqual(
      detectPageType('https://x.com/pricing', ['Article']),
      'pricing'
    )
    assert.strictEqual(detectPageType('https://x.com/acme-cloud', []), 'other')
  })
})

describe('reading a page’s main content', () => {
  const html = `<!doctype html><html lang="en-GB"><head>
    <title>Pricing | Acme</title>
    <meta property="og:site_name" content="Acme">
    <meta name="description" content="Plans for every team.">
    <link rel="canonical" href="/pricing/">
    <script type="application/ld+json">${JSON.stringify({
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'FAQPage',
          mainEntity: [
            {
              '@type': 'Question',
              name: 'Is there a free trial?',
              acceptedAnswer: { text: '<p>Yes, 14 days.</p>' }
            },
            {
              '@type': 'Question',
              name: 'Can I pay yearly?',
              acceptedAnswer: { text: 'Yes, with two months free.' }
            }
          ]
        },
        {
          '@type': 'Organization',
          name: 'Acme Ltd',
          sameAs: ['https://linkedin.com/company/acme']
        },
        {
          '@type': 'Product',
          name: 'Acme Team',
          offers: { price: '49', priceCurrency: 'USD' }
        }
      ]
    })}</script>
  </head><body>
    <header><nav><a href="/products">Products</a><a href="/pricing">Pricing</a></nav></header>
    <div class="cookie-banner">We use cookies. Accept?</div>
    <main>
      <h1>Pricing</h1>
      <p>Simple plans for <a href="/teams">every team</a>. Start free and upgrade later when you grow.</p>
      <h2>Plans</h2>
      <table><tr><th>Plan</th><th>Price</th></tr><tr><td>Team</td><td>$49</td></tr></table>
      <ul><li>Unlimited projects</li><li>Priority support<ul><li>24/7 chat</li></ul></li></ul>
      <h3>Is there a free trial?</h3><p>Yes, 14 days on every plan, no card needed.</p>
      <button>Buy now</button>
      <p style="display:none">Hidden text</p>
      ${'<p>Filler sentence that makes the main element long enough to be chosen as the content.</p>'.repeat(6)}
    </main>
    <footer>© Acme 2026</footer>
  </body></html>`
  const page = readMainContent(html, 'https://acme.com/pricing')

  it('writes headings, tables and lists as markdown, without the page’s chrome', () => {
    assert.match(page.markdown, /^# Pricing/)
    assert.match(page.markdown, /## Plans/)
    assert.match(
      page.markdown,
      /\| Plan \| Price \|\n\| --- \| --- \|\n\| Team \| \$49 \|/
    )
    assert.match(
      page.markdown,
      /- Unlimited projects\n- Priority support\n {2}- 24\/7 chat/
    )
    assert.match(page.markdown, /Simple plans for every team\./)
    for (const gone of [
      'cookies',
      'Buy now',
      'Hidden text',
      '© Acme',
      'Products'
    ]) {
      assert.ok(!page.markdown.includes(gone), `kept "${gone}"`)
    }
  })

  it('reads the metadata', () => {
    assert.strictEqual(page.title, 'Pricing')
    assert.strictEqual(page.description, 'Plans for every team.')
    assert.strictEqual(page.canonicalUrl, 'https://acme.com/pricing/')
    assert.strictEqual(page.language, 'en-GB')
    assert.strictEqual(page.noindex, false)
    assert.deepStrictEqual(page.navLinks, [
      'https://acme.com/products',
      'https://acme.com/pricing'
    ])
    assert.ok(page.links.includes('https://acme.com/teams'))
  })

  it('keeps JSON-LD facts and writes in the FAQ pairs and prices the page does not show', () => {
    assert.strictEqual(page.structured.faq?.length, 2)
    assert.deepStrictEqual(page.structured.organization, {
      name: 'Acme Ltd',
      sameAs: ['https://linkedin.com/company/acme']
    })
    assert.deepStrictEqual(page.structured.offers, [
      { name: 'Acme Team', price: '49', currency: 'USD' }
    ])
    // The trial question is on the page already; the yearly one is not.
    assert.strictEqual(
      page.markdown.match(/Is there a free trial\?/g)?.length,
      1
    )
    assert.match(
      page.markdown,
      /## Frequently asked questions\n\n### Can I pay yearly\?\n\nYes, with two months free\./
    )
    assert.match(page.markdown, /## Prices\n\n- Acme Team: 49 USD/)
    assert.ok(page.jsonLdTypes.includes('FAQPage'))
  })

  it('sees noindex', () => {
    const blocked = readMainContent(
      '<html><head><meta name="robots" content="noindex, follow"></head><body><p>x</p></body></html>',
      'https://acme.com/x'
    )
    assert.strictEqual(blocked.noindex, true)
  })

  it('uses the body without its header and footer when there is no main element', () => {
    const plain = readMainContent(
      '<html><body><header>Menu Home About</header><div><h2>Our story</h2><p>We started in 2019 to help shops sell online.</p></div><footer>Footer text</footer></body></html>',
      'https://acme.com/about'
    )
    assert.strictEqual(
      plain.markdown,
      '## Our story\n\nWe started in 2019 to help shops sell online.'
    )
  })
})

describe('boilerplate lines', () => {
  it('finds body lines on most pages and removes them, keeping headings', () => {
    const footer = 'Subscribe to our newsletter for monthly updates.'
    const pages = [
      `# A\n\nAlpha text.\n\n${footer}`,
      `# B\n\nBeta text.\n\n${footer}`,
      `# C\n\nGamma text.\n\n${footer}`,
      '# D\n\nDelta text.'
    ]
    const hashes = findBoilerplate(pages)
    assert.strictEqual(hashes.length, 1)
    assert.strictEqual(
      removeBoilerplate(pages[0]!, hashes),
      '# A\n\nAlpha text.'
    )
    assert.deepStrictEqual(findBoilerplate(pages.slice(0, 2)), [])
  })
})

describe('refresh decisions', () => {
  const now = new Date('2026-12-04T00:00:00Z')
  const days = (d: Date | null) =>
    d ? (d.getTime() - now.getTime()) / 86_400_000 : null

  it('reads unchanged pages less often, up to four times the interval', () => {
    assert.strictEqual(days(nextPageRefresh(now, 7, 0)), 7)
    assert.strictEqual(days(nextPageRefresh(now, 7, 2)), 14)
    assert.strictEqual(days(nextPageRefresh(now, 7, 20)), 28)
    assert.strictEqual(nextPageRefresh(now, 0, 0), null)
  })

  it('spreads sources over six hours, the same way every time', () => {
    const jitter = sourceJitterMs('5b3f6a0e-1111-4c4c-9c9c-000000000001')
    assert.strictEqual(
      jitter,
      sourceJitterMs('5b3f6a0e-1111-4c4c-9c9c-000000000001')
    )
    assert.ok(jitter >= 0 && jitter < 6 * 3_600_000)
    const next = nextSourceRefresh(now, 7, 'a')!
    assert.ok(days(next)! >= 7 && days(next)! < 7.25)
    assert.strictEqual(nextSourceRefresh(now, 0, 'a'), null)
  })

  it('keeps a page’s summary and claims after a small change that leaves every quote in place', () => {
    const content =
      'Acme serves 1,200 customers in 25 cities. New paragraph about the team.'
    const claims = [
      {
        claim: 'Acme has 1,200 customers.',
        quote: 'Acme serves 1,200 customers in 25 cities.'
      }
    ]
    const previous = {
      summary: 'Acme.',
      claims,
      chunkHashes: Array.from({ length: 10 }, (_, i) => `h${i}`)
    }
    const next = [...previous.chunkHashes.slice(0, 9), 'new']
    assert.deepStrictEqual(
      decideExtraction({
        pageType: 'about',
        content,
        previous,
        nextChunkHashes: next
      }),
      {
        action: 'keep',
        claims
      }
    )
    // Two new chunks in ten is too big a change.
    assert.strictEqual(
      decideExtraction({
        pageType: 'about',
        content,
        previous,
        nextChunkHashes: [...next.slice(0, 8), 'n1', 'n2']
      }).action,
      'extract'
    )
    // A quote no longer on the page.
    assert.strictEqual(
      decideExtraction({
        pageType: 'about',
        content: 'Something else entirely now.',
        previous,
        nextChunkHashes: next
      }).action,
      'extract'
    )
  })

  it('summarises low-value pages without AI, and new pages with it', () => {
    assert.strictEqual(
      decideExtraction({
        pageType: 'legal',
        content: 'x',
        previous: null,
        nextChunkHashes: ['a']
      }).action,
      'heuristic'
    )
    assert.strictEqual(
      decideExtraction({
        pageType: 'product',
        content: 'x',
        previous: null,
        nextChunkHashes: ['a']
      }).action,
      'extract'
    )
  })
})

describe('source settings', () => {
  it('fills in defaults and clamps values', () => {
    assert.deepStrictEqual(
      normalizeSourceSettings(
        'website',
        { maxPages: 9999, includePaths: ['products/', 'bad path'] },
        true
      ),
      {
        maxPages: 500,
        includePaths: ['/products'],
        excludePaths: [],
        refreshDays: 7,
        blogPostsKept: 30
      }
    )
    assert.strictEqual(
      normalizeSourceSettings('page', { maxPages: 50 }).maxPages,
      1
    )
    assert.strictEqual(normalizeSourceSettings('text', null).refreshDays, 0)
  })
})
