import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  authorizationUrl,
  exchangeCode,
  listSites,
  refreshAccess,
  searchAnalytics,
  SEARCH_CONSOLE_SCOPE,
  SearchConsoleError,
  type AnalyticsRow
} from '../src/lib/search-console/google'
import {
  normalizePageUrl,
  pickSite,
  queriesFor,
  searchLearningOf,
  searchSummary,
  siteCovers,
  totalsFor,
  utcDay
} from '../src/lib/search-console/match'

const OAUTH = { clientId: 'client', clientSecret: 'secret', redirectUri: 'https://app.test/api/integrations/search-console/callback' }

/** A fetch that answers each call in turn and records what was asked. */
function fakeFetch(...answers: Array<{ status?: number; body: unknown }>) {
  const calls: Array<{ url: string; init: RequestInit }> = []
  const impl = (async (url: string | URL, init: RequestInit = {}) => {
    calls.push({ url: String(url), init })
    const answer = answers.shift()
    if (!answer) throw new Error('unexpected call')
    return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200 })
  }) as typeof fetch
  return { impl, calls }
}

const idToken = (claims: object) =>
  `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.y`

describe('Search Console addresses', () => {
  it('compares pages the way Google spells them', () => {
    assert.strictEqual(normalizePageUrl('https://www.Example.com/blog/post/?utm_source=x#top'), 'example.com/blog/post')
    assert.strictEqual(normalizePageUrl('http://example.com/blog/post'), 'example.com/blog/post')
    assert.strictEqual(normalizePageUrl('ftp://example.com/x'), null)
    assert.strictEqual(normalizePageUrl('not a url'), null)
    assert.strictEqual(normalizePageUrl(null), null)
  })

  it('knows which property covers a page', () => {
    assert.ok(siteCovers('sc-domain:example.com', 'https://blog.example.com/a'))
    assert.ok(siteCovers('sc-domain:example.com', 'https://www.example.com/a'))
    assert.ok(!siteCovers('sc-domain:example.com', 'https://notexample.com/a'))
    assert.ok(siteCovers('https://www.example.com/blog/', 'https://example.com/blog/a'))
    assert.ok(!siteCovers('https://www.example.com/blog/', 'https://example.com/blogger/a'))
    assert.ok(!siteCovers('https://www.example.com/', 'https://other.com/'))
  })

  it('picks the property most blogs are on, a domain property on a tie', () => {
    const urls = ['https://example.com/blog/a', 'https://example.com/blog/b', 'https://other.com/x']
    assert.strictEqual(pickSite(['https://other.com/', 'https://example.com/'], urls), 'https://example.com/')
    assert.strictEqual(pickSite(['https://www.example.com/', 'sc-domain:example.com'], urls), 'sc-domain:example.com')
    assert.strictEqual(pickSite(['https://elsewhere.org/'], urls), null)
    assert.strictEqual(pickSite([], urls), null)
  })

  it("adds up a page's rows however Google spelled it", () => {
    const rows: AnalyticsRow[] = [
      { keys: ['https://www.example.com/blog/a/'], clicks: 3, impressions: 100, ctr: 0.03, position: 6 },
      { keys: ['https://example.com/blog/a'], clicks: 1, impressions: 300, ctr: 0.003, position: 10 },
      { keys: ['https://example.com/blog/b'], clicks: 50, impressions: 50, ctr: 1, position: 1 }
    ]
    assert.deepStrictEqual(totalsFor('https://example.com/blog/a', rows), {
      clicks: 4,
      impressions: 400,
      ctr: 0.01,
      position: 9
    })
    assert.deepStrictEqual(totalsFor('https://example.com/blog/c', rows), {
      clicks: 0,
      impressions: 0,
      ctr: null,
      position: null
    })
  })

  it('lists the searches that showed a page, most clicks first', () => {
    const rows: AnalyticsRow[] = [
      { keys: ['https://example.com/a', 'b search'], clicks: 0, impressions: 90, ctr: 0, position: 12 },
      { keys: ['https://example.com/a', 'a search'], clicks: 2, impressions: 10, ctr: 0.2, position: 3 },
      { keys: ['https://example.com/a/', 'a search'], clicks: 1, impressions: 10, ctr: 0.1, position: 5 },
      { keys: ['https://example.com/other', 'c search'], clicks: 9, impressions: 9, ctr: 1, position: 1 },
      { keys: ['https://example.com/a', ' '], clicks: 9, impressions: 9, ctr: 1, position: 1 }
    ]
    assert.deepStrictEqual(queriesFor('https://example.com/a', rows), [
      { query: 'a search', clicks: 3, impressions: 20, position: 4 },
      { query: 'b search', clicks: 0, impressions: 90, position: 12 }
    ])
    assert.strictEqual(queriesFor('https://example.com/a', rows, 1).length, 1)
  })

  it('counts days back in UTC', () => {
    assert.strictEqual(utcDay(new Date('2026-12-23T01:00:00Z'), 2), '2026-12-21')
  })

  it('sums a blog up in a line, only for its own address', () => {
    const row = { pageUrl: 'https://example.com/a', impressions: 1234, clicks: 1, position: 8.26 }
    assert.strictEqual(
      searchSummary(row, 'https://www.example.com/a/'),
      '1.2k\u00a0impressions · 1\u00a0click · position\u00a08.3 in Google search, last 4 weeks'
    )
    assert.strictEqual(searchSummary(row, 'https://example.com/moved'), null)
    assert.strictEqual(searchSummary({ ...row, impressions: 0 }, 'https://example.com/a'), null)
  })
})

