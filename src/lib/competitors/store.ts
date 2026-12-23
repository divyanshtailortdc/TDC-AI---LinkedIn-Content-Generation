import {
  competitorInsightsTable,
  competitorsTable,
  preferencesTable,
  type CompetitorInsightRow,
  type CompetitorRow
} from '@/db/schema'
import { and, asc, count, eq, sql } from 'drizzle-orm'
import type { PgDatabase } from 'drizzle-orm/pg-core'
import type { PostgresJsQueryResultHKT } from 'drizzle-orm/postgres-js'
import type { CompetitorRowState } from './cache'
import type { CleanCompetitor } from './input'
import { CompetitorInputError } from './input'
import {
  COMPETITOR_MAX_RETRIES,
  COMPETITOR_REFRESH_STALE_MS,
  MAX_COMPETITORS,
  type CompetitorCoverage,
  type CompetitorIntelligenceBrief,
  type CompetitorResearchCounts,
  type CompetitorSource
} from './types'

/**
 * Persistence for competitors and their research. Every function takes the
 * identity's id and scopes every query to it: a competitor id from another
 * identity matches nothing. Parameterized over `database` so DB tests can
 * run against a scratch database (as src/lib/linkedin-insights/store.ts).
 */

export type CompetitorsDb = PgDatabase<PostgresJsQueryResultHKT, any, any>

export async function listCompetitors(
  database: CompetitorsDb,
  accountId: string
): Promise<CompetitorRow[]> {
  return database
    .select()
    .from(competitorsTable)
    .where(eq(competitorsTable.accountId, accountId))
    .orderBy(asc(competitorsTable.createdAt), asc(competitorsTable.id))
}

export async function createCompetitor(
  database: CompetitorsDb,
  accountId: string,
  input: CleanCompetitor
): Promise<CompetitorRow> {
  return database.transaction(async tx => {
    // Serializes adds for one identity, so two at once cannot pass the limit.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`competitors:${accountId}`}))`
    )
    const [{ n }] = (await tx
      .select({ n: count() })
      .from(competitorsTable)
      .where(eq(competitorsTable.accountId, accountId))) as [{ n: number }]
    if (n >= MAX_COMPETITORS) {
      throw new CompetitorInputError(
        `You can add up to ${MAX_COMPETITORS} competitors.`
      )
    }
    const [row] = await tx
      .insert(competitorsTable)
      .values({ accountId, ...input })
      .returning()
    return row!
  })
}

export async function updateCompetitor(
  database: CompetitorsDb,
  accountId: string,
  competitorId: string,
  input: CleanCompetitor
): Promise<CompetitorRow> {
  const [row] = await database
    .update(competitorsTable)
    .set({ ...input, updatedAt: new Date() })
    .where(
      and(
        eq(competitorsTable.id, competitorId),
        eq(competitorsTable.accountId, accountId)
      )
    )
    .returning()
  if (!row)
    throw new CompetitorInputError(
      'That competitor was removed. Reload the page.'
    )
  return row
}

/**
 * Removes a competitor. Its part of the last brief stays until the next
 * refresh, which no longer covers it. Removing the last one clears the
 * research too: with no competitors nothing would ever refresh it, so the
 * old brief would steer generation, and a pending request wait, for good.
 */
export async function deleteCompetitor(
  database: CompetitorsDb,
  accountId: string,
  competitorId: string
): Promise<boolean> {
  return database.transaction(async tx => {
    const removed = await tx
      .delete(competitorsTable)
      .where(
        and(
          eq(competitorsTable.id, competitorId),
          eq(competitorsTable.accountId, accountId)
        )
      )
      .returning({ id: competitorsTable.id })
    if (removed.length === 0) return false
    const [left] = await tx
      .select({ n: count() })
      .from(competitorsTable)
      .where(eq(competitorsTable.accountId, accountId))
    if ((left?.n ?? 0) === 0) {
      await tx
        .delete(competitorInsightsTable)
        .where(eq(competitorInsightsTable.accountId, accountId))
    }
    return true
  })
}

export async function getCompetitorInsightsRow(
  database: CompetitorsDb,
  accountId: string
): Promise<CompetitorInsightRow | null> {
  const [row] = await database
    .select()
    .from(competitorInsightsTable)
    .where(eq(competitorInsightsTable.accountId, accountId))
    .limit(1)
  return row ?? null
}

/** The row as the pure scheduling logic reads it. */
export function rowState(
  row: CompetitorInsightRow | null
): CompetitorRowState | null {
  return row
    ? {
        status: row.status,
        competitorsHash: row.competitorsHash,
        startedAt: row.startedAt,
        fetchedAt: row.fetchedAt,
        expiresAt: row.expiresAt,
        attempts: row.attempts,
        updatedAt: row.updatedAt,
        requestedAt: row.requestedAt,
        hasBrief: Boolean(row.brief)
      }
    : null
}

/** "Refresh now": the next pass (or the one started right after) researches it. */
export async function requestCompetitorRefresh(
  database: CompetitorsDb,
  accountId: string,
  now: Date = new Date()
): Promise<void> {
  const t = competitorInsightsTable
  await database
    .insert(t)
    .values({ accountId, requestedAt: now, updatedAt: now })
    .onConflictDoUpdate({ target: [t.accountId], set: { requestedAt: now } })
}

export interface CompetitorRefreshClaim {
  accountId: string
  startedAt: Date
}

