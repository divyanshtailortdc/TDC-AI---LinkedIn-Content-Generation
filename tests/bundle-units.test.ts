import assert from 'node:assert'
import { createHmac } from 'node:crypto'
import { describe, it } from 'node:test'
import {
  classifyBundleFailure,
  createConnectUrl,
  createPost,
  disconnectAccount,
  getAccountByType,
  getTeamAccounts,
  toPostState,
  verifyWebhookSignature
} from '../src/lib/publishing/bundle/api'
import {
  bundlePlatformOf,
  connectErrorKind,
  connectExtrasFor,
  needsChannel,
  reconnectsInPlace
} from '../src/lib/publishing/bundle/networks'
import { bundlePostData, decodeUpload, referenceKeyOf, toPostCheck } from '../src/lib/publishing/bundle/provider'
import { providerFor, type BundleConfig, type ProviderContext } from '../src/lib/publishing/provider'

/** Bundle.social's pure parts and its HTTP client against a stub: no database. */

const stub = (respond: (url: string, init: RequestInit) => Response | Promise<Response>) => {
  const calls: Array<{ url: string; init: RequestInit }> = []
  const fetchFn = (async (input: string | URL, init: RequestInit = {}) => {
    calls.push({ url: String(input), init })
    return respond(String(input), init)
  }) as typeof fetch
  return { calls, fetchFn }
}
const ctx = (fetchFn: typeof fetch) => ({ baseUrl: 'https://bundle.test/', apiKey: 'APP-KEY', fetchFn })
const codeOf = async (p: Promise<unknown>) => {
  try {
    await p
  } catch (err) {
    return (err as { code?: string }).code ?? String(err)
  }
  return null
}

describe('Bundle webhook signatures', () => {
  const secret = 'whsec-test'
  const body = JSON.stringify({ type: 'post.published', data: { id: 'P1' } })
  const good = createHmac('sha256', secret).update(body).digest('hex')

  it('accepts the hex HMAC-SHA256 of the raw body and nothing else', () => {
    assert.strictEqual(verifyWebhookSignature(body, good, secret), true)
    assert.strictEqual(verifyWebhookSignature(body, good.toUpperCase(), secret), true)
    assert.strictEqual(verifyWebhookSignature(`${body} `, good, secret), false)
    assert.strictEqual(verifyWebhookSignature(body, good, 'other-secret'), false)
    assert.strictEqual(verifyWebhookSignature(body, null, secret), false)
    assert.strictEqual(verifyWebhookSignature(body, 'abc', secret), false)
    assert.strictEqual(verifyWebhookSignature(body, `sha256=${good}`, secret), false)
  })
})

describe('Bundle failures', () => {
  it('classifies answers into the engine’s codes', () => {
    assert.strictEqual(classifyBundleFailure({ status: 400, type: 'RECONNECT_REQUIRED' }).code, 'reauth_required')
    assert.strictEqual(classifyBundleFailure({ status: 401 }).code, 'missing_permission')
    assert.strictEqual(classifyBundleFailure({ status: 403 }).code, 'missing_permission')
    const limited = classifyBundleFailure({ status: 429, retryAfterMs: 5000 })
    assert.strictEqual(limited.code, 'rate_limited')
    assert.strictEqual(limited.retryable, true)
    assert.strictEqual(classifyBundleFailure({ status: 404 }).code, 'not_connected')
    assert.strictEqual(classifyBundleFailure({ status: 422, message: 'too long' }).code, 'rejected_by_platform')
    const down = classifyBundleFailure({ status: 503 })
    assert.strictEqual(down.code, 'platform_unavailable')
    assert.strictEqual(down.retryable, true)
    assert.strictEqual(classifyBundleFailure({}).code, 'platform_unavailable')
  })

  it('a 401 message never blames the customer or echoes the key', () => {
    const err = classifyBundleFailure({ status: 401, message: 'bad key APP-KEY' })
    assert.doesNotMatch(err.message, /APP-KEY/)
    assert.match(err.message, /contact support/)
  })
})

