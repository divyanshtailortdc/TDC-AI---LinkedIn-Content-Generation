import assert from 'node:assert'
import { describe, it } from 'node:test'
import {
  profileCheckOf,
  researchIdentity,
  type LinkPickInput,
  type LinkPicks,
  type ResearchDeps
} from '../src/lib/ai/pipeline/identity-research'
import { sanitizeIdentitySetup } from '../src/lib/ai/skills/profile-setup/guard'
import {
  canonicalLinkedinUrl,
  guessEntity,
  ungroundedNumbers,
  type Entity,
  type SearchHit
} from '../src/lib/ai/skills/profile-setup/research'

const DESCRIPTION =
  'I am Priya Rao, founder of Ledgerly, a bookkeeping and month-end close service for direct-to-consumer brands in India. We help founders close their books in 5 days instead of 20.'

const company: Entity = { name: 'Ledgerly', kind: 'company', location: 'India' }

const hit = (url: string, title: string, snippet = ''): SearchHit => ({
  url,
  title,
  snippet
})

const entry = (
  field: string,
  value: string,
  kind = 'recommendation',
  source = ''
) => ({
  field,
  value,
  kind,
  source,
  confidence: 'high'
})

describe('recognizing the entity', () => {
  it('guesses the entity from common phrasings when no model is available', () => {
    assert.deepStrictEqual(guessEntity(DESCRIPTION), {
      name: 'Ledgerly',
      kind: 'company',
      confident: true
    })
    assert.deepStrictEqual(guessEntity(DESCRIPTION, 'personal'), {
      name: 'Priya Rao',
      kind: 'person',
      confident: true
    })
    assert.strictEqual(guessEntity('we make things'), null)
  })

  it('is not confident about a lone capitalized word after "I\'m"', () => {
    assert.strictEqual(
      guessEntity("I'm Passionate about design")?.confident,
      false
    )
  })

  it('keeps names joined by "&" and ends a name where the sentence ends', () => {
    // Regression: "Crumb & Co." was looked up as "Co", "I am Sam. I want" as "Sam. I".
    assert.deepStrictEqual(
      guessEntity('Crumb & Co. is a family-run sourdough bakery in Leeds.'),
      { name: 'Crumb & Co', kind: 'company', confident: true }
    )
    assert.deepStrictEqual(
      guessEntity('Hi, I am Sam. I want to post more on LinkedIn.'),
      { name: 'Sam', kind: 'person', confident: false }
    )
    assert.strictEqual(
      guessEntity("I'm Dr. Maya Okafor, a sports physiotherapist.")?.name,
      'Dr. Maya Okafor'
    )
  })
})

describe('LinkedIn URLs', () => {
  it('canonicalizes regional and tracking variants', () => {
    assert.strictEqual(
      canonicalLinkedinUrl('https://in.linkedin.com/company/Ledgerly/?trk=x')
        ?.url,
      'https://www.linkedin.com/company/ledgerly'
    )
    assert.strictEqual(
      canonicalLinkedinUrl('https://linkedin.com/jobs/view/1'),
      null
    )
    assert.strictEqual(
      canonicalLinkedinUrl('https://example.com/company/x'),
      null
    )
  })
})

describe('figures must come from the input', () => {
  const corpus = `${DESCRIPTION} Ledgerly runs month-end close for 40 D2C brands. Founded in 2021 in Bengaluru.`

  it('allows figures that appear in the description or a source', () => {
    assert.deepStrictEqual(
      ungroundedNumbers('Closes books in 5 days, not 20.', corpus),
      []
    )
    assert.deepStrictEqual(
      ungroundedNumbers('Serves 40 brands since 2021.', corpus),
      []
    )
    assert.deepStrictEqual(
      ungroundedNumbers('A B2B and Web3 service', corpus),
      []
    )
  })

  it('flags invented years, counts and percentages', () => {
    assert.deepStrictEqual(ungroundedNumbers('Founded in 2015', corpus), [
      '2015'
    ])
    assert.deepStrictEqual(ungroundedNumbers('Over 500 clients', corpus), [
      '500'
    ])
    assert.deepStrictEqual(ungroundedNumbers('Cuts costs by 30%', corpus), [
      '30%'
    ])
    // A percentage is never "small enough" to ignore.
    assert.deepStrictEqual(ungroundedNumbers('Saves 5% on fees', corpus), [
      '5%'
    ])
  })

  it('ignores single digits that count things', () => {
    assert.deepStrictEqual(ungroundedNumbers('A 3 step process', corpus), [])
  })
})

