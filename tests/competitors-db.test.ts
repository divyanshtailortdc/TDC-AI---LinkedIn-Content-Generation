import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/postgres-js'
import assert from 'node:assert'
import { after, describe, it } from 'node:test'
import postgres from 'postgres'
import * as schema from '../src/db/schema'
import { refreshDecision } from '../src/lib/competitors/cache'
import { CompetitorInputError } from '../src/lib/competitors/input'
import {
  cancelCompetitorRefresh,
  claimCompetitorRefresh,
  createCompetitor,
  deleteCompetitor,
  findCompetitorIntelIdentities,
  finishCompetitorRefreshFailure,
  finishCompetitorRefreshSuccess,
  getCompetitorInsightsRow,
  listCompetitors,
  requestCompetitorRefresh,
  rowState,
  updateCompetitor
} from '../src/lib/competitors/store'
import {
  COMPETITOR_MAX_RETRIES,
  COMPETITOR_REFRESH_STALE_MS,
  MAX_COMPETITORS,
  type CompetitorIntelligenceBrief
} from '../src/lib/competitors/types'

/**
 * Competitor storage against a real database: identity isolation, the
 * competitor limit under concurrent adds, and the refresh claim that keeps
 * two workers from researching one identity at once. Runs only when
 * DATABASE_URL is set in the environment (a scratch database with the
 * migrations applied), never from .env; every row it makes is removed.
 */

const url = process.env.DATABASE_URL
const tag = `qa-ci-${Date.now().toString(36)}`

const BRIEF: CompetitorIntelligenceBrief = {
  summary: 'ok',
  competitors: [],
  topThemes: [],
  emergingTopics: [],
  contentPatterns: [],
  audienceInsights: [],
  overlookedTopics: [],
  opportunities: [],
  recommendedAngles: [],
  generatedAt: new Date().toISOString()
}

const competitor = (name: string) => ({
  name,
  websiteUrl: `https://${name.toLowerCase()}.example.com`,
  profiles: [],
  notes: ''
})