describe('Bundle HTTP client', () => {
  it('sends the app key only in x-api-key, and refuses redirects', async () => {
    const s = stub(() => Response.json({ url: 'https://www.linkedin.com/oauth/x' }))
    const url = await createConnectUrl(ctx(s.fetchFn), {
      type: 'LINKEDIN',
      teamId: 'T1',
      redirectUrl: 'https://app.test/cb',
      extras: { type: 'EVIL', teamId: 'OTHER' }
    })
    assert.strictEqual(url, 'https://www.linkedin.com/oauth/x')
    const call = s.calls[0]!
    assert.strictEqual(call.url, 'https://bundle.test/api/v1/social-account/connect')
    assert.strictEqual((call.init.headers as Record<string, string>)['x-api-key'], 'APP-KEY')
    assert.strictEqual(call.init.redirect, 'error')
    // Extras never override the type or the team.
    const body = JSON.parse(String(call.init.body))
    assert.strictEqual(body.type, 'LINKEDIN')
    assert.strictEqual(body.teamId, 'T1')
    assert.doesNotMatch(call.url, /APP-KEY/)
  })

  it('refuses a sign-in link that is not https', async () => {
    const s = stub(() => Response.json({ url: 'javascript:alert(1)' }))
    assert.strictEqual(
      await codeOf(createConnectUrl(ctx(s.fetchFn), { type: 'TWITTER', teamId: 'T1', redirectUrl: 'https://a/b' })),
      'platform_unavailable'
    )
  })

  it('keeps only the asked team’s accounts', async () => {
    const s = stub(() =>
      Response.json({
        id: 'T1',
        socialAccounts: [
          { id: 'a1', type: 'TWITTER', teamId: 'T1', username: 'me', avatarUrl: 'https://img/a' },
          { id: 'a2', type: 'LINKEDIN', teamId: 'T2', username: 'someone' },
          { id: 'a3', type: 'FACEBOOK', teamId: 'T1', deletedAt: '2026-01-01' },
          { id: 'a4', type: 'FACEBOOK', teamId: 'T1', channels: [{ id: 'pg1', name: 'Page' }, { name: 'no id' }], deleteOn: '2026-12-20T00:00:00Z' }
        ]
      })
    )
    const accounts = await getTeamAccounts(ctx(s.fetchFn), 'T1')
    assert.deepStrictEqual(accounts.map(a => a.id), ['a1', 'a4'])
    assert.deepStrictEqual(accounts[1]!.channels, [{ id: 'pg1', name: 'Page', username: null, avatarUrl: null }])
    assert.ok(accounts[1]!.deleteOn instanceof Date)
  })

  it('reads an account by type, none on 404, never another team’s', async () => {
    assert.strictEqual(await getAccountByType(ctx(stub(() => new Response('', { status: 404 })).fetchFn), 'TWITTER', 'T1'), null)
    // What Bundle really answers for a team without that account.
    const none = () => Response.json({ statusCode: 400, message: 'Team does not have a Instagram account' }, { status: 400 })
    assert.strictEqual(await getAccountByType(ctx(stub(none).fetchFn), 'INSTAGRAM', 'T1'), null)
    assert.strictEqual(
      await codeOf(getAccountByType(ctx(stub(() => Response.json({ message: 'type must be valid' }, { status: 400 })).fetchFn), 'INSTAGRAM', 'T1')),
      'rejected_by_platform'
    )
    assert.strictEqual(
      await getAccountByType(ctx(stub(() => Response.json({ id: 'a', type: 'TWITTER', teamId: 'T2' })).fetchFn), 'TWITTER', 'T1'),
      null
    )
    assert.strictEqual(
      await codeOf(getAccountByType(ctx(stub(() => new Response('', { status: 500 })).fetchFn), 'TWITTER', 'T1')),
      'platform_unavailable'
    )
  })

  it('disconnecting an account already gone is done', async () => {
    await disconnectAccount(ctx(stub(() => new Response('', { status: 404 })).fetchFn), 'TWITTER', 'T1')
    await disconnectAccount(ctx(stub(() => Response.json({ message: 'Team does not have a Twitter account' }, { status: 400 })).fetchFn), 'TWITTER', 'T1')
    assert.strictEqual(
      await codeOf(disconnectAccount(ctx(stub(() => new Response('', { status: 403 })).fetchFn), 'TWITTER', 'T1')),
      'missing_permission'
    )
  })
})