describe('researchIdentity: the AI picks, code checks the picks are copied from results', () => {
  const samsung: Entity = { name: 'Samsung', kind: 'company' }
  const SAMSUNG =
    'Samsung inspires the world and shapes the future with transformative ideas and technologies. For the latest news, please visit the Samsung Newsroom at http://news.samsung.com.'
  const results = {
    website: [
      hit('https://www.samsung.com/us/', 'Samsung US | Mobile | TV'),
      hit('https://news.samsung.com/global/', 'Samsung Global Newsroom'),
      hit('https://www.samsungmobilepress.com/', 'Samsung Mobile Press')
    ],
    linkedin: [
      hit(
        'https://in.linkedin.com/company/samsung-electronics?trk=x',
        'Samsung Electronics | LinkedIn'
      )
    ],
    background: [
      hit('https://www.samsung.com/us/', 'Samsung US | Mobile | TV'),
      hit(
        'https://www.forbes.com/companies/samsung-electronics/',
        'Samsung Electronics | Forbes'
      ),
      hit('https://www.wsj.com/samsung-profile', 'Samsung profile'),
      hit('https://www.ft.com/samsung', 'Samsung | FT')
    ]
  }
  const queries: string[] = []
  const search: ResearchDeps['search'] = async query => {
    queries.push(query)
    return query.includes('linkedin.com')
      ? results.linkedin
      : query.includes('official website')
        ? results.website
        : results.background
  }
  const pick = (
    url: string,
    reason = 'It fits the description.',
    confidence: 'high' | 'medium' = 'high'
  ) => ({ url, reason, confidence })
  const picked = (overrides: Partial<LinkPicks> = {}): LinkPicks => ({
    website: pick(
      'https://www.samsung.com',
      "The top results are Samsung's own regional sites."
    ),
    linkedin: pick('https://in.linkedin.com/company/samsung-electronics?trk=x'),
    background: [
      {
        url: 'https://www.forbes.com/companies/samsung-electronics/',
        reason: 'A company profile.'
      }
    ],
    ...overrides
  })
  const readable =
    (hosts: string[]): ResearchDeps['fetchPage'] =>
    async url =>
      hosts.includes(new URL(url).hostname)
        ? {
            status: { url, kind: 'web', status: 'fetched', title: 'page' },
            content: 'Samsung page text'
          }
        : {
            status: { url, kind: 'web', status: 'unavailable', reason: 'timeout' }
          }
  const run = (
    picks: LinkPicks | null,
    options: {
      fetchable?: string[]
      provided?: { websiteUrl?: string; linkedinUrl?: string }
      inputs?: LinkPickInput[]
      search?: ResearchDeps['search']
      checkProfileUrl?: ResearchDeps['checkProfileUrl']
    } = {}
  ) =>
    researchIdentity(
      { description: SAMSUNG, entity: samsung, provided: options.provided ?? {} },
      {
        searchConfigured: true,
        search: options.search ?? search,
        fetchPage: readable(options.fetchable ?? ['www.samsung.com', 'www.forbes.com']),
        pickLinks: async input => {
          options.inputs?.push(input)
          return picks
        },
        checkProfileUrl: options.checkProfileUrl
      }
    )

  it('gives the AI the description and every result once', async () => {
    const inputs: LinkPickInput[] = []
    await run(picked(), { inputs })
    assert.strictEqual(inputs.length, 1)
    assert.strictEqual(inputs[0]?.description, SAMSUNG)
    assert.deepStrictEqual(inputs[0]?.need, {
      website: true,
      linkedin: true,
      profiles: []
    })
    const urls = inputs[0]!.hits.map(h => h.url)
    assert.strictEqual(urls.filter(u => u === 'https://www.samsung.com/us/').length, 1)
    assert.ok(urls.includes('https://news.samsung.com/global/'))
  })

  it('keeps the website exactly as the results write its host', async () => {
    const result = await run(picked())
    assert.deepStrictEqual(result.verified.websiteUrl, {
      url: 'https://www.samsung.com',
      evidence: "The top results are Samsung's own regional sites.",
      confidence: 'high'
    })
    assert.strictEqual(
      result.verified.linkedinUrl?.url,
      'https://www.linkedin.com/company/samsung-electronics'
    )
    assert.deepStrictEqual(
      result.sources.map(s => [s.status.url, s.status.kind]),
      [
        ['https://www.samsung.com', 'web'],
        ['https://www.forbes.com/companies/samsung-electronics/', 'web']
      ]
    )
    assert.deepStrictEqual(result.notes, [])
  })

  it('takes the root of a result picked as the website, on the same host', async () => {
    // A regional page was picked; the Website URL is the site's homepage.
    for (const url of ['https://www.samsung.com/us/', 'https://www.samsung.com/']) {
      const result = await run(picked({ website: pick(url) }))
      assert.strictEqual(result.verified.websiteUrl?.url, 'https://www.samsung.com', url)
    }
  })

  it('never uses a link that is not among the results, an altered domain included', async () => {
    for (const url of [
      'https://samsung.com',
      'https://new.samsung.com',
      'https://www.samsung.com/about',
      'https://www.samsung.co.kr'
    ]) {
      const result = await run(picked({ website: pick(url) }))
      assert.strictEqual(result.verified.websiteUrl, undefined, url)
      assert.ok(
        result.notes.some(n => n.includes('was not among the search results')),
        url
      )
    }
    const linkedin = await run(
      picked({ linkedin: pick('https://www.linkedin.com/company/samsung') })
    )
    assert.strictEqual(linkedin.verified.linkedinUrl, undefined)
  })

  it('drops an inaccessible website instead of returning it, and notes why', async () => {
    const result = await run(picked(), { fetchable: ['www.forbes.com'] })
    assert.strictEqual(result.verified.websiteUrl, undefined)
    assert.ok(result.notes.some(n => n.startsWith('Website: no accessible site')))
    assert.deepStrictEqual(
      result.sources.map(s => s.status.url),
      ['https://www.forbes.com/companies/samsung-electronics/']
    )
  })

  it('falls back to the most similar accessible website when the primary pick is unavailable', async () => {
    const result = await run(
      picked({
        website: pick('https://www.samsungmobilepress.com/'),
        websiteAlternatives: [
          pick('https://www.samsung.com/us/', 'Fallback official site.', 'medium')
        ]
      }),
      { fetchable: ['www.samsung.com', 'www.forbes.com'] }
    )
    assert.strictEqual(result.verified.websiteUrl?.url, 'https://www.samsung.com')
    assert.strictEqual(result.verified.websiteUrl?.confidence, 'medium')
    assert.ok(result.sources.some(s => s.status.url === 'https://www.samsung.com'))
  })

  it('falls back to the exact result path when the host root is unavailable', async () => {
    const hostedResults = [
      hit('https://sites.google.com/view/samsung-demo', 'Samsung Demo')
    ]
    const result = await researchIdentity(
      { description: SAMSUNG, entity: samsung, provided: {} },
      {
        searchConfigured: true,
        search: async () => hostedResults,
        fetchPage: async url =>
          url === 'https://sites.google.com/view/samsung-demo'
            ? {
                status: { url, kind: 'web', status: 'fetched', title: 'Samsung Demo' },
                content: 'Demo site'
              }
            : {
                status: { url, kind: 'web', status: 'unavailable', reason: '404' }
              },
        pickLinks: async () =>
          picked({
            website: pick('https://sites.google.com/view/samsung-demo'),
            linkedin: pick(''),
            background: []
          })
      }
    )
    assert.strictEqual(
      result.verified.websiteUrl?.url,
      'https://sites.google.com/view/samsung-demo'
    )
  })

  it('drops an inaccessible LinkedIn page and falls back to the next accessible LinkedIn candidate', async () => {
    const linkedinHits = [
      hit('https://in.linkedin.com/company/samsung-old', 'Samsung Old | LinkedIn'),
      hit('https://in.linkedin.com/company/samsung-electronics?trk=x', 'Samsung Electronics | LinkedIn')
    ]
    const result = await run(
      picked({
        linkedin: pick('https://in.linkedin.com/company/samsung-old'),
        linkedinAlternatives: [
          pick('https://in.linkedin.com/company/samsung-electronics?trk=x', 'Current company page.')
        ]
      }),
      {
        search: async query =>
          query.includes('linkedin.com')
            ? linkedinHits
            : query.includes('official website')
              ? results.website
              : results.background,
        checkProfileUrl: async url =>
          url !== 'https://www.linkedin.com/company/samsung-old' ? 'live' : 'gone'
      }
    )
    assert.strictEqual(
      result.verified.linkedinUrl?.url,
      'https://www.linkedin.com/company/samsung-electronics'
    )

    const noneAccessible = await run(picked(), {
      checkProfileUrl: async () => 'gone'
    })
    assert.strictEqual(noneAccessible.verified.linkedinUrl, undefined)
    assert.ok(
      noneAccessible.notes.some(n => n.startsWith('LinkedIn: no accessible company page'))
    )
  })

  it("reads the website's links too, so its product pages can be read next", async () => {
    const calls: Array<[string, { links?: boolean } | undefined]> = []
    const links = [{ url: 'https://www.samsung.com/galaxy/', label: 'Galaxy' }]
    const result = await researchIdentity(
      { description: SAMSUNG, entity: samsung, provided: {} },
      {
        searchConfigured: true,
        search,
        fetchPage: async (url, options) => {
          calls.push([url, options])
          return {
            status: { url, kind: 'web', status: 'fetched', title: 'page' },
            content: 'Samsung page text',
            ...(options?.links ? { links } : {})
          }
        },
        pickLinks: async () => picked()
      }
    )
    // Only the website: a background page's links are someone else's.
    assert.deepStrictEqual(calls, [
      ['https://www.samsung.com', { links: true }],
      ['https://www.forbes.com/companies/samsung-electronics/', undefined]
    ])
    assert.deepStrictEqual(result.sources[0]?.links, links)
    assert.strictEqual(result.sources[1]?.links, undefined)
  })

  it('says so when the AI is not sure which site is theirs', async () => {
    const result = await run(
      picked({ website: pick('https://www.samsung.com', 'Likeliest of two.', 'medium') })
    )
    assert.strictEqual(result.verified.websiteUrl?.confidence, 'medium')
    assert.ok(result.notes.some(n => n.includes('likeliest of several')))
  })

  it('reads at most two accessible background pages from the results, never their own site', async () => {
    const result = await run(
      picked({
        background: [
          { url: 'https://www.samsung.com/us/', reason: 'Their site' },
          { url: 'https://www.samsung.com/uk/', reason: 'Not a result' },
          { url: 'https://www.wsj.com/samsung-profile', reason: 'Profile' },
          { url: 'https://www.ft.com/samsung', reason: 'Profile' },
          {
            url: 'https://www.forbes.com/companies/samsung-electronics/',
            reason: 'Profile'
          }
        ]
      }),
      { fetchable: ['www.ft.com', 'www.forbes.com'] }
    )
    assert.deepStrictEqual(
      result.sources.map(s => s.status.url),
      ['https://www.ft.com/samsung', 'https://www.forbes.com/companies/samsung-electronics/']
    )
  })

  it("reports what the AI could not find, in the AI's words", async () => {
    const result = await run(
      picked({
        website: pick('', 'Only a newsroom and press sites appeared.'),
        linkedin: pick('', '')
      })
    )
    assert.deepStrictEqual(result.verified, {})
    assert.deepStrictEqual(result.notes, [
      'LinkedIn: no company page for Samsung was found. Paste the URL if you have one.',
      'Website: no official site for Samsung was found (Only a newsroom and press sites appeared). Paste it if you have one.'
    ])
  })

  it('does not look for, or take, links the user already gave', async () => {
    queries.length = 0
    const inputs: LinkPickInput[] = []
    const result = await run(picked(), {
      inputs,
      provided: {
        websiteUrl: 'https://www.samsung.com',
        linkedinUrl: 'https://www.linkedin.com/company/samsung-electronics'
      }
    })
    assert.strictEqual(queries.length, 1, 'only the background search runs')
    assert.deepStrictEqual(inputs[0]?.need, { website: false, linkedin: false, profiles: [] })
    assert.deepStrictEqual(result.verified, {})
    assert.deepStrictEqual(result.notes, [])
  })

  it('reports a failed AI step instead of guessing', async () => {
    const result = await run(null)
    assert.deepStrictEqual(result.verified, {})
    assert.ok(result.notes[0]?.includes('could not be completed'))
  })

  it('says so when search finds nothing, without asking the AI', async () => {
    const inputs: LinkPickInput[] = []
    const result = await run(picked(), { inputs, search: async () => [] })
    assert.strictEqual(inputs.length, 0)
    assert.deepStrictEqual(result.verified, {})
    assert.ok(result.notes.some(n => n.startsWith('Website:')))
    assert.ok(result.notes.some(n => n.startsWith('LinkedIn:')))
  })

  const deps = (overrides: Partial<ResearchDeps> = {}): ResearchDeps => ({
    searchConfigured: true,
    search,
    fetchPage: readable([]),
    pickLinks: async () => picked(),
    ...overrides
  })

  it('reports plainly when search is not configured or nobody is named', async () => {
    const off = await researchIdentity(
      { description: DESCRIPTION, entity: company, provided: {} },
      deps({ searchConfigured: false })
    )
    assert.ok(off.notes[0]?.includes('not set up'))

    const unnamed = await researchIdentity(
      { description: 'we make things', entity: null, provided: {} },
      deps()
    )
    assert.ok(unnamed.notes[0]?.includes('nothing was searched'))
  })

  it('does not search for a person known only by a first name', async () => {
    // Regression: "Sam" verified sam.gov as the website.
    let searched = false
    const result = await researchIdentity(
      {
        description: 'Hi, I am Sam.',
        entity: { name: 'Sam', kind: 'person' },
        provided: {}
      },
      deps({
        search: async () => {
          searched = true
          return []
        }
      })
    )
    assert.strictEqual(searched, false)
    assert.deepStrictEqual(result.verified, {})
    assert.ok(result.notes[0]?.includes('Only a first name'))
  })
})