describe('what blog planning learns from search', () => {
  const q = (query: string, clicks: number, impressions: number) => ({ query, clicks, impressions, position: 5 })
  const rows = [
    { blogId: 'this', pageUrl: 'https://example.com/this', title: 'This one', url: 'https://example.com/this', queries: [q('own', 2, 20), q('unseen', 0, 0)] },
    { blogId: 'b', pageUrl: 'https://example.com/b', title: 'Blog B', url: 'https://example.com/b', queries: [q('shared', 1, 10), q('b only', 5, 50)] },
    { blogId: 'c', pageUrl: 'https://example.com/c', title: 'Blog C', url: 'https://example.com/c', queries: [q('Shared', 3, 5)] },
    { blogId: 'd', pageUrl: 'https://example.com/d', title: '  ', url: 'https://example.com/d', queries: [q('untitled', 9, 90)] }
  ]

  it("keeps this blog's searches and the best blog for each other search", () => {
    const learning = searchLearningOf(rows, { id: 'this', publishedUrl: 'https://www.example.com/this/' })!
    assert.deepStrictEqual(learning.page, [q('own', 2, 20)])
    assert.deepStrictEqual(
      learning.site.map(s => [s.query, s.title]),
      [
        ['b only', 'Blog B'],
        ['Shared', 'Blog C']
      ]
    )
  })

  it("leaves out this blog's numbers once its address changed, and is null with nothing", () => {
    const moved = searchLearningOf(rows, { id: 'this', publishedUrl: 'https://example.com/new-address' })!
    assert.deepStrictEqual(moved.page, [])
    assert.strictEqual(searchLearningOf([], { id: null, publishedUrl: null }), null)
    assert.strictEqual(searchLearningOf([rows[0]!], { id: 'this', publishedUrl: null }), null)
  })
})

