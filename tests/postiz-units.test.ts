import assert from 'node:assert'
import { createHmac } from 'node:crypto'
import { describe, it } from 'node:test'
import { matchChannel, profileLinkFacts, type MatchCandidate } from '../src/lib/publishing/channel-matching'
import {
  classifyPostizFailure,
  createPostNow,
  findPost,
  listIntegrations,
  provisionOrganization,
  signPostizJwt
} from '../src/lib/publishing/postiz/api'
import { postizPlatformOf, postizSettingsFor, toPostizHtml } from '../src/lib/publishing/postiz/networks'
import { toPostCheck } from '../src/lib/publishing/postiz/provider'
import { providerFor } from '../src/lib/publishing/provider'

/** Postiz's pure parts and its HTTP client against a stub: no database. */

const candidate = (over: Partial<MatchCandidate> & { id: string }): MatchCandidate => ({
  platform: 'linkedin',
  kind: 'personal',
  name: over.id,
  handle: null,
  usable: true,
  ...over
})
const none = new Set<string>()

describe('smart channel matching', () => {
  it('restores the saved mapping first', () => {
    const r = matchChannel([candidate({ id: 'A' }), candidate({ id: 'B' })], {
      platform: 'linkedin',
      profileLink: null,
      previousId: 'B',
      excluded: none,
      takenByOtherIdentity: none
    })
    assert.deepStrictEqual(r, { outcome: 'matched', id: 'B', reason: 'previous' })
  })

  it('matches the handle in the profile link, a person apart from a page', () => {
    const channels = [
      candidate({ id: 'P', kind: 'personal', handle: 'jane-doe' }),
      candidate({ id: 'C', kind: 'page', handle: 'acme' })
    ]
    const ctx = { platform: 'linkedin' as const, previousId: null, excluded: none, takenByOtherIdentity: none }
    assert.deepStrictEqual(
      matchChannel(channels, { ...ctx, profileLink: 'https://www.linkedin.com/in/jane-doe/' }),
      { outcome: 'matched', id: 'P', reason: 'profile' }
    )
    assert.deepStrictEqual(
      matchChannel(channels, { ...ctx, profileLink: 'linkedin.com/company/acme' }),
      { outcome: 'matched', id: 'C', reason: 'profile' }
    )
    // A page link never picks the person, even when it is the only person.
    assert.deepStrictEqual(
      matchChannel([candidate({ id: 'P', kind: 'personal', handle: 'x' })], {
        ...ctx,
        profileLink: 'https://linkedin.com/company/acme'
      }),
      { outcome: 'ambiguous', candidateIds: ['P'] }
    )
  })

  it('asks when several fit, never picks an excluded or another identity’s account', () => {
    const channels = [candidate({ id: 'A' }), candidate({ id: 'B' }), candidate({ id: 'C' })]
    const ctx = { platform: 'linkedin' as const, profileLink: null, previousId: null }
    assert.deepStrictEqual(
      matchChannel(channels, { ...ctx, excluded: none, takenByOtherIdentity: none }),
      { outcome: 'ambiguous', candidateIds: ['A', 'B', 'C'] }
    )
    assert.deepStrictEqual(
      matchChannel(channels, { ...ctx, excluded: new Set(['A']), takenByOtherIdentity: new Set(['B']) }),
      { outcome: 'matched', id: 'C', reason: 'only' }
    )
    assert.deepStrictEqual(
      matchChannel(channels, { ...ctx, excluded: new Set(['A', 'B', 'C']), takenByOtherIdentity: none }),
      { outcome: 'none' }
    )
    // The saved mapping is not restored when the user excluded it since.
    assert.deepStrictEqual(
      matchChannel([candidate({ id: 'A' })], { ...ctx, previousId: 'A', excluded: new Set(['A']), takenByOtherIdentity: none }),
      { outcome: 'none' }
    )
  })

  it('takes the one account just added, but not the only one when its handle differs', () => {
    const ctx = { platform: 'x' as const, previousId: null, excluded: none, takenByOtherIdentity: none }
    const xs = [
      candidate({ id: 'old', platform: 'x', kind: null }),
      candidate({ id: 'new', platform: 'x', kind: null })
    ]
    assert.deepStrictEqual(
      matchChannel(xs, { ...ctx, profileLink: null, justAdded: new Set(['new']) }),
      { outcome: 'matched', id: 'new', reason: 'new' }
    )
    assert.deepStrictEqual(
      matchChannel([candidate({ id: 'only', platform: 'x', kind: null, handle: 'someone_else' })], {
        ...ctx,
        profileLink: 'https://x.com/me'
      }),
      { outcome: 'ambiguous', candidateIds: ['only'] }
    )
    // Disabled accounts are never candidates.
    assert.deepStrictEqual(
      matchChannel([candidate({ id: 'off', platform: 'x', kind: null, usable: false })], { ...ctx, profileLink: null }),
      { outcome: 'none' }
    )
  })

  it('reads handles from profile links', () => {
    assert.deepStrictEqual(profileLinkFacts('https://x.com/@Me/'), { handle: 'me', kind: null })
    assert.deepStrictEqual(profileLinkFacts('https://www.threads.net/@me'), { handle: 'me', kind: null })
    assert.deepStrictEqual(profileLinkFacts('not a url at all ::'), { handle: null, kind: null })
  })
})