describe('researchIdentity: their accounts on the other platforms', () => {
  const zomato: Entity = { name: 'Zomato', kind: 'company', location: 'India' }
  const DESCRIPTION_Z =
    'Zomato is a food discovery and delivery platform that links people with restaurants across India.'
  const results: Record<string, SearchHit[]> = {
    instagram: [
      hit('https://www.instagram.com/zomato/p/C1x2y3/', 'Zomato on Instagram: "Order now"'),
      hit('https://www.instagram.com/zomatofans/', 'Zomato Fans (@zomatofans)')
    ],
    x: [hit('https://twitter.com/zomato/status/123', 'zomato on X')],
    facebook: [hit('https://www.facebook.com/zomato', 'Zomato | Facebook')],
    website: [hit('https://www.zomato.com/', 'Zomato: food delivery')]
  }
  const pick = (url: string, confidence: 'high' | 'medium' = 'high') => ({
    url,
    reason: 'The official account.',
    confidence
  })
  const run = (
    picks: Partial<LinkPicks>,
    options: {
      findProfiles?: Parameters<typeof researchIdentity>[0]['findProfiles']
      queries?: string[]
      inputs?: LinkPickInput[]
      siteLinks?: string[]
      checkProfileUrl?: ResearchDeps['checkProfileUrl']
    } = {}
  ) =>
    researchIdentity(
      {
        description: DESCRIPTION_Z,
        entity: zomato,
        provided: { linkedinUrl: 'https://www.linkedin.com/company/zomato' },
        findProfiles: options.findProfiles ?? ['instagram', 'x']
      },
      {
        searchConfigured: true,
        search: async query => {
          options.queries?.push(query)
          if (query.includes('instagram.com')) return results.instagram!
          if (query.includes('twitter.com')) return results.x!
          if (query.includes('facebook.com')) return results.facebook!
          if (query.includes('official website')) return results.website!
          return []
        },
        fetchPage: async (url, opts) => ({
          status: { url, kind: 'web', status: 'fetched', title: 'Zomato' },
          content: 'Zomato home',
          ...(opts?.links ? { links: [], platformLinks: options.siteLinks ?? [] } : {})
        }),
        pickLinks: async input => {
          options.inputs?.push(input)
          return {
            website: pick(''),
            linkedin: pick(''),
            background: [],
            ...picks
          }
        },
        checkProfileUrl: options.checkProfileUrl
      }
    )

  it("searches each platform asked for, and keeps the account a picked result is from", async () => {
    const queries: string[] = []
    const inputs: LinkPickInput[] = []
    const research = await run(
      {
        profiles: [
          { platform: 'instagram', ...pick('https://www.instagram.com/zomato/p/C1x2y3/') },
          { platform: 'x', ...pick('https://twitter.com/zomato/status/123', 'medium') }
        ]
      },
      { queries, inputs, findProfiles: ['linkedin', 'instagram', 'x'] }
    )
    assert.ok(queries.includes('site:instagram.com "Zomato"'))
    assert.ok(queries.includes('(site:x.com OR site:twitter.com) "Zomato"'))
    // LinkedIn has its own search, and was given here.
    assert.ok(!queries.some(q => q.includes('linkedin.com')))
    assert.deepStrictEqual(inputs[0]?.need.profiles, ['instagram', 'x'])
    assert.deepStrictEqual(research.profiles, {
      instagram: {
        url: 'https://www.instagram.com/zomato/',
        evidence: 'The official account.',
        confidence: 'high'
      },
      x: { url: 'https://x.com/zomato', evidence: 'The official account.', confidence: 'medium' }
    })
  })

  it('keeps no account that is not among the results, or not on its platform', async () => {
    const research = await run({
      profiles: [
        { platform: 'instagram', ...pick('https://www.instagram.com/zomato_official/') },
        { platform: 'x', ...pick('https://www.facebook.com/zomato') }
      ]
    })
    assert.deepStrictEqual(research.profiles, {})
  })

  it('prefers the accounts their own website links to', async () => {
    const research = await run(
      {
        website: pick('https://www.zomato.com'),
        profiles: [{ platform: 'instagram', ...pick('https://www.instagram.com/zomatofans/') }]
      },
      {
        siteLinks: [
          'https://twitter.com/intent/tweet?text=hi',
          'https://twitter.com/zomato',
          'https://www.instagram.com/zomato/'
        ]
      }
    )
    assert.deepStrictEqual(research.profiles, {
      instagram: {
        url: 'https://www.instagram.com/zomato/',
        evidence: 'Linked from https://www.zomato.com.',
        confidence: 'high'
      },
      x: {
        url: 'https://x.com/zomato',
        evidence: 'Linked from https://www.zomato.com.',
        confidence: 'high'
      }
    })
  })

  it('searches no platform when none is asked for', async () => {
    const queries: string[] = []
    const research = await run({}, { queries, findProfiles: [] })
    assert.strictEqual(queries.length, 2)
    assert.deepStrictEqual(research.profiles, {})
  })

  it('drops inaccessible social profiles and falls back to the next accessible candidate', async () => {
    const research = await run(
      {
        profiles: [
          { platform: 'instagram', ...pick('https://www.instagram.com/zomato/p/C1x2y3/') },
          { platform: 'instagram', ...pick('https://www.instagram.com/zomatofans/', 'medium') },
          { platform: 'x', ...pick('https://twitter.com/zomato/status/123') }
        ]
      },
      {
        checkProfileUrl: async url =>
          url === 'https://www.instagram.com/zomatofans/' ? 'live' : 'gone'
      }
    )
    assert.deepStrictEqual(research.profiles, {
      instagram: {
        url: 'https://www.instagram.com/zomatofans/',
        evidence: 'The official account.',
        confidence: 'medium'
      }
    })
  })

  it('skips inaccessible profile links found on the website instead of overwriting working search picks', async () => {
    const research = await run(
      {
        website: pick('https://www.zomato.com'),
        profiles: [
          { platform: 'instagram', ...pick('https://www.instagram.com/zomato/p/C1x2y3/') }
        ]
      },
      {
        siteLinks: [
          'https://twitter.com/zomato_dead',
          'https://www.instagram.com/zomatofans/'
        ],
        checkProfileUrl: async url =>
          url === 'https://www.instagram.com/zomato/' ? 'live' : 'gone'
      }
    )
    assert.deepStrictEqual(research.profiles, {
      instagram: {
        url: 'https://www.instagram.com/zomato/',
        evidence: 'The official account.',
        confidence: 'high'
      }
    })
  })
})