describe('Bundle post creation is idempotent by reference key', () => {
  const post = {
    teamId: 'T1',
    title: 't',
    referenceKey: 'tdc-pub-1',
    postDate: new Date().toISOString(),
    socialAccountTypes: ['TWITTER'],
    data: { TWITTER: { text: 'hi' } }
  }
  const existing = { id: 'P1', teamId: 'T1', status: 'SCHEDULED' }

  it('creates with status SCHEDULED', async () => {
    const s = stub(() => Response.json(existing))
    const state = await createPost(ctx(s.fetchFn), post)
    assert.strictEqual(state.id, 'P1')
    const body = JSON.parse(String(s.calls[0]!.init.body))
    assert.strictEqual(body.status, 'SCHEDULED')
    assert.strictEqual(body.referenceKey, 'tdc-pub-1')
  })

  it('a 409 fetches the post an earlier attempt made', async () => {
    const s = stub(url =>
      url.includes('/reference-key/') ? Response.json(existing) : Response.json({ message: 'exists' }, { status: 409 })
    )
    assert.strictEqual((await createPost(ctx(s.fetchFn), post)).id, 'P1')
    assert.strictEqual(s.calls[1]!.url, 'https://bundle.test/api/v1/post/reference-key/tdc-pub-1')
  })

  it('no answer: finds it if made, else fails retryable (safe to resend)', async () => {
    let made = false
    const found = stub(url => {
      if (url.includes('/reference-key/')) return made ? Response.json(existing) : new Response('', { status: 404 })
      made = true
      throw new Error('socket hang up')
    })
    assert.strictEqual((await createPost(ctx(found.fetchFn), post)).id, 'P1')

    const lost = stub(url => {
      if (url.includes('/reference-key/')) return new Response('', { status: 404 })
      throw new Error('timeout')
    })
    try {
      await createPost(ctx(lost.fetchFn), post)
      assert.fail('should throw')
    } catch (err) {
      assert.strictEqual((err as { code: string }).code, 'platform_unavailable')
      assert.strictEqual((err as { retryable: boolean }).retryable, true)
    }
  })

  it('a clear refusal is not looked up again', async () => {
    const s = stub(() => Response.json({ message: 'bad data' }, { status: 400 }))
    assert.strictEqual(await codeOf(createPost(ctx(s.fetchFn), post)), 'rejected_by_platform')
    assert.strictEqual(s.calls.length, 1)
  })
})

describe('Bundle post states', () => {
  const state = (over: Record<string, unknown>) => toPostState({ id: 'P1', teamId: 'T1', status: 'SCHEDULED', ...over })

  it('maps statuses: published only on POSTED, "may be out" is never a plain failure', () => {
    assert.strictEqual(toPostCheck(state({}), 'TWITTER', 'X', 'T1').state, 'pending')
    assert.strictEqual(toPostCheck(state({ status: 'PROCESSING' }), 'TWITTER', 'X', 'T1').state, 'pending')
    assert.strictEqual(toPostCheck(state({ status: 'RETRYING' }), 'TWITTER', 'X', 'T1').state, 'pending')
    const posted = toPostCheck(
      state({ status: 'POSTED', postedDate: '2026-12-10T10:00:00Z', externalData: { TWITTER: { id: '9', permalink: 'https://x.com/me/status/9' } } }),
      'TWITTER',
      'X',
      'T1'
    )
    assert.strictEqual(posted.state, 'published')
    assert.strictEqual(posted.url, 'https://x.com/me/status/9')
    assert.ok(posted.publishedAt instanceof Date)

    const refused = toPostCheck(
      state({ status: 'ERROR', errorsVerbose: { TWITTER: { code: 'X:DUPLICATE', userFacingMessage: 'Duplicate post' } } }),
      'TWITTER',
      'X',
      'T1'
    )
    assert.strictEqual(refused.state, 'failed')
    assert.strictEqual(refused.errorCode, undefined)
    assert.match(refused.error!, /Duplicate post/)

    const interrupted = toPostCheck(
      state({ status: 'ERROR', errorsVerbose: { TWITTER: { code: 'PUBLISH:INTERRUPTED' } } }),
      'TWITTER',
      'X',
      'T1'
    )
    assert.strictEqual(interrupted.errorCode, 'unknown_outcome')
    assert.strictEqual(toPostCheck(state({ status: 'DELETED' }), 'TWITTER', 'X', 'T1').errorCode, 'unknown_outcome')
    assert.strictEqual(toPostCheck(state({ status: 'DRAFT' }), 'TWITTER', 'X', 'T1').state, 'failed')
    assert.strictEqual(toPostCheck(null, 'TWITTER', 'X', 'T1').errorCode, 'unknown_outcome')
  })

  it('never reads another team’s post', () => {
    const check = toPostCheck(state({ status: 'POSTED', teamId: 'T2' }), 'TWITTER', 'X', 'T1')
    assert.strictEqual(check.state, 'failed')
    assert.strictEqual(check.errorCode, 'unknown_outcome')
  })
})

