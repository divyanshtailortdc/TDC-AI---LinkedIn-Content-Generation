import { and, eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/postgres-js'
import assert from 'node:assert'
import { randomBytes } from 'node:crypto'
import { after, beforeEach, describe, it } from 'node:test'
import postgres from 'postgres'
import * as schema from '../src/db/schema'
import { getConnection } from '../src/lib/publishing/connection'
import {
  claimPublication,
  confirmPendingPublications,
  executePublication,
  type PublishDeps,
  requestPublication,
  runDuePublications
} from '../src/lib/publishing/engine'
import {
  connectPostiz,
  disconnectPostiz,
  linkPostizChannel,
  setChannelExcluded,
  syncPostizChannels
} from '../src/lib/publishing/postiz/connection'
import type { BufferConfig, PostizConfig } from '../src/lib/publishing/provider'
import {
  getActiveProvider,
  ProviderSwitchError,
  switchPublishingProvider
} from '../src/lib/publishing/provider-settings'
import { decryptToken } from '../src/lib/publishing/token-crypto'
import { insertLegacyConnection } from './fixtures/legacy-connection'

/**
 * Postiz as a second publishing provider, against a real database with
 * Postiz replaced by a stub (one organization, key and channel list per
 * user). Runs only when DATABASE_URL is set in the environment, never from
 * .env; every row it makes is removed.
 */

const url = process.env.DATABASE_URL
const tag = `qa-pz-${Date.now().toString(36)}`
const encryptionKey = randomBytes(32)
const BASE = 'https://postiz.example/api'

const postizConfig: PostizConfig = {
  baseUrl: BASE,
  jwtSecret: 'postiz-test-secret-0123456789',
  appUrl: 'https://app.example.com',
  encryptionKey,
  inlineWaitMs: 0
}
const bufferConfig: BufferConfig = {
  oauth: {
    clientId: 'c',
    clientSecret: 's',
    redirectUri: 'https://app.example.com/api/integrations/buffer/callback',
    scopes: ['account:read', 'posts:read', 'posts:write', 'offline_access']
  },
  apiUrl: 'https://buffer.example/graphql',
  appUrl: 'https://app.example.com',
  encryptionKey,
  inlineWaitMs: 0
}

type Channel = { id: string; identifier: string; name: string; profile: string; disabled?: boolean }

/** A stand-in for a self-hosted Postiz with one organization per user. */
function fakePostiz() {
  const calls: Array<{ method: string; path: string; key?: string; body?: any }> = []
  /** Channels per org key. */
  const orgs = new Map<string, Channel[]>()
  const posts = new Map<string, { state: string; releaseURL: string | null; error: string | null }>()
  let createAnswers: Array<() => Response> = []
  let provisioned = 0
  let nextState = 'PUBLISHED'
  const fetchFn = (async (input: string | URL, init: RequestInit = {}) => {
    const u = new URL(String(input))
    const path = u.pathname.replace(/^\/api/, '')
    const headers = (init.headers ?? {}) as Record<string, string>
    const key = headers.authorization
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined
    calls.push({ method: init.method ?? 'GET', path, key, body })
    if (path === '/enterprise/create-user') {
      provisioned++
      // Slow enough that a second connect at once would overlap.
      await new Promise(r => setTimeout(r, 30))
      const apiKey = `KEY-${provisioned}-${randomBytes(3).toString('hex')}`
      orgs.set(apiKey, [])
      return Response.json({ id: `ORG-${provisioned}`, apiKey }, { status: 201 })
    }
    if (!key || !orgs.has(key)) return new Response('unauthorized', { status: 401 })
    if (path === '/public/v1/integrations' && (init.method ?? 'GET') === 'GET') {
      return Response.json(orgs.get(key)!.map(c => ({ picture: '', disabled: false, ...c })))
    }
    if (path === '/public/v1/posts' && init.method === 'POST') {
      const next = createAnswers.shift()
      if (next) return next()
      const id = `PZ${posts.size + 1}`
      posts.set(id, {
        state: nextState,
        releaseURL: nextState === 'PUBLISHED' ? `https://x.com/qa/status/${id}` : null,
        error: null
      })
      return Response.json([{ postId: id, integration: body.posts[0].integration.id }])
    }
    if (path === '/public/v1/posts') {
      return Response.json({
        posts: [...posts].map(([id, p]) => ({ id, publishDate: new Date().toISOString(), ...p }))
      })
    }
    return new Response('not found', { status: 404 })
  }) as typeof fetch
  return {
    fetchFn,
    calls,
    orgs,
    posts,
    provisioned: () => provisioned,
    creates: () => calls.filter(c => c.method === 'POST' && c.path === '/public/v1/posts'),
    keyOf: (n: number) => [...orgs.keys()][n - 1]!,
    answerNextCreates: (...a: Array<() => Response>) => {
      createAnswers = a
    },
    /** What Postiz reports for posts created from now on. */
    createAs: (state: string) => {
      nextState = state
    }
  }
}

describe('Postiz publishing provider', { skip: !url }, () => {
  const client = postgres(url!, { max: 4, prepare: false })
  const database = drizzle(client, { schema })
  let postiz = fakePostiz()
  beforeEach(() => {
    postiz = fakePostiz()
  })
  after(async () => {
    await client`delete from auth_users where email like ${`${tag}-%`}`
    await client.end()
  })

  const pdeps = () => ({ config: postizConfig, fetchFn: postiz.fetchFn })
  const deps = (now?: () => Date): PublishDeps => ({
    database,
    configs: { x: bufferConfig, linkedin: bufferConfig },
    postiz: postizConfig,
    fetchFn: postiz.fetchFn,
    loadImage: async () => null,
    loadVideo: async () => null,
    now
  })

  let n = 0
  const newUser = async (links: Record<string, string> = {}) => {
    const name = `u${++n}`
    const [user] = await database
      .insert(schema.authUsersTable)
      .values({ name, email: `${tag}-${name}@example.com`, emailVerified: true })
      .returning()
    const identity = await newIdentity(user!.id, links)
    return { userId: user!.id, accountId: identity }
  }
  const newIdentity = async (userId: string, links: Record<string, string> = {}) => {
    const [a] = await database
      .insert(schema.accountsTable)
      .values({ userId, name: 'QA', handle: `${tag}-${++n}`, headline: 'QA', profileLinks: links })
      .returning()
    return a!.id
  }
  const newPost = async (accountId: string, overrides: Partial<schema.NewPostDraft> = {}) => {
    const [d] = await database
      .insert(schema.postDraftsTable)
      .values({
        accountId,
        hook: 'A hook',
        body: 'Fish & chips < 5 pounds',
        originalHook: 'A hook',
        originalBody: 'b',
        status: 'approved',
        platform: 'x',
        formatId: 'x.post',
        ...overrides
      })
      .returning()
    return d!.id
  }
  const codeOf = async (p: Promise<unknown>) => {
    try {
      await p
    } catch (err) {
      return (err as { code?: string }).code ?? String(err)
    }
    return null
  }
  const publications = (draftId: string) =>
    database.select().from(schema.publicationsTable).where(eq(schema.publicationsTable.draftId, draftId))

  /** A user on Postiz with X matched for their identity. */
  const onPostiz = async (xHandle = 'me') => {
    const owner = await newUser({ x: `https://x.com/${xHandle}` })
    await connectPostiz(database, pdeps(), owner.userId)
    postiz.orgs.get(postiz.keyOf(postiz.provisioned()))!.push({ id: `X-${owner.userId}`, identifier: 'x', name: 'Me', profile: xHandle })
    await syncPostizChannels(database, pdeps(), { userId: owner.userId, identityId: owner.accountId }, { force: true })
    await switchPublishingProvider(database, owner.userId, { from: 'buffer', to: 'postiz' })
    return owner
  }
  const publishNow = async (userId: string, draftId: string, d = deps()) => {
    const row = await requestPublication(database, { userId, draftId, trigger: 'manual', scheduledAt: new Date(), postizConfigured: true })
    const claimed = await claimPublication(database, row.id)
    return executePublication(d, claimed!)
  }

  describe('connection', () => {
    it('creates one organization per user, once, even for two connects at once, and keeps its key encrypted', async () => {
      const a = await newUser()
      const [one, two] = await Promise.all([
        connectPostiz(database, pdeps(), a.userId),
        connectPostiz(database, pdeps(), a.userId)
      ])
      assert.strictEqual(postiz.provisioned(), 1)
      assert.strictEqual(one.postizOrgId, two.postizOrgId)
      // Reconnecting reuses the organization.
      await disconnectPostiz(database, a.userId)
      await connectPostiz(database, pdeps(), a.userId)
      assert.strictEqual(postiz.provisioned(), 1)
      // Never stored in clear; bound to its user.
      assert.notStrictEqual(one.apiKey, postiz.keyOf(1))
      assert.strictEqual(decryptToken(one.apiKey!, encryptionKey, a.userId), postiz.keyOf(1))
      assert.throws(() => decryptToken(one.apiKey!, encryptionKey, 'someone-else'))
      // A second user gets an organization of their own.
      const b = await newUser()
      await connectPostiz(database, pdeps(), b.userId)
      assert.strictEqual(postiz.provisioned(), 2)
    })

    it('matches by profile link, keeps a LinkedIn person apart from a page, asks when unsure', async () => {
      const owner = await newUser({ linkedin: 'https://www.linkedin.com/in/jane-doe', x: 'https://x.com/jane' })
      await connectPostiz(database, pdeps(), owner.userId)
      postiz.orgs.get(postiz.keyOf(1))!.push(
        { id: 'LI-PAGE', identifier: 'linkedin-page', name: 'Acme', profile: 'acme' },
        { id: 'LI-ME', identifier: 'linkedin', name: 'Jane', profile: 'jane-doe' },
        { id: 'X-1', identifier: 'x', name: 'One', profile: 'one' },
        { id: 'X-2', identifier: 'x', name: 'Two', profile: 'two' }
      )
      const r = await syncPostizChannels(database, pdeps(), { userId: owner.userId, identityId: owner.accountId }, { force: true })
      assert.deepStrictEqual(r.linked, ['linkedin'])
      assert.strictEqual((await getConnection(database, owner.accountId, 'linkedin', 'postiz'))?.memberId, 'LI-ME')
      // Two X accounts, neither @jane: the user picks.
      assert.deepStrictEqual(r.ambiguous, [{ platform: 'x', candidateIds: ['X-1', 'X-2'] }])
      assert.strictEqual(await getConnection(database, owner.accountId, 'x', 'postiz'), null)
      // Buffer's row for the same network is untouched by any of this.
      assert.strictEqual(await getConnection(database, owner.accountId, 'linkedin'), null)
    })

    it('never matches an account another identity uses, nor one excluded, across reconnects', async () => {
      const owner = await newUser()
      const second = await newIdentity(owner.userId)
      await connectPostiz(database, pdeps(), owner.userId)
      postiz.orgs.get(postiz.keyOf(1))!.push({ id: 'X-A', identifier: 'x', name: 'A', profile: 'a' })
      const first = { userId: owner.userId, identityId: owner.accountId }
      await syncPostizChannels(database, pdeps(), first, { force: true })
      assert.strictEqual((await getConnection(database, owner.accountId, 'x', 'postiz'))?.memberId, 'X-A')
      // The second identity is not given the first one's account.
      const r = await syncPostizChannels(database, pdeps(), { userId: owner.userId, identityId: second }, { force: true })
      assert.deepStrictEqual(r.linked, [])
      assert.strictEqual(await getConnection(database, second, 'x', 'postiz'), null)

      // Excluded from the first: stops, and stays out after disconnect + reconnect.
      await setChannelExcluded(database, { userId: owner.userId, identityId: owner.accountId }, 'X-A', true)
      assert.notStrictEqual((await getConnection(database, owner.accountId, 'x', 'postiz'))?.status, 'connected')
      await disconnectPostiz(database, owner.userId)
      await connectPostiz(database, pdeps(), owner.userId)
      const again = await syncPostizChannels(database, pdeps(), first, { force: true })
      assert.deepStrictEqual(again.linked, [])
    })

    it('restores the earlier mapping after disconnect and reconnect', async () => {
      const owner = await newUser()
      await connectPostiz(database, pdeps(), owner.userId)
      postiz.orgs.get(postiz.keyOf(1))!.push(
        { id: 'X-1', identifier: 'x', name: 'One', profile: 'one' },
        { id: 'X-2', identifier: 'x', name: 'Two', profile: 'two' }
      )
      const me = { userId: owner.userId, identityId: owner.accountId }
      await syncPostizChannels(database, pdeps(), me, { force: true })
      await linkPostizChannel(database, me, 'x', 'X-2')
      await disconnectPostiz(database, owner.userId)
      assert.strictEqual((await getConnection(database, owner.accountId, 'x', 'postiz'))?.status, 'expired')
      await connectPostiz(database, pdeps(), owner.userId)
      await syncPostizChannels(database, pdeps(), me, { force: true })
      const row = await getConnection(database, owner.accountId, 'x', 'postiz')
      assert.strictEqual(row?.status, 'connected')
      assert.strictEqual(row?.memberId, 'X-2')
    })

    it('keeps tenants apart: one user cannot link another user’s channel', async () => {
      const a = await newUser()
      const b = await newUser()
      await connectPostiz(database, pdeps(), a.userId)
      await connectPostiz(database, pdeps(), b.userId)
      postiz.orgs.get(postiz.keyOf(1))!.push({ id: 'X-OF-A', identifier: 'x', name: 'A', profile: 'a' })
      await syncPostizChannels(database, pdeps(), { userId: a.userId, identityId: null }, { force: true })
      await syncPostizChannels(database, pdeps(), { userId: b.userId, identityId: null }, { force: true })
      assert.ok(await codeOf(linkPostizChannel(database, { userId: b.userId, identityId: b.accountId }, 'x', 'X-OF-A')))
      // Nor through another user's identity.
      assert.ok(await codeOf(linkPostizChannel(database, { userId: b.userId, identityId: a.accountId }, 'x', 'X-OF-A')))
      assert.strictEqual(await getConnection(database, b.accountId, 'x', 'postiz'), null)
      // Each sync used its own organization's key.
      const keys = new Set(postiz.calls.filter(c => c.path === '/public/v1/integrations').map(c => c.key))
      assert.strictEqual(keys.size, 2)
    })

    it('a refused key marks the connection expired', async () => {
      const owner = await newUser()
      await connectPostiz(database, pdeps(), owner.userId)
      postiz.orgs.clear()
      assert.strictEqual(
        await codeOf(syncPostizChannels(database, pdeps(), { userId: owner.userId, identityId: null }, { force: true })),
        'reauth_required'
      )
      const [row] = await database.select().from(schema.postizConnectionsTable).where(eq(schema.postizConnectionsTable.userId, owner.userId))
      assert.strictEqual(row?.status, 'expired')
    })
  })

  describe('switching provider', () => {
    it('is Buffer by default; refuses stale, same and not-ready switches', async () => {
      const owner = await newUser()
      assert.strictEqual(await getActiveProvider(database, owner.userId), 'buffer')
      assert.strictEqual(await codeOf(switchPublishingProvider(database, owner.userId, { from: 'buffer', to: 'buffer' })), 'same')
      assert.strictEqual(await codeOf(switchPublishingProvider(database, owner.userId, { from: 'postiz', to: 'buffer' })), 'stale')
      const notReady = async () => {
        throw new ProviderSwitchError('Connect Postiz first.', 'not_ready')
      }
      assert.strictEqual(await codeOf(switchPublishingProvider(database, owner.userId, { from: 'buffer', to: 'postiz', ready: notReady })), 'not_ready')
      assert.strictEqual(await getActiveProvider(database, owner.userId), 'buffer')
    })

    it('of two switches at once exactly one wins', async () => {
      const owner = await newUser()
      const results = await Promise.allSettled([
        switchPublishingProvider(database, owner.userId, { from: 'buffer', to: 'postiz' }),
        switchPublishingProvider(database, owner.userId, { from: 'buffer', to: 'postiz' })
      ])
      assert.strictEqual(results.filter(r => r.status === 'fulfilled').length, 1)
      const lost = results.find(r => r.status === 'rejected') as PromiseRejectedResult
      assert.strictEqual(lost.reason.code, 'stale')
      assert.strictEqual(await getActiveProvider(database, owner.userId), 'postiz')
    })

    it('cancels Buffer’s waiting posts and auto-publishing, deletes nothing, and Buffer works again after switching back', async () => {
      const owner = await newUser()
      await insertLegacyConnection(database, encryptionKey, owner, 'x', { memberId: 'BUF-X', name: 'Buffer X' }, 'BUFFER-KEY')
      await database
        .update(schema.platformConnectionsTable)
        .set({ autoPublish: true })
        .where(eq(schema.platformConnectionsTable.accountId, owner.accountId))
      const draft = await newPost(owner.accountId)
      const scheduled = await requestPublication(database, {
        userId: owner.userId,
        draftId: draft,
        trigger: 'scheduled',
        scheduledAt: new Date(Date.now() + 3600_000),
        configuredPlatforms: ['x']
      })
      assert.strictEqual(scheduled.publishingProvider, 'buffer')
      const res = await switchPublishingProvider(database, owner.userId, { from: 'buffer', to: 'postiz' })
      assert.deepStrictEqual(res, { cancelled: 1, autoPublishOff: 1 })
      const [row] = await publications(draft)
      assert.strictEqual(row?.status, 'cancelled')
      const buffer = await getConnection(database, owner.accountId, 'x')
      assert.strictEqual(buffer?.status, 'connected')
      assert.strictEqual(buffer?.autoPublish, false)
      // Back on Buffer, the same connection publishes again.
      await switchPublishingProvider(database, owner.userId, { from: 'postiz', to: 'buffer' })
      const again = await requestPublication(database, {
        userId: owner.userId,
        draftId: draft,
        trigger: 'scheduled',
        scheduledAt: new Date(Date.now() + 3600_000),
        configuredPlatforms: ['x']
      })
      assert.strictEqual(again.publishingProvider, 'buffer')
    })
  })

  describe('publishing through Postiz', () => {
    it('publishes now as escaped HTML with the network’s settings, recording Postiz’s ids', async () => {
      const owner = await onPostiz()
      const draft = await newPost(owner.accountId)
      const done = await publishNow(owner.userId, draft)
      assert.strictEqual(done.publishingProvider, 'postiz')
      assert.strictEqual(postiz.creates().length, 1)
      const body = postiz.creates()[0]!.body
      assert.strictEqual(body.type, 'now')
      assert.deepStrictEqual(body.posts[0].integration, { id: `X-${owner.userId}` })
      assert.match(body.posts[0].value[0].content, /Fish &amp; chips &lt; 5 pounds/)
      assert.strictEqual(body.posts[0].settings.who_can_reply_post, 'everyone')
      // Pending until Postiz says it is out; then confirmed with its link.
      assert.strictEqual(done.status, 'publishing')
      assert.strictEqual(done.externalPostId, 'PZ1')
      await confirmPendingPublications(deps(), { draftIds: [draft] })
      const [row] = await publications(draft)
      assert.strictEqual(row?.status, 'published')
      assert.strictEqual((row?.metadata as { postUrl?: string })?.postUrl, 'https://x.com/qa/status/PZ1')
      // Never through Buffer.
      assert.ok(postiz.calls.every(c => !c.path.includes('graphql')))
    })

    it('stays pending while queued, and fails when Postiz reports an error', async () => {
      const owner = await onPostiz()
      postiz.createAs('QUEUE')
      const draft = await newPost(owner.accountId)
      await publishNow(owner.userId, draft)
      await confirmPendingPublications(deps(), { draftIds: [draft] })
      assert.strictEqual((await publications(draft))[0]?.status, 'publishing')
      postiz.posts.get('PZ1')!.state = 'ERROR'
      postiz.posts.get('PZ1')!.error = 'Token expired'
      await confirmPendingPublications(deps(), { draftIds: [draft] })
      assert.strictEqual((await publications(draft))[0]?.status, 'failed')
    })

    it('publishes scheduled posts when due through the worker', async () => {
      const owner = await onPostiz()
      const draft = await newPost(owner.accountId)
      const at = new Date(Date.now() + 60_000)
      await requestPublication(database, { userId: owner.userId, draftId: draft, trigger: 'scheduled', scheduledAt: at, postizConfigured: true })
      await runDuePublications(deps(() => new Date()))
      assert.strictEqual(postiz.creates().length, 0)
      await runDuePublications(deps(() => new Date(at.getTime() + 1000)))
      assert.strictEqual(postiz.creates().length, 1)
      assert.strictEqual((await publications(draft))[0]?.publishingProvider, 'postiz')
    })

    it('never sends twice: a second request is refused, a lost answer is not retried', async () => {
      const owner = await onPostiz()
      const draft = await newPost(owner.accountId)
      await requestPublication(database, { userId: owner.userId, draftId: draft, trigger: 'scheduled', scheduledAt: new Date(Date.now() + 3600_000), postizConfigured: true })
      assert.strictEqual(
        await codeOf(requestPublication(database, { userId: owner.userId, draftId: draft, trigger: 'manual', scheduledAt: new Date(), postizConfigured: true })),
        'already_queued'
      )

      const other = await newPost(owner.accountId)
      postiz.answerNextCreates(() => {
        throw new Error('socket hang up')
      })
      const out = await publishNow(owner.userId, other)
      assert.strictEqual(out.status, 'failed')
      assert.strictEqual(out.errorCode, 'unknown_outcome')
      await runDuePublications(deps())
      assert.strictEqual(postiz.creates().length, 1)
    })

    it('retries a rate limit later, without having sent anything', async () => {
      const owner = await onPostiz()
      const draft = await newPost(owner.accountId)
      postiz.answerNextCreates(() => new Response('slow down', { status: 429, headers: { 'retry-after': '1' } }))
      const out = await publishNow(owner.userId, draft)
      assert.strictEqual(out.status, 'scheduled')
      assert.ok(out.nextAttemptAt.getTime() > Date.now())
      await runDuePublications(deps(() => new Date(Date.now() + 10 * 60_000)))
      assert.strictEqual((await publications(draft))[0]?.externalPostId, 'PZ1')
    })

    it('refuses a post queued through a provider no longer active, without calling it', async () => {
      const owner = await onPostiz()
      const draft = await newPost(owner.accountId)
      const row = await requestPublication(database, { userId: owner.userId, draftId: draft, trigger: 'manual', scheduledAt: new Date(), postizConfigured: true })
      // A switch that raced the claim: the row would go through Postiz.
      await database
        .update(schema.publishingSettingsTable)
        .set({ activeProvider: 'buffer' })
        .where(eq(schema.publishingSettingsTable.userId, owner.userId))
      const claimed = await claimPublication(database, row.id)
      const out = await executePublication(deps(), claimed!)
      assert.strictEqual(out.status, 'failed')
      assert.strictEqual(out.errorCode, 'not_connected')
      assert.strictEqual(postiz.creates().length, 0)
    })

    it('refuses a network the identity has not connected through Postiz, others still publish', async () => {
      const owner = await onPostiz()
      const li = await newPost(owner.accountId, { platform: 'linkedin', formatId: 'linkedin.text' })
      assert.strictEqual(
        await codeOf(requestPublication(database, { userId: owner.userId, draftId: li, trigger: 'manual', scheduledAt: new Date(), postizConfigured: true })),
        'not_connected'
      )
      const x = await newPost(owner.accountId)
      assert.strictEqual((await publishNow(owner.userId, x)).externalPostId, 'PZ1')
    })

    it('does not publish through Postiz when it is not set up on the server', async () => {
      const owner = await onPostiz()
      const draft = await newPost(owner.accountId)
      assert.strictEqual(
        await codeOf(requestPublication(database, { userId: owner.userId, draftId: draft, trigger: 'manual', scheduledAt: new Date(), postizConfigured: false })),
        'not_configured'
      )
    })

    it('disconnecting Postiz cancels its waiting posts and keeps history', async () => {
      const owner = await onPostiz()
      const sent = await newPost(owner.accountId)
      await publishNow(owner.userId, sent)
      const waiting = await newPost(owner.accountId)
      await requestPublication(database, { userId: owner.userId, draftId: waiting, trigger: 'scheduled', scheduledAt: new Date(Date.now() + 3600_000), postizConfigured: true })
      const res = await disconnectPostiz(database, owner.userId)
      assert.strictEqual(res?.cancelled, 1)
      assert.strictEqual((await publications(waiting))[0]?.status, 'cancelled')
      assert.strictEqual((await publications(sent)).length, 1)
      const rows = await database
        .select()
        .from(schema.platformConnectionsTable)
        .where(and(eq(schema.platformConnectionsTable.accountId, owner.accountId), eq(schema.platformConnectionsTable.publishingProvider, 'postiz')))
      assert.strictEqual(rows.length, 1)
    })
  })
})