describe('researchIdentity: an account the platform will not confirm', () => {
  const zomato: Entity = { name: 'Zomato', kind: 'company', location: 'India' }
  const DESCRIPTION_Z = 'Zomato is a food delivery company in India.'
  const zomatoHits = [
    hit('https://www.zomato.com/', 'Zomato: food delivery'),
    hit('https://www.instagram.com/zomato/', 'Zomato (@zomato) • Instagram photos and videos')
  ]
  const research = (siteLinks: string[]) =>
    researchIdentity(
      {
        description: DESCRIPTION_Z,
        entity: zomato,
        provided: { linkedinUrl: 'https://www.linkedin.com/company/zomato' },
        findProfiles: ['instagram']
      },
      {
        searchConfigured: true,
        search: async () => zomatoHits,
        fetchPage: async (url, opts) => ({
          status: { url, kind: 'web', status: 'fetched', title: 'Zomato' },
          content: 'Zomato home',
          ...(opts?.links ? { links: [], platformLinks: siteLinks } : {})
        }),
        pickLinks: async () => ({
          website: { url: 'https://www.zomato.com/', reason: 'Their site.', confidence: 'high' },
          linkedin: { url: '', reason: '', confidence: 'high' },
          profiles: [
            {
              platform: 'instagram',
              url: 'https://www.instagram.com/zomato/',
              reason: 'The official account.',
              confidence: 'high'
            }
          ],
          background: []
        }),
        // Logged out, Instagram serves the same page for every handle.
        checkProfileUrl: async url =>
          /instagram\.com/.test(url) ? 'unconfirmed' : 'live'
      }
    )

  it('does not fill in an account only search found, and says why', async () => {
    const result = await research([])
    assert.deepStrictEqual(result.profiles, {})
    assert.ok(
      result.notes.some(
        n =>
          n.startsWith('Instagram: https://www.instagram.com/zomato/ came up in search') &&
          n.includes('not filled in')
      ),
      result.notes.join('\n')
    )
  })

  it('fills it in when their own website links to it', async () => {
    const result = await research(['https://www.instagram.com/zomato/'])
    assert.deepStrictEqual(result.profiles.instagram, {
      url: 'https://www.instagram.com/zomato/',
      evidence: 'Linked from https://www.zomato.com.',
      confidence: 'high'
    })
    assert.ok(!result.notes.some(n => n.startsWith('Instagram:')))
  })
})