describe('Bundle networks and post data', () => {
  it('maps types and connect options', () => {
    assert.strictEqual(bundlePlatformOf('TWITTER'), 'x')
    assert.strictEqual(bundlePlatformOf('TIKTOK'), null)
    assert.strictEqual(needsChannel('FACEBOOK'), true)
    assert.strictEqual(needsChannel('INSTAGRAM'), false)
    assert.strictEqual(reconnectsInPlace('INSTAGRAM'), true)
    assert.strictEqual(reconnectsInPlace('LINKEDIN'), false)
    assert.deepStrictEqual(connectExtrasFor('INSTAGRAM', true), {
      instagramConnectionMethod: 'INSTAGRAM',
      disableAutoLogin: true,
      reconnect: true
    })
    assert.deepStrictEqual(connectExtrasFor('LINKEDIN'), {})
  })

  it('reads callback error codes without echoing them', () => {
    assert.strictEqual(connectErrorKind('facebook-not-enough-permissions'), 'missing_permission')
    assert.strictEqual(connectErrorKind('facebook-not-enough-pages'), 'no_pages')
    assert.strictEqual(connectErrorKind('youtube-not-enough-channels'), 'no_pages')
    assert.strictEqual(connectErrorKind('instagram-not-professional-account'), 'not_professional')
    assert.strictEqual(connectErrorKind('<script>'), 'failed')
    assert.strictEqual(connectErrorKind(null), 'failed')
  })

  it('builds each network’s data', () => {
    const img = (n: number) => Array.from({ length: n }, (_, i) => ({ uploadId: `u${i}`, altText: i === 0 ? 'alt' : null }))
    assert.deepStrictEqual(bundlePostData('x', { text: 'hi', images: [], video: null }), { text: 'hi' })
    assert.deepStrictEqual(bundlePostData('instagram', { text: 'c', images: img(1), video: null }), {
      type: 'POST',
      text: 'c',
      uploadIds: ['u0'],
      altText: 'alt'
    })
    const carousel = bundlePostData('instagram', { text: 'c', images: img(3), video: null })
    assert.deepStrictEqual(carousel.uploadIds, ['u0', 'u1', 'u2'])
    assert.strictEqual((carousel.carouselItems as unknown[]).length, 3)
    const reel = bundlePostData('instagram', { text: 'c', images: [], video: { uploadId: 'v', title: null, aiGenerated: true } })
    assert.strictEqual(reel.type, 'REEL')
    assert.strictEqual(reel.isAiGenerated, true)
    const short = bundlePostData('youtube', { text: 'Title line\nmore', images: [], video: { uploadId: 'v', title: null, aiGenerated: false } })
    assert.strictEqual(short.type, 'SHORT')
    assert.strictEqual(short.text, 'Title line')
    assert.strictEqual(short.description, 'Title line\nmore')
    assert.strictEqual(short.containsSyntheticMedia, undefined)
    assert.strictEqual(bundlePostData('facebook', { text: 't', images: [], video: null }).type, 'POST')
  })

  it('upload refs and reference keys', () => {
    assert.strictEqual(decodeUpload('bundle-upload:abc'), 'abc')
    assert.throws(() => decodeUpload('buffer:abc'))
    assert.strictEqual(referenceKeyOf('pub-1'), 'tdc-pub-pub-1')
  })
})