describe("Google's side of Search Console", () => {
  it('asks for read-only search data, offline, with PKCE', () => {
    const url = new URL(authorizationUrl(OAUTH, 'state-1', 'challenge-1'))
    assert.strictEqual(url.origin + url.pathname, 'https://accounts.google.com/o/oauth2/v2/auth')
    assert.strictEqual(url.searchParams.get('scope'), `openid email ${SEARCH_CONSOLE_SCOPE}`)
    assert.strictEqual(url.searchParams.get('access_type'), 'offline')
    assert.strictEqual(url.searchParams.get('code_challenge'), 'challenge-1')
    assert.strictEqual(url.searchParams.get('code_challenge_method'), 'S256')
    assert.strictEqual(url.searchParams.get('state'), 'state-1')
    assert.strictEqual(url.searchParams.get('redirect_uri'), OAUTH.redirectUri)
  })

  it('exchanges the code for a lasting connection and reads the email', async () => {
    const { impl, calls } = fakeFetch({
      body: {
        access_token: 'at',
        refresh_token: 'rt',
        expires_in: 3600,
        scope: `openid ${SEARCH_CONSOLE_SCOPE} email`,
        id_token: idToken({ email: 'owner@example.com' })
      }
    })
    const got = await exchangeCode(OAUTH, 'code-1', 'verifier-1', impl)
    assert.strictEqual(got.refreshToken, 'rt')
    assert.strictEqual(got.email, 'owner@example.com')
    const sent = new URLSearchParams(String(calls[0]!.init.body))
    assert.strictEqual(sent.get('code_verifier'), 'verifier-1')
    assert.strictEqual(sent.get('grant_type'), 'authorization_code')
  })

  it('refuses a connection without Search Console access or a refresh token', async () => {
    await assert.rejects(
      exchangeCode(OAUTH, 'c', 'v', fakeFetch({ body: { access_token: 'at', refresh_token: 'rt', scope: 'openid email' } }).impl),
      (err: unknown) => err instanceof SearchConsoleError && err.kind === 'permission'
    )
    await assert.rejects(
      exchangeCode(OAUTH, 'c', 'v', fakeFetch({ body: { access_token: 'at', scope: SEARCH_CONSOLE_SCOPE } }).impl),
      (err: unknown) => err instanceof SearchConsoleError && err.kind === 'auth'
    )
  })

  it('treats a revoked refresh token as needing to connect again', async () => {
    await assert.rejects(
      refreshAccess(OAUTH, 'rt', fakeFetch({ status: 400, body: { error: 'invalid_grant' } }).impl),
      (err: unknown) => err instanceof SearchConsoleError && err.kind === 'auth'
    )
    await assert.rejects(
      refreshAccess(OAUTH, 'rt', fakeFetch({ status: 500, body: {} }).impl),
      (err: unknown) => err instanceof SearchConsoleError && err.kind === 'failed'
    )
    const ok = await refreshAccess(OAUTH, 'rt', fakeFetch({ body: { access_token: 'fresh', expires_in: 60 } }).impl)
    assert.strictEqual(ok.accessToken, 'fresh')
  })

  it('lists only verified properties', async () => {
    const { impl, calls } = fakeFetch({
      body: {
        siteEntry: [
          { siteUrl: 'sc-domain:example.com', permissionLevel: 'siteOwner' },
          { siteUrl: 'https://nope.com/', permissionLevel: 'siteUnverifiedUser' },
          { siteUrl: 'https://a.com/', permissionLevel: 'siteRestrictedUser' }
        ]
      }
    })
    assert.deepStrictEqual(await listSites('at', impl), ['https://a.com/', 'sc-domain:example.com'])
    assert.strictEqual((calls[0]!.init.headers as Record<string, string>).authorization, 'Bearer at')
  })

  it('queries search analytics for the property, and names refusals', async () => {
    const { impl, calls } = fakeFetch({ body: { rows: [{ keys: ['p'], clicks: 1, impressions: 2, ctr: 0.5, position: 3 }] } })
    const rows = await searchAnalytics('at', 'sc-domain:example.com', { startDate: '2026-11-24', endDate: '2026-12-21', dimensions: ['page'] }, impl)
    assert.strictEqual(rows.length, 1)
    assert.ok(calls[0]!.url.endsWith('/sites/sc-domain%3Aexample.com/searchAnalytics/query'), calls[0]!.url)
    assert.deepStrictEqual(JSON.parse(String(calls[0]!.init.body)), {
      rowLimit: 5000,
      startDate: '2026-11-24',
      endDate: '2026-12-21',
      dimensions: ['page']
    })
    for (const [status, kind] of [
      [401, 'auth'],
      [403, 'permission'],
      [429, 'rate_limited'],
      [500, 'failed']
    ] as const) {
      await assert.rejects(
        searchAnalytics('at', 's', { startDate: 'a', endDate: 'b', dimensions: ['page'] }, fakeFetch({ status, body: {} }).impl),
        (err: unknown) => err instanceof SearchConsoleError && err.kind === kind
      )
    }
  })
})