describe('profileCheckOf: is the account there', () => {
  const check = (
    status: number,
    title?: string,
    extra: { finalUrl?: string; missing?: boolean } = {}
  ) =>
    profileCheckOf({
      requestedUrl: 'https://x.com/zomato',
      finalUrl: extra.finalUrl ?? 'https://x.com/zomato',
      status,
      title,
      missing: extra.missing
    })

  it("is live when the page names the account", () => {
    assert.strictEqual(check(200, 'zomato (@zomato) / X'), 'live')
    assert.strictEqual(check(200, 'Zomato | LinkedIn'), 'live')
    assert.strictEqual(check(200, 'Zomato - YouTube'), 'live')
  })

  it('is gone on a 404, a missing-account page, or a redirect to the front page', () => {
    assert.strictEqual(check(404, 'User Profile Not Found - X | 404 Error'), 'gone')
    assert.strictEqual(check(410), 'gone')
    assert.strictEqual(check(200, 'Zomato', { missing: true }), 'gone')
    assert.strictEqual(check(200, 'X', { finalUrl: 'https://x.com/' }), 'gone')
  })

  it("is unconfirmed when the platform will not say", () => {
    // Instagram and Threads serve this for every handle, real or not.
    assert.strictEqual(check(200, 'Instagram'), 'unconfirmed')
    assert.strictEqual(check(200, 'Threads'), 'unconfirmed')
    // Facebook answers logged-out visitors with an error page.
    assert.strictEqual(check(400, 'Error'), 'unconfirmed')
    assert.strictEqual(check(429), 'unconfirmed')
    assert.strictEqual(check(999), 'unconfirmed')
    assert.strictEqual(check(503), 'unconfirmed')
    assert.strictEqual(check(200, 'Sign Up | LinkedIn'), 'unconfirmed')
    assert.strictEqual(check(200, ''), 'unconfirmed')
    assert.strictEqual(
      check(200, 'Instagram', {
        finalUrl: 'https://www.instagram.com/accounts/login/?next=/zomato/'
      }),
      'unconfirmed'
    )
  })
})