/**
 * Atomically claims a refresh. Null while another one runs (and is not past
 * COMPETITOR_REFRESH_STALE_MS), so two processes never research the same
 * identity at once. The previous brief stays until this one succeeds.
 */
export async function claimCompetitorRefresh(
  database: CompetitorsDb,
  accountId: string,
  now: Date = new Date()
): Promise<CompetitorRefreshClaim | null> {
  const t = competitorInsightsTable
  const staleBefore = new Date(now.getTime() - COMPETITOR_REFRESH_STALE_MS)
  const [row] = await database
    .insert(t)
    .values({
      accountId,
      status: 'refreshing',
      startedAt: now,
      error: null,
      updatedAt: now
    })
    .onConflictDoUpdate({
      target: [t.accountId],
      set: {
        status: 'refreshing',
        startedAt: now,
        error: null,
        // Taking over a claim left 'refreshing' (its process was killed, as
        // a serverless function past its limit is) counts as a failed
        // attempt, so the retry cap stops one that dies every time.
        attempts: sql`case when ${t.status} = 'refreshing' then ${t.attempts} + 1 else ${t.attempts} end`
      },
      setWhere: sql`(${t.status} <> 'refreshing' or ${t.startedAt} is null or ${t.startedAt} < ${staleBefore.toISOString()}::timestamptz)`
    })
    .returning({ startedAt: t.startedAt })
  return row?.startedAt ? { accountId, startedAt: row.startedAt } : null
}

/** A request made while this refresh ran is kept, so it runs again with the latest settings. */
const keepLaterRequest = (claim: CompetitorRefreshClaim) =>
  sql`case when ${competitorInsightsTable.requestedAt} > ${claim.startedAt.toISOString()}::timestamptz then ${competitorInsightsTable.requestedAt} else null end`

const ownsClaim = (claim: CompetitorRefreshClaim) =>
  and(
    eq(competitorInsightsTable.accountId, claim.accountId),
    eq(competitorInsightsTable.startedAt, claim.startedAt),
    eq(competitorInsightsTable.status, 'refreshing')
  )

export async function finishCompetitorRefreshSuccess(
  database: CompetitorsDb,
  claim: CompetitorRefreshClaim,
  values: {
    brief: CompetitorIntelligenceBrief
    sources: CompetitorSource[]
    coverage: CompetitorCoverage[]
    counts: CompetitorResearchCounts
    competitorsHash: string
    competitorIds: string[]
    modelUsed: string
    fetchedAt: Date
    expiresAt: Date
  }
): Promise<boolean> {
  const updated = await database
    .update(competitorInsightsTable)
    .set({
      status: 'ready',
      brief: values.brief,
      sources: values.sources,
      coverage: values.coverage,
      counts: values.counts,
      competitorsHash: values.competitorsHash,
      competitorIds: values.competitorIds,
      modelUsed: values.modelUsed,
      error: null,
      attempts: 0,
      requestedAt: keepLaterRequest(claim),
      fetchedAt: values.fetchedAt,
      expiresAt: values.expiresAt,
      updatedAt: values.fetchedAt
    })
    .where(ownsClaim(claim))
    .returning({ id: competitorInsightsTable.id })
  return updated.length > 0
}

/**
 * A failed refresh: the last good brief stays, and the attempt is counted for
 * backoff. `permanent` (nothing to research, no search configured) uses up
 * the retries at once: trying again soon would fail the same way.
 */
export async function finishCompetitorRefreshFailure(
  database: CompetitorsDb,
  claim: CompetitorRefreshClaim,
  errorMessage: string,
  now: Date = new Date(),
  options: { permanent?: boolean } = {}
): Promise<boolean> {
  const t = competitorInsightsTable
  const updated = await database
    .update(t)
    .set({
      status: 'failed',
      error: errorMessage.slice(0, 1000),
      attempts: options.permanent
        ? COMPETITOR_MAX_RETRIES
        : sql`${t.attempts} + 1`,
      requestedAt: keepLaterRequest(claim),
      updatedAt: now
    })
    .where(ownsClaim(claim))
    .returning({ id: t.id })
  return updated.length > 0
}

/**
 * Ends a refresh that was stopped because the capability was turned off
 * meanwhile: nothing is saved, and the row goes back to what it was.
 */
export async function cancelCompetitorRefresh(
  database: CompetitorsDb,
  claim: CompetitorRefreshClaim,
  now: Date = new Date()
): Promise<boolean> {
  const t = competitorInsightsTable
  const updated = await database
    .update(t)
    .set({
      status: sql`case when ${t.brief} is null then 'idle' else 'ready' end`,
      requestedAt: null,
      updatedAt: now
    })
    .where(ownsClaim(claim))
    .returning({ id: t.id })
  return updated.length > 0
}

/**
 * Identities with Competitor Intelligence on and at least one competitor:
 * the only ones the background pass looks at. Everyone else costs nothing.
 */
export async function findCompetitorIntelIdentities(
  database: CompetitorsDb
): Promise<Array<{ accountId: string; aiSkills: unknown }>> {
  const p = preferencesTable
  return database
    .select({ accountId: p.accountId, aiSkills: p.aiSkills })
    .from(p)
    .where(
      and(
        sql`${p.aiSkills} -> 'competitor_intelligence' ->> 'enabled' = 'true'`,
        sql`exists (select 1 from ${competitorsTable} where ${competitorsTable.accountId} = ${p.accountId})`
      )
    )
}