describe('Bundle provider', () => {
  const config: BundleConfig = {
    baseUrl: 'https://bundle.test',
    apiKey: 'APP-KEY',
    appUrl: 'https://app.test',
    encryptionKey: Buffer.alloc(32, 1),
    inlineWaitMs: 0
  }
  const pctx = (fetchFn: typeof fetch): ProviderContext<BundleConfig> =>
    ({ config, accessToken: 'T1', fetchFn }) as unknown as ProviderContext<BundleConfig>
  const post = { text: 'Hello', comment: 'first!', referenceKey: 'PUB1' } as Parameters<
    ReturnType<typeof providerFor>['createPost']
  >[1]

  it('the registry gives Direct connect with the same limits as Buffer', () => {
    const x = providerFor('x', 'bundle')
    assert.strictEqual(x.via, 'Direct connect')
    assert.strictEqual(x.maxPostLength, providerFor('x').maxPostLength)
    assert.deepStrictEqual(x.formats, ['x.post'])
    assert.deepStrictEqual(providerFor('instagram', 'bundle').formats, providerFor('instagram').formats)
  })

  it('creates with the reference key, team and first comment; pending until confirmed', async () => {
    const s = stub(() => Response.json({ id: 'P1', teamId: 'T1', status: 'SCHEDULED' }))
    const created = await providerFor('x', 'bundle').createPost(pctx(s.fetchFn) as never, post)
    assert.deepStrictEqual(created, { postId: 'P1', url: null, pending: true, publishedAt: null })
    const body = JSON.parse(String(s.calls[0]!.init.body))
    assert.strictEqual(body.teamId, 'T1')
    assert.strictEqual(body.referenceKey, 'tdc-pub-PUB1')
    assert.deepStrictEqual(body.socialAccountTypes, ['TWITTER'])
    assert.deepStrictEqual(body.firstComment, { TWITTER: 'first!' })
    assert.deepStrictEqual(body.data, { TWITTER: { text: 'Hello' } })
  })

  it('never sends without a reference key', async () => {
    const s = stub(() => Response.json({}))
    assert.strictEqual(
      await codeOf(providerFor('x', 'bundle').createPost(pctx(s.fetchFn) as never, { ...post, referenceKey: undefined })),
      'internal'
    )
    assert.strictEqual(s.calls.length, 0)
  })

  it('a final refusal is rejected_by_platform; an answer for another team is unknown', async () => {
    const refused = stub(() => Response.json({ id: 'P1', teamId: 'T1', status: 'ERROR', errorsVerbose: { TWITTER: { code: 'X', userFacingMessage: 'nope' } } }))
    assert.strictEqual(await codeOf(providerFor('x', 'bundle').createPost(pctx(refused.fetchFn) as never, post)), 'rejected_by_platform')
    const other = stub(() => Response.json({ id: 'P1', teamId: 'T9', status: 'POSTED' }))
    assert.strictEqual(await codeOf(providerFor('x', 'bundle').createPost(pctx(other.fetchFn) as never, post)), 'unknown_outcome')
  })

  it('checks a post by id', async () => {
    const s = stub(() =>
      Response.json({ id: 'P1', teamId: 'T1', status: 'POSTED', externalData: { LINKEDIN: { permalink: 'https://linkedin.com/feed/update/1' } } })
    )
    const check = await providerFor('linkedin', 'bundle').checkPost!(pctx(s.fetchFn) as never, 'P1')
    assert.strictEqual(check.state, 'published')
    assert.strictEqual(check.url, 'https://linkedin.com/feed/update/1')
    assert.strictEqual(s.calls[0]!.url, 'https://bundle.test/api/v1/post/P1')
  })
})
