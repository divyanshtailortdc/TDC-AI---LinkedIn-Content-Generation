import { linkedinInsightsTable, type LinkedInInsightRow } from '@/db/schema'
import { eq, and, sql } from 'drizzle-orm'
import type { PgDatabase } from 'drizzle-orm/pg-core'
import type { PostgresJsQueryResultHKT } from 'drizzle-orm/postgres-js'
import {
  LINKEDIN_REFRESH_COOLDOWN_MS,
  LINKEDIN_REFRESH_STALE_MS,
  type LinkedInResearchBrief,
  type LinkedInResearchCounts,
  type LinkedInResearchSource,
  type PlannedLinkedInQuery
} from './types'
import { evaluateLinkedInInsightsStaleness } from './cache'

/**
 * Persistence lifecycle for linkedin_insights, parameterized over `database`
 * so unit/DB tests can run directly against a test database (matching
 * src/lib/profile-insights/claim.ts).
 */

export type LinkedInInsightsDb = PgDatabase<PostgresJsQueryResultHKT, any, any>

export interface LinkedInRefreshClaim {
  accountId: string
  contextHash: string
  startedAt: Date
}

export async function getLinkedInInsightsRow(
  database: LinkedInInsightsDb,
  accountId: string
): Promise<LinkedInInsightRow | null> {
  const [row] = await database
    .select()
    .from(linkedinInsightsTable)
    .where(eq(linkedinInsightsTable.accountId, accountId))
    .limit(1)
  return row ?? null
}

/**
 * Atomically claims a refresh for one identity. Returns null when:
 * - another refresh is currently running (not past LINKEDIN_REFRESH_STALE_MS), OR
 * - `force` is false and the row was already fetched within the cooldown window
 *   with the same contextHash and is not expired/failed.
 *
 * Existing brief/sources/queries are preserved during refresh so a failed
 * refresh never erases the last good brief.
 */
export async function claimLinkedInRefresh(
  database: LinkedInInsightsDb,
  accountId: string,
  contextHash: string,
  options: { force?: boolean; now?: Date } = {}
): Promise<LinkedInRefreshClaim | null> {
  const now = options.now ?? new Date()
  const staleBefore = new Date(now.getTime() - LINKEDIN_REFRESH_STALE_MS)
  const cooldownBefore = new Date(now.getTime() - LINKEDIN_REFRESH_COOLDOWN_MS)
  const t = linkedinInsightsTable

  const notRunning = sql`(${t.status} <> 'refreshing' or ${t.startedAt} is null or ${t.startedAt} < ${staleBefore.toISOString()}::timestamptz)`
  const allowedByFreshness = options.force
    ? sql`true`
    : sql`(${t.brief} is null or ${t.status} = 'failed' or ${t.contextHash} is distinct from ${contextHash} or ${t.expiresAt} is null or ${t.expiresAt} <= ${now.toISOString()}::timestamptz or ${t.fetchedAt} is null or ${t.fetchedAt} < ${cooldownBefore.toISOString()}::timestamptz)`

  const [row] = await database
    .insert(t)
    .values({
      accountId,
      status: 'refreshing',
      contextHash,
      error: null,
      startedAt: now,
      updatedAt: now
    })
    .onConflictDoUpdate({
      target: [t.accountId],
      set: {
        status: 'refreshing',
        error: null,
        startedAt: now,
        updatedAt: now
      },
      setWhere: sql`${notRunning} and ${allowedByFreshness}`
    })
    .returning({ startedAt: t.startedAt })

  return row?.startedAt
    ? { accountId, contextHash, startedAt: row.startedAt }
    : null
}

/**
 * Records a successful LinkedIn research refresh, only if this claim is still
 * the active one (prevents late finishers from overwriting newer refreshes).
 */
export async function finishLinkedInRefreshSuccess(
  database: LinkedInInsightsDb,
  claim: LinkedInRefreshClaim,
  values: {
    brief: LinkedInResearchBrief
    sources: LinkedInResearchSource[]
    queries: PlannedLinkedInQuery[]
    counts: LinkedInResearchCounts
    modelUsed: string
    fetchedAt: Date
    expiresAt: Date
  }
): Promise<boolean> {
  const t = linkedinInsightsTable
  const updated = await database
    .update(t)
    .set({
      status: 'ready',
      contextHash: claim.contextHash,
      brief: values.brief,
      sources: values.sources,
      queries: values.queries,
      counts: values.counts,
      modelUsed: values.modelUsed,
      error: null,
      fetchedAt: values.fetchedAt,
      expiresAt: values.expiresAt,
      updatedAt: values.fetchedAt
    })
    .where(
      and(
        eq(t.accountId, claim.accountId),
        eq(t.startedAt, claim.startedAt)
      )
    )
    .returning({ id: t.id })
  return updated.length > 0
}

/**
 * Records a failed LinkedIn research refresh, preserving any earlier brief,
 * sources, and contextHash so existing cached data stays distinguishable.
 */
export async function finishLinkedInRefreshFailure(
  database: LinkedInInsightsDb,
  claim: LinkedInRefreshClaim,
  errorMessage: string,
  now: Date = new Date()
): Promise<boolean> {
  const t = linkedinInsightsTable
  const updated = await database
    .update(t)
    .set({
      status: 'failed',
      error: errorMessage.slice(0, 1000),
      updatedAt: now
    })
    .where(
      and(
        eq(t.accountId, claim.accountId),
        eq(t.startedAt, claim.startedAt)
      )
    )
    .returning({ id: t.id })
  return updated.length > 0
}

/**
 * Marks an identity's cached LinkedIn research as immediately expired so the
 * next read/ideation check triggers a refresh, while retaining prior data.
 */
export async function invalidateLinkedInInsights(
  database: LinkedInInsightsDb,
  accountId: string,
  now: Date = new Date()
): Promise<boolean> {
  const updated = await database
    .update(linkedinInsightsTable)
    .set({
      expiresAt: now,
      contextHash: null,
      updatedAt: now
    })
    .where(eq(linkedinInsightsTable.accountId, accountId))
    .returning({ id: linkedinInsightsTable.id })
  return updated.length > 0
}

/** Helper to turn a DB row into its staleness evaluation. */
export function stalenessOfRow(
  row: LinkedInInsightRow | null,
  currentContextHash: string,
  now: Date = new Date()
) {
  return evaluateLinkedInInsightsStaleness(
    row
      ? {
          status: row.status,
          contextHash: row.contextHash,
          startedAt: row.startedAt,
          fetchedAt: row.fetchedAt,
          expiresAt: row.expiresAt,
          hasBrief: Boolean(row.brief)
        }
      : null,
    currentContextHash,
    now
  )
}