describe('competitor storage', { skip: !url }, () => {
  const client = postgres(url!, { max: 6, prepare: false })
  const database = drizzle(client, { schema })
  after(async () => {
    await client`delete from auth_users where email like ${`${tag}-%`}`
    await client.end()
  })

  let n = 0
  const newIdentity = async () => {
    const name = `u${++n}`
    const [user] = await database
      .insert(schema.authUsersTable)
      .values({
        name,
        email: `${tag}-${name}@example.com`,
        emailVerified: true
      })
      .returning()
    const [a] = await database
      .insert(schema.accountsTable)
      .values({
        userId: user!.id,
        name: 'QA',
        handle: `${tag}-${n}`,
        headline: 'QA',
        profileLinks: {}
      })
      .returning()
    return a!.id
  }

  it('keeps each identity’s competitors to itself', async () => {
    const [a, b] = [await newIdentity(), await newIdentity()]
    const mine = await createCompetitor(database, a, competitor('Acme'))
    await createCompetitor(database, b, competitor('Beta'))

    assert.deepStrictEqual(
      (await listCompetitors(database, a)).map(c => c.name),
      ['Acme']
    )
    assert.deepStrictEqual(
      (await listCompetitors(database, b)).map(c => c.name),
      ['Beta']
    )
    // Another identity cannot edit or remove it, even with its id.
    await assert.rejects(
      updateCompetitor(database, b, mine.id, competitor('Hijacked')),
      CompetitorInputError
    )
    assert.strictEqual(await deleteCompetitor(database, b, mine.id), false)
    assert.deepStrictEqual(
      (await listCompetitors(database, a)).map(c => c.name),
      ['Acme']
    )
    // Removing the last competitor clears the research (and a pending
    // request); another identity's research stays.
    await requestCompetitorRefresh(database, a)
    await requestCompetitorRefresh(database, b)
    assert.strictEqual(await deleteCompetitor(database, a, mine.id), true)
    assert.deepStrictEqual(await listCompetitors(database, a), [])
    assert.strictEqual(await getCompetitorInsightsRow(database, a), null)
    assert.ok(await getCompetitorInsightsRow(database, b))
  })

  it('holds the limit when adds race', async () => {
    const a = await newIdentity()
    const results = await Promise.allSettled(
      Array.from({ length: MAX_COMPETITORS + 3 }, (_, i) =>
        createCompetitor(database, a, competitor(`C${i}`))
      )
    )
    assert.strictEqual(
      results.filter(r => r.status === 'fulfilled').length,
      MAX_COMPETITORS
    )
    assert.strictEqual(
      (await listCompetitors(database, a)).length,
      MAX_COMPETITORS
    )
  })

  it('lets only one worker claim a refresh, and recovers a stale one', async () => {
    const a = await newIdentity()
    const now = new Date()
    const claims = await Promise.all(
      [1, 2, 3].map(() => claimCompetitorRefresh(database, a, now))
    )
    assert.strictEqual(
      claims.filter(Boolean).length,
      1,
      'exactly one claim wins'
    )
    assert.strictEqual(
      await claimCompetitorRefresh(
        database,
        a,
        new Date(now.getTime() + 60_000)
      ),
      null
    )

    // A worker that died leaves a stale claim, which a later pass takes over.
    const later = new Date(now.getTime() + COMPETITOR_REFRESH_STALE_MS + 60_000)
    const takeover = await claimCompetitorRefresh(database, a, later)
    assert.ok(takeover)
    assert.strictEqual(
      (await getCompetitorInsightsRow(database, a))!.attempts,
      1,
      'taking over a dead claim counts as a failed attempt'
    )
    // The dead worker's late finish is ignored: the claim is no longer its own.
    const stale = claims.find(Boolean)!
    assert.strictEqual(
      await finishCompetitorRefreshSuccess(database, stale, {
        brief: BRIEF,
        sources: [],
        coverage: [],
        counts: {},
        competitorsHash: 'x',
        competitorIds: [],
        modelUsed: 'm',
        fetchedAt: later,
        expiresAt: later
      }),
      false
    )
    assert.strictEqual(await cancelCompetitorRefresh(database, takeover!), true)
    assert.strictEqual(
      (await getCompetitorInsightsRow(database, a))!.status,
      'idle'
    )
  })

  it('counts failures, keeps the last brief, and keeps a request made during the run', async () => {
    const a = await newIdentity()
    const t0 = new Date()
    const first = (await claimCompetitorRefresh(database, a, t0))!
    assert.ok(
      await finishCompetitorRefreshSuccess(database, first, {
        brief: BRIEF,
        sources: [],
        coverage: [],
        counts: {},
        competitorsHash: 'h',
        competitorIds: [],
        modelUsed: 'm',
        fetchedAt: t0,
        expiresAt: new Date(t0.getTime() + 86_400_000)
      })
    )

    const t1 = new Date(t0.getTime() + 60_000)
    const second = (await claimCompetitorRefresh(database, a, t1))!
    // "Refresh now" pressed while the second run is going.
    await requestCompetitorRefresh(database, a, new Date(t1.getTime() + 1_000))
    assert.ok(
      await finishCompetitorRefreshFailure(
        database,
        second,
        'search failed',
        new Date(t1.getTime() + 2_000)
      )
    )
    let row = (await getCompetitorInsightsRow(database, a))!
    assert.strictEqual(row.status, 'failed')
    assert.strictEqual(row.attempts, 1)
    assert.deepStrictEqual(row.brief, BRIEF, 'the last good brief stays')
    assert.ok(row.requestedAt, 'the request made during the run is kept')
    assert.strictEqual(
      refreshDecision({
        enabled: true,
        competitorCount: 1,
        currentHash: 'h',
        row: rowState(row),
        refreshDays: 14,
        now: new Date(t1.getTime() + 3_000)
      }).reason,
      'requested'
    )

    // A permanent failure uses up the retries at once.
    const third = (await claimCompetitorRefresh(
      database,
      a,
      new Date(t1.getTime() + 4_000)
    ))!
    await finishCompetitorRefreshFailure(
      database,
      third,
      'nothing to research',
      new Date(t1.getTime() + 5_000),
      {
        permanent: true
      }
    )
    row = (await getCompetitorInsightsRow(database, a))!
    assert.strictEqual(row.attempts, COMPETITOR_MAX_RETRIES)
    assert.strictEqual(
      row.requestedAt,
      null,
      'a request older than the run that served it is cleared'
    )
  })

  it('schedules only identities that turned the capability on and have competitors', async () => {
    const [on, off, empty] = [
      await newIdentity(),
      await newIdentity(),
      await newIdentity()
    ]
    await createCompetitor(database, on, competitor('Acme'))
    await createCompetitor(database, off, competitor('Acme'))
    for (const [accountId, enabled] of [
      [on, true],
      [off, false],
      [empty, true]
    ] as const) {
      await database.insert(schema.preferencesTable).values({
        accountId,
        aiSkills: { competitor_intelligence: { enabled } }
      })
    }
    const found = (await findCompetitorIntelIdentities(database)).map(
      r => r.accountId
    )
    assert.ok(found.includes(on))
    assert.ok(!found.includes(off))
    assert.ok(!found.includes(empty))
    // Deleting the identity removes its competitors and research (cascade).
    await database
      .delete(schema.accountsTable)
      .where(eq(schema.accountsTable.id, on))
    assert.deepStrictEqual(await listCompetitors(database, on), [])
  })
})