describe('Postiz networks and text', () => {
  it('maps Postiz identifiers onto networks', () => {
    assert.strictEqual(postizPlatformOf('linkedin-page'), 'linkedin')
    assert.strictEqual(postizPlatformOf('instagram-standalone'), 'instagram')
    assert.strictEqual(postizPlatformOf('tiktok'), null)
  })

  it('sends text as escaped paragraphs, so & < > arrive as typed', () => {
    assert.strictEqual(toPostizHtml('a < b & c\n\nnext'), '<p>a &lt; b &amp; c</p><p></p><p>next</p>')
  })

  it('fills the settings Postiz requires per network', () => {
    assert.deepStrictEqual(postizSettingsFor('x', {}), { who_can_reply_post: 'everyone' })
    assert.deepStrictEqual(postizSettingsFor('instagram', {}), { post_type: 'post' })
    assert.deepStrictEqual(postizSettingsFor('youtube', { video: { title: 'T'.repeat(150) } }), {
      title: 'T'.repeat(100),
      type: 'public',
      selfDeclaredMadeForKids: 'no'
    })
  })

  it('the registry gives Buffer by default and Postiz when asked', () => {
    assert.strictEqual(providerFor('x').via, 'Buffer')
    assert.strictEqual(providerFor('x', 'postiz').via, 'Postiz')
    // Same limits through either, so a post behaves alike.
    assert.strictEqual(providerFor('x').maxPostLength, providerFor('x', 'postiz').maxPostLength)
    assert.deepStrictEqual(providerFor('instagram').formats, providerFor('instagram', 'postiz').formats)
  })

  it('maps Postiz post states', () => {
    const base = { id: 'p', releaseURL: null, error: null, publishDate: null }
    assert.strictEqual(toPostCheck(null, 'X').state, 'pending')
    assert.strictEqual(toPostCheck({ ...base, state: 'QUEUE' }, 'X').state, 'pending')
    assert.strictEqual(toPostCheck({ ...base, state: 'PUBLISHED', releaseURL: 'https://x.com/1' }, 'X').url, 'https://x.com/1')
    // Out, only a comment failed: published, never retried.
    assert.strictEqual(toPostCheck({ ...base, state: 'ERROR', releaseURL: 'https://x.com/1' }, 'X').state, 'published')
    assert.strictEqual(toPostCheck({ ...base, state: 'ERROR', error: 'nope' }, 'X').state, 'failed')
  })
})

