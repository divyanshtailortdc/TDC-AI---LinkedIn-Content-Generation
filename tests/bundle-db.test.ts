import { and, eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/postgres-js'
import assert from 'node:assert'
import { createHmac, randomBytes } from 'node:crypto'
import { after, beforeEach, describe, it } from 'node:test'
import postgres from 'postgres'
import * as schema from '../src/db/schema'
import {
  chooseBundleChannel,
  disconnectBundleAccount,
  ensureBundleTeam,
  finishBundleConnect,
  getBundleSummary,
  startBundleConnect,
  syncBundleTeam,
  teamNameFor
} from '../src/lib/publishing/bundle/connection'
import { handleBundleWebhook } from '../src/lib/publishing/bundle/webhook'
import { getConnection } from '../src/lib/publishing/connection'
import {
  claimPublication,
  confirmPendingPublications,
  executePublication,
  type PublishDeps,
  requestPublication,
  runDuePublications
} from '../src/lib/publishing/engine'
import type { BufferConfig, BundleConfig } from '../src/lib/publishing/provider'
import {
  getActiveProvider,
  ProviderSwitchError,
  switchPublishingProvider
} from '../src/lib/publishing/provider-settings'
import { insertLegacyConnection } from './fixtures/legacy-connection'

/**
 * Bundle.social ("Direct connect") as a third publishing provider, against a
 * real database with Bundle replaced by a stub (one organization, teams with
 * one account per type). Runs only when DATABASE_URL is set in the
 * environment, never from .env; every row it makes is removed.
 */

const url = process.env.DATABASE_URL
const tag = `qa-bs-${Date.now().toString(36)}`
const encryptionKey = randomBytes(32)
const API_KEY = 'BUNDLE-APP-KEY'
const SECRET = 'bundle-webhook-secret'

const bundleConfig: BundleConfig = {
  baseUrl: 'https://bundle.example',
  apiKey: API_KEY,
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

type Account = {
  id: string
  type: string
  teamId: string
  username?: string
  displayName?: string
  avatarUrl?: string
  externalId?: string | null
  channels?: Array<{ id: string; name: string }>
  deleteOn?: string | null
}
type Post = { id: string; teamId: string; status: string; referenceKey: string; type: string; body: any }

/** A stand-in for Bundle.social's API with one organization. */
function fakeBundle() {
  const calls: Array<{ method: string; path: string; key?: string; body?: any }> = []
  const teams = new Map<string, { id: string; name: string; accounts: Map<string, Account> }>()
  const posts = new Map<string, Post>()
  let createAnswers: Array<() => Response> = []
  let nextStatus = 'SCHEDULED'
  let teamsCreated = 0
  const fetchFn = (async (input: string | URL, init: RequestInit = {}) => {
    const u = new URL(String(input))
    const path = u.pathname
    const method = init.method ?? 'GET'
    const key = ((init.headers ?? {}) as Record<string, string>)['x-api-key']
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined
    calls.push({ method, path, key, body })
    if (key !== API_KEY) return Response.json({ statusCode: 401, message: 'Unauthorized' }, { status: 401 })
    const accountJson = (a: Account) => ({ channels: [], externalId: null, deleteOn: null, ...a })

    if (path === '/api/v1/team/' && method === 'POST') {
      teamsCreated++
      // Slow enough that a second connect at once would overlap.
      await new Promise(r => setTimeout(r, 30))
      const id = `TEAM-${teamsCreated}-${randomBytes(2).toString('hex')}`
      teams.set(id, { id, name: body.name, accounts: new Map() })
      return Response.json({ id, name: body.name }, { status: 201 })
    }
    if (path === '/api/v1/team/' && method === 'GET') {
      const search = u.searchParams.get('search') ?? ''
      return Response.json({ items: [...teams.values()].filter(t => t.name.includes(search)).map(t => ({ id: t.id, name: t.name })) })
    }
    const team = path.match(/^\/api\/v1\/team\/([^/]+)$/)
    if (team && method === 'GET') {
      const t = teams.get(decodeURIComponent(team[1]!))
      if (!t) return Response.json({ statusCode: 404 }, { status: 404 })
      return Response.json({ id: t.id, socialAccounts: [...t.accounts.values()].map(accountJson) })
    }
    if (path === '/api/v1/social-account/connect') {
      if (!teams.has(body.teamId)) return Response.json({ statusCode: 404 }, { status: 404 })
      return Response.json({ url: `https://auth.example/${body.type}?team=${body.teamId}` })
    }
    if (path === '/api/v1/social-account/by-type') {
      const a = teams.get(u.searchParams.get('teamId')!)?.accounts.get(u.searchParams.get('type')!)
      return a ? Response.json(accountJson(a)) : Response.json({ statusCode: 404 }, { status: 404 })
    }
    if (path === '/api/v1/social-account/set-channel') {
      const a = teams.get(body.teamId)?.accounts.get(body.type)
      if (!a) return Response.json({ statusCode: 404 }, { status: 404 })
      a.externalId = body.channelId
      return Response.json(accountJson(a))
    }
    if (path === '/api/v1/social-account/disconnect') {
      const t = teams.get(body.teamId)
      if (!t?.accounts.delete(body.type)) return Response.json({ statusCode: 404 }, { status: 404 })
      return Response.json({})
    }
    if (path === '/api/v1/post/' && method === 'POST') {
      const next = createAnswers.shift()
      if (next) return next()
      if ([...posts.values()].some(p => p.referenceKey === body.referenceKey)) {
        return Response.json({ statusCode: 409, message: 'Reference key already used' }, { status: 409 })
      }
      const id = `BP${posts.size + 1}`
      posts.set(id, { id, teamId: body.teamId, status: nextStatus, referenceKey: body.referenceKey, type: body.socialAccountTypes[0], body })
      return Response.json(postJson(posts.get(id)!))
    }
    const byKey = path.match(/^\/api\/v1\/post\/reference-key\/(.+)$/)
    if (byKey) {
      const p = [...posts.values()].find(p => p.referenceKey === decodeURIComponent(byKey[1]!))
      return p ? Response.json(postJson(p)) : Response.json({ statusCode: 404 }, { status: 404 })
    }
    const byId = path.match(/^\/api\/v1\/post\/([^/]+)$/)
    if (byId) {
      const p = posts.get(decodeURIComponent(byId[1]!))
      return p ? Response.json(postJson(p)) : Response.json({ statusCode: 404 }, { status: 404 })
    }
    return Response.json({ statusCode: 404 }, { status: 404 })
  }) as typeof fetch
  const postJson = (p: Post) => ({
    id: p.id,
    teamId: p.teamId,
    status: p.status,
    postedDate: p.status === 'POSTED' ? new Date().toISOString() : null,
    externalData: p.status === 'POSTED' ? { [p.type]: { id: '1', permalink: `https://x.com/qa/status/${p.id}` } } : {},
    errorsVerbose: p.status === 'ERROR' ? { [p.type]: { code: 'X:REFUSED', userFacingMessage: 'Refused' } } : {}
  })
  return {
    fetchFn,
    calls,
    teams,
    posts,
    teamsCreated: () => teamsCreated,
    creates: () => calls.filter(c => c.method === 'POST' && c.path === '/api/v1/post/'),
    addAccount: (teamId: string, a: Omit<Account, 'teamId'>) => {
      teams.get(teamId)!.accounts.set(a.type, { ...a, teamId })
    },
    answerNextCreates: (...a: Array<() => Response>) => {
      createAnswers = a
    },
    createAs: (status: string) => {
      nextStatus = status
    }
  }
}

describe('Bundle.social publishing provider', { skip: !url }, () => {
  const client = postgres(url!, { max: 4, prepare: false })
  const database = drizzle(client, { schema })
  let bundle = fakeBundle()
  beforeEach(() => {
    bundle = fakeBundle()
  })
  after(async () => {
    await client`delete from auth_users where email like ${`${tag}-%`}`
    await client`delete from bundle_social_webhook_events where bundle_team_id like 'TEAM-%' or bundle_team_id like 'NOPE%'`
    await client.end()
  })

  const bdeps = () => ({ config: bundleConfig, fetchFn: bundle.fetchFn })
  const deps = (now?: () => Date): PublishDeps => ({
    database,
    configs: { x: bufferConfig, linkedin: bufferConfig },
    bundle: bundleConfig,
    fetchFn: bundle.fetchFn,
    loadImage: async () => null,
    loadVideo: async () => null,
    now
  })

  let n = 0
  const newUser = async () => {
    const name = `u${++n}`
    const [user] = await database
      .insert(schema.authUsersTable)
      .values({ name, email: `${tag}-${name}@example.com`, emailVerified: true })
      .returning()
    const accountId = await newIdentity(user!.id)
    return { userId: user!.id, accountId, owner: { userId: user!.id, identityId: accountId } }
  }
  const newIdentity = async (userId: string) => {
    const [a] = await database
      .insert(schema.accountsTable)
      .values({ userId, name: 'QA', handle: `${tag}-${++n}`, headline: 'QA', profileLinks: {} })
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
  const sign = (body: string) => createHmac('sha256', SECRET).update(body).digest('hex')
  const webhook = (event: unknown) => {
    const rawBody = JSON.stringify(event)
    return handleBundleWebhook(database, { bundle: bdeps(), publish: deps(), secret: SECRET }, { rawBody, signature: sign(rawBody) })
  }

  /** A user whose identity has X connected through Bundle and Bundle active. */
  const onBundle = async () => {
    const u = await newUser()
    const team = await ensureBundleTeam(database, bdeps(), u.owner)
    bundle.addAccount(team.bundleTeamId, { id: `SA-X-${u.accountId}`, type: 'TWITTER', username: 'me', displayName: 'Me' })
    await syncBundleTeam(database, bdeps(), u.owner, { force: true })
    await switchPublishingProvider(database, u.userId, { from: 'buffer', to: 'bundle', accountId: u.accountId })
    return { ...u, teamId: team.bundleTeamId }
  }
  const publishNow = async (userId: string, draftId: string, d = deps()) => {
    const row = await requestPublication(database, { userId, draftId, trigger: 'manual', scheduledAt: new Date(), bundleConfigured: true })
    const claimed = await claimPublication(database, row.id)
    return executePublication(d, claimed!)
  }

  describe('teams and accounts', () => {
    it('creates one team per identity, once, even for two connects at once', async () => {
      const u = await newUser()
      const [a, b] = await Promise.all([
        ensureBundleTeam(database, bdeps(), u.owner),
        ensureBundleTeam(database, bdeps(), u.owner)
      ])
      assert.strictEqual(bundle.teamsCreated(), 1)
      assert.strictEqual(a.bundleTeamId, b.bundleTeamId)
      // Named by the identity's id only.
      assert.strictEqual(bundle.teams.get(a.bundleTeamId)!.name, teamNameFor(u.accountId))
      // A second identity of the same user gets its own team.
      const second = await newIdentity(u.userId)
      const c = await ensureBundleTeam(database, bdeps(), { userId: u.userId, identityId: second })
      assert.notStrictEqual(c.bundleTeamId, a.bundleTeamId)
      assert.strictEqual(bundle.teamsCreated(), 2)
    })

    it('finds a team whose creation answer was lost instead of making a second', async () => {
      const u = await newUser()
      bundle.teams.set('TEAM-LOST', { id: 'TEAM-LOST', name: teamNameFor(u.accountId), accounts: new Map() })
      const team = await ensureBundleTeam(database, bdeps(), u.owner)
      assert.strictEqual(team.bundleTeamId, 'TEAM-LOST')
      assert.strictEqual(bundle.teamsCreated(), 0)
    })

    it('refuses another user’s identity', async () => {
      const a = await newUser()
      const b = await newUser()
      assert.ok(await codeOf(ensureBundleTeam(database, bdeps(), { userId: b.userId, identityId: a.accountId })))
      assert.strictEqual(bundle.teamsCreated(), 0)
    })

    it('connect: sign-in link, verified by the API, never trusting the redirect', async () => {
      const u = await newUser()
      const link = await startBundleConnect(database, bdeps(), u.owner, { type: 'TWITTER', redirectUrl: 'https://app.example.com/cb' })
      assert.match(link, /^https:\/\/auth\.example\/TWITTER/)
      const team = (await ensureBundleTeam(database, bdeps(), u.owner)).bundleTeamId
      // Back without an account: cancelled, whatever the URL said.
      assert.strictEqual(await finishBundleConnect(database, bdeps(), u.owner, { type: 'TWITTER', error: null }), 'cancelled')
      assert.strictEqual(
        await finishBundleConnect(database, bdeps(), u.owner, { type: 'FACEBOOK', error: 'facebook-not-enough-permissions' }),
        'missing_permission'
      )
      bundle.addAccount(team, { id: 'SA-X', type: 'TWITTER', username: 'me', displayName: 'Me', avatarUrl: 'https://img/me' })
      assert.strictEqual(await finishBundleConnect(database, bdeps(), u.owner, { type: 'TWITTER', error: null }), 'connected')
      const row = await getConnection(database, u.accountId, 'x', 'bundle')
      assert.strictEqual(row?.status, 'connected')
      assert.strictEqual(row?.memberId, 'SA-X')
      assert.strictEqual(row?.accessToken, null)
      // Buffer's row for the same network is untouched.
      assert.strictEqual(await getConnection(database, u.accountId, 'x'), null)
      const summary = await getBundleSummary(database, u.owner)
      assert.deepStrictEqual(
        summary.accounts.map(a => [a.type, a.username, a.status, a.avatarUrl]),
        [['TWITTER', 'me', 'ready', 'https://img/me']]
      )
      // One per type: a second connect is refused until disconnected.
      assert.strictEqual(
        await codeOf(startBundleConnect(database, bdeps(), u.owner, { type: 'TWITTER', redirectUrl: 'https://app.example.com/cb' })),
        'not_connected'
      )
    })

    it('a Facebook account publishes only once a page is chosen, and only a listed page', async () => {
      const u = await newUser()
      const team = (await ensureBundleTeam(database, bdeps(), u.owner)).bundleTeamId
      bundle.addAccount(team, { id: 'SA-FB', type: 'FACEBOOK', displayName: 'Jane', channels: [{ id: 'PG1', name: 'Acme' }] })
      assert.strictEqual(await finishBundleConnect(database, bdeps(), u.owner, { type: 'FACEBOOK', error: null }), 'choose_channel')
      assert.strictEqual(await getConnection(database, u.accountId, 'facebook', 'bundle'), null)
      assert.strictEqual(
        await codeOf(chooseBundleChannel(database, bdeps(), u.owner, { type: 'FACEBOOK', channelId: 'NOT-LISTED' })),
        'not_connected'
      )
      await chooseBundleChannel(database, bdeps(), u.owner, { type: 'FACEBOOK', channelId: 'PG1' })
      const row = await getConnection(database, u.accountId, 'facebook', 'bundle')
      assert.strictEqual(row?.status, 'connected')
      assert.strictEqual(row?.name, 'Acme')
    })

    it('sync expires a connection Bundle no longer lists or will remove', async () => {
      const u = await newUser()
      const team = (await ensureBundleTeam(database, bdeps(), u.owner)).bundleTeamId
      bundle.addAccount(team, { id: 'SA-X', type: 'TWITTER', username: 'me' })
      await syncBundleTeam(database, bdeps(), u.owner, { force: true })
      bundle.teams.get(team)!.accounts.get('TWITTER')!.deleteOn = new Date(Date.now() + 86400_000).toISOString()
      await syncBundleTeam(database, bdeps(), u.owner, { force: true })
      assert.strictEqual((await getConnection(database, u.accountId, 'x', 'bundle'))?.status, 'expired')
      assert.strictEqual((await getBundleSummary(database, u.owner)).accounts[0]?.status, 'needs_reconnect')
      bundle.teams.get(team)!.accounts.clear()
      await syncBundleTeam(database, bdeps(), u.owner, { force: true })
      assert.deepStrictEqual((await getBundleSummary(database, u.owner)).accounts, [])
      // Throttled unless forced.
      const before = bundle.calls.length
      assert.deepStrictEqual(await syncBundleTeam(database, bdeps(), u.owner), { synced: false })
      assert.strictEqual(bundle.calls.length, before)
    })

    it('keeps tenants apart: never another team’s accounts or posts', async () => {
      const a = await onBundle()
      const b = await newUser()
      const teamB = (await ensureBundleTeam(database, bdeps(), b.owner)).bundleTeamId
      // A's account smuggled into B's team listing is ignored (teamId differs).
      bundle.teams.get(teamB)!.accounts.set('TWITTER', { id: 'SA-SMUGGLED', type: 'TWITTER', teamId: a.teamId })
      await syncBundleTeam(database, bdeps(), b.owner, { force: true })
      assert.strictEqual(await getConnection(database, b.accountId, 'x', 'bundle'), null)
      // B cannot act on A's identity.
      assert.ok(await codeOf(startBundleConnect(database, bdeps(), { userId: b.userId, identityId: a.accountId }, { type: 'TWITTER', redirectUrl: 'https://app.example.com/cb' })))
      assert.deepStrictEqual(await getBundleSummary(database, { userId: b.userId, identityId: a.accountId }), {
        hasTeam: false,
        lastSyncedAt: null,
        lastError: null,
        accounts: []
      })
    })
  })

  describe('switching provider per identity', () => {
    it('is per identity: one identity on Bundle, the other stays on Buffer', async () => {
      const u = await newUser()
      const second = await newIdentity(u.userId)
      await switchPublishingProvider(database, u.userId, { from: 'buffer', to: 'bundle', accountId: u.accountId })
      assert.strictEqual(await getActiveProvider(database, u.userId, u.accountId), 'bundle')
      assert.strictEqual(await getActiveProvider(database, u.userId, second), 'buffer')
      assert.strictEqual(await getActiveProvider(database, u.userId), 'buffer')
      // A user-level switch leaves the identity with its own setting alone.
      await switchPublishingProvider(database, u.userId, { from: 'buffer', to: 'postiz' })
      assert.strictEqual(await getActiveProvider(database, u.userId, second), 'postiz')
      assert.strictEqual(await getActiveProvider(database, u.userId, u.accountId), 'bundle')
    })

    it('refuses stale, same, not-ready and foreign switches; of two at once one wins', async () => {
      const u = await newUser()
      assert.strictEqual(await codeOf(switchPublishingProvider(database, u.userId, { from: 'bundle', to: 'bundle', accountId: u.accountId })), 'same')
      assert.strictEqual(await codeOf(switchPublishingProvider(database, u.userId, { from: 'postiz', to: 'bundle', accountId: u.accountId })), 'stale')
      const notReady = async () => {
        throw new ProviderSwitchError('Not set up.', 'not_ready')
      }
      assert.strictEqual(
        await codeOf(switchPublishingProvider(database, u.userId, { from: 'buffer', to: 'bundle', accountId: u.accountId, ready: notReady })),
        'not_ready'
      )
      const other = await newUser()
      assert.strictEqual(await codeOf(switchPublishingProvider(database, other.userId, { from: 'buffer', to: 'bundle', accountId: u.accountId })), 'stale')
      const results = await Promise.allSettled([
        switchPublishingProvider(database, u.userId, { from: 'buffer', to: 'bundle', accountId: u.accountId }),
        switchPublishingProvider(database, u.userId, { from: 'buffer', to: 'bundle', accountId: u.accountId })
      ])
      assert.strictEqual(results.filter(r => r.status === 'fulfilled').length, 1)
      assert.strictEqual(await getActiveProvider(database, u.userId, u.accountId), 'bundle')
    })

    it('cancels that identity’s Buffer queue, deletes nothing, and Buffer works again after switching back', async () => {
      const u = await newUser()
      await insertLegacyConnection(database, encryptionKey, u, 'x', { memberId: 'BUF-X', name: 'Buffer X' }, 'BUFFER-KEY')
      const draft = await newPost(u.accountId)
      const scheduled = await requestPublication(database, {
        userId: u.userId,
        draftId: draft,
        trigger: 'scheduled',
        scheduledAt: new Date(Date.now() + 3600_000),
        configuredPlatforms: ['x']
      })
      assert.strictEqual(scheduled.publishingProvider, 'buffer')
      const res = await switchPublishingProvider(database, u.userId, { from: 'buffer', to: 'bundle', accountId: u.accountId })
      assert.strictEqual(res.cancelled, 1)
      assert.strictEqual((await publications(draft))[0]?.status, 'cancelled')
      assert.strictEqual((await getConnection(database, u.accountId, 'x'))?.status, 'connected')
      // Bundle active: Buffer's connection is not used, and X is not connected through Bundle.
      assert.strictEqual(
        await codeOf(requestPublication(database, { userId: u.userId, draftId: draft, trigger: 'manual', scheduledAt: new Date(), bundleConfigured: true })),
        'not_connected'
      )
      await switchPublishingProvider(database, u.userId, { from: 'bundle', to: 'buffer', accountId: u.accountId })
      const again = await requestPublication(database, {
        userId: u.userId,
        draftId: draft,
        trigger: 'scheduled',
        scheduledAt: new Date(Date.now() + 3600_000),
        configuredPlatforms: ['x']
      })
      assert.strictEqual(again.publishingProvider, 'buffer')
    })
  })

  describe('publishing through Bundle', () => {
    it('publishes now with the publication as reference key; pending until Bundle confirms', async () => {
      const u = await onBundle()
      const draft = await newPost(u.accountId)
      const done = await publishNow(u.userId, draft)
      assert.strictEqual(done.publishingProvider, 'bundle')
      assert.strictEqual(done.status, 'publishing')
      assert.strictEqual(done.externalPostId, 'BP1')
      const body = bundle.creates()[0]!.body
      assert.strictEqual(body.teamId, u.teamId)
      assert.strictEqual(body.referenceKey, `tdc-pub-${done.id}`)
      assert.deepStrictEqual(body.socialAccountTypes, ['TWITTER'])
      assert.match(body.data.TWITTER.text, /Fish & chips < 5 pounds/)
      assert.ok(bundle.calls.every(c => c.key === API_KEY))
      // Still scheduled at Bundle: stays pending.
      await confirmPendingPublications(deps(), { draftIds: [draft] })
      assert.strictEqual((await publications(draft))[0]?.status, 'publishing')
      bundle.posts.get('BP1')!.status = 'POSTED'
      await confirmPendingPublications(deps(), { draftIds: [draft] })
      const [row] = await publications(draft)
      assert.strictEqual(row?.status, 'published')
      assert.strictEqual((row?.metadata as { postUrl?: string })?.postUrl, 'https://x.com/qa/status/BP1')
    })

    it('a final error at Bundle fails it, as a refusal (not an unknown outcome)', async () => {
      const u = await onBundle()
      const draft = await newPost(u.accountId)
      await publishNow(u.userId, draft)
      bundle.posts.get('BP1')!.status = 'ERROR'
      await confirmPendingPublications(deps(), { draftIds: [draft] })
      const [row] = await publications(draft)
      assert.strictEqual(row?.status, 'failed')
      assert.notStrictEqual(row?.errorCode, 'unknown_outcome')
    })

    it('a lost create answer is resent safely: found by its reference key, never posted twice', async () => {
      const u = await onBundle()
      const draft = await newPost(u.accountId)
      // Bundle made it, but the answer never arrived.
      bundle.answerNextCreates(() => {
        const id = 'BP-MADE'
        const ref = [...bundle.calls].reverse().find(c => c.path === '/api/v1/post/')!.body.referenceKey
        bundle.posts.set(id, { id, teamId: u.teamId, status: 'SCHEDULED', referenceKey: ref, type: 'TWITTER', body: {} })
        throw new Error('socket hang up')
      })
      const out = await publishNow(u.userId, draft)
      assert.strictEqual(out.status, 'publishing')
      assert.strictEqual(out.externalPostId, 'BP-MADE')
      assert.strictEqual(bundle.posts.size, 1)
    })

    it('a second request is refused while one is queued', async () => {
      const u = await onBundle()
      const draft = await newPost(u.accountId)
      await requestPublication(database, { userId: u.userId, draftId: draft, trigger: 'scheduled', scheduledAt: new Date(Date.now() + 3600_000), bundleConfigured: true })
      assert.strictEqual(
        await codeOf(requestPublication(database, { userId: u.userId, draftId: draft, trigger: 'manual', scheduledAt: new Date(), bundleConfigured: true })),
        'already_queued'
      )
    })

    it('publishes scheduled posts when due, through the app’s own scheduler', async () => {
      const u = await onBundle()
      const draft = await newPost(u.accountId)
      const at = new Date(Date.now() + 60_000)
      await requestPublication(database, { userId: u.userId, draftId: draft, trigger: 'scheduled', scheduledAt: at, bundleConfigured: true })
      await runDuePublications(deps(() => new Date()))
      assert.strictEqual(bundle.creates().length, 0)
      await runDuePublications(deps(() => new Date(at.getTime() + 1000)))
      assert.strictEqual(bundle.creates().length, 1)
    })

    it('retries a rate limit later, without having sent anything', async () => {
      const u = await onBundle()
      const draft = await newPost(u.accountId)
      bundle.answerNextCreates(() => new Response('{}', { status: 429, headers: { 'retry-after': '1' } }))
      const out = await publishNow(u.userId, draft)
      assert.strictEqual(out.status, 'scheduled')
      await runDuePublications(deps(() => new Date(Date.now() + 10 * 60_000)))
      assert.strictEqual((await publications(draft))[0]?.externalPostId, 'BP1')
    })

    it('refuses a post queued through Bundle once the identity switched away, without calling it', async () => {
      const u = await onBundle()
      const draft = await newPost(u.accountId)
      const row = await requestPublication(database, { userId: u.userId, draftId: draft, trigger: 'manual', scheduledAt: new Date(), bundleConfigured: true })
      await database
        .update(schema.identityPublishingSettingsTable)
        .set({ activeProvider: 'buffer' })
        .where(eq(schema.identityPublishingSettingsTable.accountId, u.accountId))
      const claimed = await claimPublication(database, row.id)
      const out = await executePublication(deps(), claimed!)
      assert.strictEqual(out.status, 'failed')
      assert.strictEqual(out.errorCode, 'not_connected')
      assert.strictEqual(bundle.creates().length, 0)
    })

    it('does not publish through Bundle when it is not set up on the server', async () => {
      const u = await onBundle()
      const draft = await newPost(u.accountId)
      assert.strictEqual(
        await codeOf(requestPublication(database, { userId: u.userId, draftId: draft, trigger: 'manual', scheduledAt: new Date(), bundleConfigured: false })),
        'not_configured'
      )
    })

    it('disconnecting cancels waiting posts and keeps history', async () => {
      const u = await onBundle()
      const sent = await newPost(u.accountId)
      await publishNow(u.userId, sent)
      const waiting = await newPost(u.accountId)
      await requestPublication(database, { userId: u.userId, draftId: waiting, trigger: 'scheduled', scheduledAt: new Date(Date.now() + 3600_000), bundleConfigured: true })
      const res = await disconnectBundleAccount(database, bdeps(), u.owner, 'TWITTER')
      assert.strictEqual(res.cancelled, 1)
      assert.strictEqual((await publications(waiting))[0]?.status, 'cancelled')
      assert.strictEqual((await publications(sent)).length, 1)
      assert.strictEqual(bundle.teams.get(u.teamId)!.accounts.size, 0)
      const rows = await database
        .select()
        .from(schema.platformConnectionsTable)
        .where(and(eq(schema.platformConnectionsTable.accountId, u.accountId), eq(schema.platformConnectionsTable.publishingProvider, 'bundle')))
      assert.strictEqual(rows.length, 1)
    })
  })

  describe('webhooks', () => {
    it('refuses a bad signature and a bad payload', async () => {
      const rawBody = JSON.stringify({ type: 'post.published', data: { id: 'x' } })
      assert.deepStrictEqual(
        await handleBundleWebhook(database, { bundle: bdeps(), publish: deps(), secret: SECRET }, { rawBody, signature: sign(`${rawBody} `) }),
        { status: 'invalid_signature' }
      )
      const junk = '{"nope":1}'
      assert.deepStrictEqual(
        await handleBundleWebhook(database, { bundle: bdeps(), publish: deps(), secret: SECRET }, { rawBody: junk, signature: sign(junk) }),
        { status: 'invalid_payload' }
      )
    })

    it('post.published confirms from the API, once; a replay is a duplicate', async () => {
      const u = await onBundle()
      const draft = await newPost(u.accountId)
      await publishNow(u.userId, draft)
      bundle.posts.get('BP1')!.status = 'POSTED'
      const event = { type: 'post.published', data: { id: 'BP1', teamId: u.teamId } }
      assert.deepStrictEqual(await webhook(event), { status: 'processed', type: 'post.published' })
      assert.strictEqual((await publications(draft))[0]?.status, 'published')
      assert.deepStrictEqual(await webhook(event), { status: 'duplicate' })
    })

    it('an event naming another team touches nothing', async () => {
      const u = await onBundle()
      const draft = await newPost(u.accountId)
      await publishNow(u.userId, draft)
      bundle.posts.get('BP1')!.status = 'POSTED'
      await webhook({ type: 'post.published', data: { id: 'BP1', teamId: 'NOPE-TEAM' } })
      assert.strictEqual((await publications(draft))[0]?.status, 'publishing')
    })

    it('social-account events re-sync from the API; team.deleted expires connections', async () => {
      const u = await onBundle()
      bundle.teams.get(u.teamId)!.accounts.clear()
      await webhook({ type: 'social-account.deleted', data: { id: 'SA', teamId: u.teamId } })
      assert.strictEqual((await getConnection(database, u.accountId, 'x', 'bundle'))?.status, 'expired')

      const v = await onBundle()
      await webhook({ type: 'team.deleted', data: { id: v.teamId } })
      assert.strictEqual((await getConnection(database, v.accountId, 'x', 'bundle'))?.status, 'expired')
      const [team] = await database.select().from(schema.bundleTeamsTable).where(eq(schema.bundleTeamsTable.accountId, v.accountId))
      assert.strictEqual(team?.bundleTeamId, null)
    })
  })
})