describe('the guard enforces what research found', () => {
  const base = {
    description: DESCRIPTION,
    providedUrls: [] as string[],
    fetchedSources: [] as Array<{ url: string; content: string }>
  }
  const verifiedLinks = {
    websiteUrl: {
      url: 'https://ledgerly.in/',
      evidence: 'The page names Ledgerly.',
      confidence: 'high' as const
    },
    linkedinUrl: {
      url: 'https://www.linkedin.com/company/ledgerly',
      evidence: 'Search result names Ledgerly.',
      confidence: 'medium' as const
    }
  }

  it('never takes a typed social profile for the website', () => {
    const instagram = 'https://www.instagram.com/ledgerly/'
    const alone = sanitizeIdentitySetup(
      { profile: { fields: [entry('name', 'Ledgerly')] } },
      { ...base, providedUrls: [instagram] }
    )
    assert.strictEqual(alone.suggestions.profile.websiteUrl, undefined)
    const both = sanitizeIdentitySetup(
      { profile: { fields: [entry('name', 'Ledgerly')] } },
      { ...base, providedUrls: [instagram, 'https://ledgerly.in/'] }
    )
    assert.strictEqual(both.suggestions.profile.websiteUrl?.value, 'https://ledgerly.in/')
  })

  it('fills empty link fields with verified links, sourced to themselves', () => {
    const { suggestions } = sanitizeIdentitySetup(
      { profile: { fields: [entry('name', 'Ledgerly')] } },
      { ...base, verifiedLinks }
    )
    assert.strictEqual(
      suggestions.profile.websiteUrl?.value,
      'https://ledgerly.in/'
    )
    assert.strictEqual(
      suggestions.profile.websiteUrl?.source,
      'https://ledgerly.in/'
    )
    assert.strictEqual(suggestions.profile.websiteUrl?.kind, 'fact')
    assert.strictEqual(suggestions.profile.linkedinUrl?.confidence, 'medium')
  })

  it('drops a link the model invented, even one that looks right', () => {
    const { suggestions, warnings } = sanitizeIdentitySetup(
      {
        profile: {
          fields: [
            entry(
              'websiteUrl',
              'https://ledgerly-books.com',
              'fact',
              'description'
            )
          ]
        }
      },
      { ...base, verifiedLinks }
    )
    assert.strictEqual(
      suggestions.profile.websiteUrl?.value,
      'https://ledgerly.in/'
    )
    assert.ok(
      warnings.some(w => w.includes('neither provided by you nor verified'))
    )
  })

  it('checks that a link fits its field', () => {
    const user = [
      'https://ledgerly.in/',
      'https://www.linkedin.com/company/ledgerly'
    ]
    const { suggestions, warnings } = sanitizeIdentitySetup(
      {
        profile: {
          fields: [
            entry('linkedinUrl', 'https://ledgerly.in/', 'fact'),
            entry(
              'websiteUrl',
              'https://www.linkedin.com/company/ledgerly',
              'fact'
            )
          ]
        }
      },
      { ...base, providedUrls: user }
    )
    // The model put each link in the wrong field; neither slot keeps it.
    assert.ok(warnings.some(w => w.includes('not a LinkedIn profile')))
    assert.ok(warnings.some(w => w.includes('LinkedIn page, not a website')))
    // The links the user typed are sorted into the right fields instead.
    assert.strictEqual(suggestions.profile.linkedinUrl?.value, user[1])
    assert.strictEqual(suggestions.profile.websiteUrl?.value, user[0])
  })

  it('keeps the goal link to ones the user wrote, never a discovered page', () => {
    const { suggestions } = sanitizeIdentitySetup(
      { goals: { fields: [entry('targetUrl', 'https://ledgerly.in/')] } },
      { ...base, verifiedLinks }
    )
    assert.strictEqual(suggestions.goals.targetUrl, undefined)
  })

  it('lets a knowledge source be a page research read', () => {
    const url = 'https://yourstory.com/ledgerly'
    const { suggestions } = sanitizeIdentitySetup(
      {
        knowledge: {
          sources: [
            { url, title: 'Ledgerly raises seed', reason: 'Funding background' }
          ]
        }
      },
      {
        ...base,
        fetchedSources: [{ url, content: 'Ledgerly raised funding.' }],
        webSourceUrls: [url]
      }
    )
    assert.strictEqual(suggestions.knowledge.sources[0]?.url, url)
    assert.strictEqual(suggestions.knowledge.sources[0]?.accessible, true)
  })

  it('labels a page found by search differently from one the user gave', () => {
    const provided = 'https://ledgerly.in/'
    const found = 'https://yourstory.com/ledgerly'
    const { suggestions } = sanitizeIdentitySetup(
      { profile: { fields: [entry('name', 'Ledgerly')] } },
      {
        ...base,
        providedUrls: [provided],
        fetchedSources: [
          { url: provided, content: 'Ledgerly home page.' },
          { url: found, content: 'Ledgerly raised funding.' }
        ],
        webSourceUrls: [found]
      }
    )
    const reasonFor = (url: string) =>
      suggestions.knowledge.sources.find(s => s.url === url)?.reason
    assert.ok(reasonFor(provided)?.startsWith('A page you provided'))
    assert.ok(reasonFor(found)?.startsWith('Found by web search'))
  })

  it('removes only the sentences that state unbacked figures', () => {
    const { suggestions, warnings } = sanitizeIdentitySetup(
      {
        profile: {
          fields: [
            entry(
              'description',
              'Ledgerly closes books in 5 days instead of 20. The firm has served over 500 clients since 2012.'
            )
          ]
        }
      },
      base
    )
    assert.strictEqual(
      suggestions.profile.description?.value,
      'Ledgerly closes books in 5 days instead of 20.'
    )
    assert.ok(
      warnings.some(w => w.includes('figures that are not in your details'))
    )
  })

  it('leaves a field blank when all of it rests on invented figures', () => {
    const { suggestions } = sanitizeIdentitySetup(
      {
        goals: {
          fields: [entry('keyMessage', 'We cut month-end close time by 73%.')]
        }
      },
      base
    )
    assert.strictEqual(suggestions.goals.keyMessage, undefined)
  })

  it('accepts figures that a read page states', () => {
    const { suggestions } = sanitizeIdentitySetup(
      {
        profile: {
          fields: [
            entry(
              'description',
              'Ledgerly runs close for 40 brands, founded in 2021.'
            )
          ]
        }
      },
      {
        ...base,
        fetchedSources: [
          {
            url: 'https://ledgerly.in/',
            content:
              'We run month-end close for 40 D2C brands. Founded in 2021.'
          }
        ]
      }
    )
    assert.ok(suggestions.profile.description?.value.includes('40 brands'))
  })

  it("replaces the model's vague note about a link with the specific one", () => {
    const { suggestions } = sanitizeIdentitySetup(
      {
        profile: {
          fields: [entry('name', 'Ledgerly')],
          missing: ['Website URL: not provided', 'Founding year: not found']
        }
      },
      {
        ...base,
        researchNotes: [
          'Website: no official site for Ledgerly could be verified.'
        ]
      }
    )
    const missing = suggestions.profile.missing
    assert.ok(!missing.includes('Website URL: not provided'))
    assert.ok(missing.includes('Founding year: not found'))
    assert.ok(missing.some(m => m.startsWith('Website: no official site')))
  })

  it('reports what could not be verified under "missing"', () => {
    const { suggestions } = sanitizeIdentitySetup(
      { profile: { fields: [entry('name', 'Ledgerly')] } },
      {
        ...base,
        researchNotes: [
          'Website: no official site for Ledgerly could be verified.'
        ]
      }
    )
    assert.ok(
      suggestions.profile.missing.some(m =>
        m.startsWith('Website: no official site')
      )
    )
  })
})