describe('Postiz HTTP client', () => {
  const stub = (respond: (url: string, init: RequestInit) => Response | Promise<Response>) => {
    const calls: Array<{ url: string; init: RequestInit }> = []
    const fetchFn = (async (input: string | URL, init: RequestInit = {}) => {
      calls.push({ url: String(input), init })
      return respond(String(input), init)
    }) as typeof fetch
    return { calls, fetchFn }
  }
  const ctx = (fetchFn: typeof fetch) => ({ baseUrl: 'https://postiz.test/api/', apiKey: 'ORG-KEY', fetchFn })

  it('sends the org key bare in Authorization, never anywhere else', async () => {
    const s = stub(() => Response.json([{ id: 'i1', identifier: 'x', name: 'Me', picture: '', disabled: false, profile: 'me' }]))
    const list = await listIntegrations(ctx(s.fetchFn))
    assert.strictEqual(s.calls[0]!.url, 'https://postiz.test/api/public/v1/integrations')
    assert.strictEqual((s.calls[0]!.init.headers as Record<string, string>).authorization, 'ORG-KEY')
    assert.deepStrictEqual(list[0], { id: 'i1', name: 'Me', identifier: 'x', picture: null, disabled: false, profile: 'me' })
  })

  it('classifies failures: only clear refusals of a create are safe, never a lost answer', async () => {
    const post = { integrationId: 'i1', values: [{ content: '<p>hi</p>', image: [] }], settings: {} }
    const codeOf = async (respond: () => Response | Promise<Response>) => {
      try {
        await createPostNow(ctx(stub(respond).fetchFn), post)
      } catch (err) {
        return { code: (err as { code: string }).code, retryable: (err as { retryable: boolean }).retryable }
      }
      return null
    }
    assert.deepStrictEqual(await codeOf(() => new Response('{}', { status: 429 })), { code: 'rate_limited', retryable: true })
    assert.deepStrictEqual(await codeOf(() => Response.json({ msg: 'bad settings' }, { status: 400 })), { code: 'rejected_by_platform', retryable: false })
    assert.deepStrictEqual(await codeOf(() => new Response('', { status: 502 })), { code: 'unknown_outcome', retryable: false })
    assert.deepStrictEqual(await codeOf(() => { throw new Error('timeout') }), { code: 'unknown_outcome', retryable: false })
    assert.deepStrictEqual(await codeOf(() => new Response('', { status: 401 })), { code: 'reauth_required', retryable: false })
    // 2xx without a post id: it was made, so it may be out.
    assert.deepStrictEqual(await codeOf(() => Response.json([])), { code: 'unknown_outcome', retryable: false })
    // Outside a create, an outage is retryable.
    assert.strictEqual(
      classifyPostizFailure({ status: 503 }, { create: false, name: 'X' }).retryable,
      true
    )
  })

  it('creates a post now and finds it by id in a date window', async () => {
    const s = stub((url, init) => {
      if (init.method === 'POST') return Response.json([{ postId: 'P1', integration: 'i1' }])
      return Response.json({ posts: [{ id: 'other', state: 'QUEUE' }, { id: 'P1', state: 'PUBLISHED', releaseURL: 'https://x.com/s/1', publishDate: '2026-12-08T10:00:00.000Z' }] })
    })
    const id = await createPostNow(ctx(s.fetchFn), { integrationId: 'i1', values: [{ content: '<p>hi</p>', image: [] }], settings: { who_can_reply_post: 'everyone' } })
    assert.strictEqual(id, 'P1')
    const body = JSON.parse(String(s.calls[0]!.init.body))
    assert.strictEqual(body.type, 'now')
    assert.strictEqual(body.shortLink, false)
    assert.deepStrictEqual(body.posts[0].integration, { id: 'i1' })
    const found = await findPost(ctx(s.fetchFn), 'P1')
    assert.strictEqual(found?.state, 'PUBLISHED')
    assert.match(s.calls[1]!.url, /\/public\/v1\/posts\?startDate=.*&endDate=/)
  })

  it('provisions an organization with an HS256 token Postiz can verify', async () => {
    const secret = 'postiz-jwt-secret-for-tests'
    const s = stub((_url, init) => {
      const params = JSON.parse(String(init.body)).params as string
      const [h, p, mac] = params.split('.')
      const expected = createHmac('sha256', secret).update(`${h}.${p}`).digest('base64url')
      if (mac !== expected) return Response.json({ success: false }, { status: 201 })
      const payload = JSON.parse(Buffer.from(p!, 'base64url').toString())
      // Only an opaque id and fixed names: nothing about the person.
      assert.deepStrictEqual(Object.keys(payload).sort(), ['iat', 'id', 'name', 'saasName'])
      return Response.json({ id: `org-${payload.id}`, apiKey: 'NEW-KEY' }, { status: 201 })
    })
    const org = await provisionOrganization({ baseUrl: 'https://postiz.test/api', jwtSecret: secret, fetchFn: s.fetchFn }, 'user-1')
    assert.deepStrictEqual(org, { id: 'org-user-1', apiKey: 'NEW-KEY' })
    assert.strictEqual(s.calls[0]!.url, 'https://postiz.test/api/enterprise/create-user')
    // A wrong secret: Postiz answers 2xx with success:false, which is refused.
    await assert.rejects(
      provisionOrganization({ baseUrl: 'https://postiz.test/api', jwtSecret: 'wrong-secret-xxxxxxx', fetchFn: s.fetchFn }, 'user-1'),
      /did not create the workspace/
    )
    assert.strictEqual(signPostizJwt({ a: 1 }, 's', 0).split('.').length, 3)
  })
})
