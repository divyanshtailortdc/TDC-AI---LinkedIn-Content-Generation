import {
  goalsTable,
  ideasTable,
  performanceInsightsTable,
  postDraftsTable,
  postMediaTable,
  postMetricsTable,
  publicationsTable,
  schedulesTable,
  type PerformanceInsightRow,
  type PostMetricRow
} from '@/db/schema'
import { formatOf } from '@/lib/formats'
import type { PlatformId } from '@/lib/platforms'
import { resolveMediaFormat } from '@/lib/formats/media'
import { inKnownFormat } from '@/lib/known-formats'
import { and, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm'
import type { PgDatabase } from 'drizzle-orm/pg-core'
import type { PostgresJsQueryResultHKT } from 'drizzle-orm/postgres-js'
import { statFacts, type PerformancePost } from './analyze'
import {
  EMPTY_METRICS,
  hasResults,
  MANUAL_METRIC_FIELDS,
  pickMetrics,
  type ManualMetricField,
  type MetricValues
} from './numbers'
import type { PerformanceContext, PlatformPerformance } from './types'

/**
 * The database side of post performance: results per post (post_metrics),
 * entered by hand or read from Buffer, and what each platform's results
 * taught (performance_insights). Every query is scoped to the identity.
 * Takes the database as an argument so tests can run it on any connection.
 */

export type PerformanceDb = PgDatabase<PostgresJsQueryResultHKT, any, any>

/** Most posts read per identity: the newest ones. */
const MAX_POSTS = 150

export const valuesOf = (row: Pick<PostMetricRow, keyof MetricValues>): MetricValues => ({
  impressions: row.impressions,
  reach: row.reach,
  views: row.views,
  reactions: row.reactions,
  comments: row.comments,
  shares: row.shares,
  saves: row.saves,
  reposts: row.reposts,
  clicks: row.clicks,
  engagementRate: row.engagementRate
})

/** What the published list and the post page show about a post's results. */
export type PostResults = {
  source: 'manual' | 'automatic'
  values: MetricValues
  recordedAt: string
  /** Hand-entered numbers, so the form can be filled in again. */
  manual: MetricValues | null
  /** Why Buffer's results could not be read, when they could not. */
  automaticError: string | null
}

/** The results of the identity's posts among `postIds`, by post. */
export async function loadResultsForPosts(
  database: PerformanceDb,
  accountId: string,
  postIds: string[]
): Promise<Map<string, PostResults>> {
  const out = new Map<string, PostResults>()
  if (postIds.length === 0) return out
  const rows = await database
    .select()
    .from(postMetricsTable)
    .where(and(eq(postMetricsTable.accountId, accountId), inArray(postMetricsTable.draftId, postIds)))
  const byPost = new Map<string, PostMetricRow[]>()
  for (const row of rows) {
    const list = byPost.get(row.draftId!) ?? []
    list.push(row)
    byPost.set(row.draftId!, list)
  }
  for (const [postId, list] of byPost) {
    const withValues = list.map(r => ({ ...r, values: valuesOf(r) }))
    const chosen = pickMetrics(withValues)
    const manual = withValues.find(r => r.source === 'manual')
    const automatic = withValues.find(r => r.source === 'automatic')
    if (!chosen && !manual && !automatic?.error) continue
    out.set(postId, {
      source: chosen?.source ?? 'manual',
      values: chosen?.values ?? EMPTY_METRICS,
      recordedAt: (chosen ?? manual ?? automatic)!.recordedAt.toISOString(),
      manual: manual ? manual.values : null,
      automaticError: automatic?.error ?? null
    })
  }
  return out
}

/** A published post with no results yet: the page asks for them. */
export type UnmeasuredPost = {
  id: string
  platform: string
  hook: string
  postedAt: Date
}

/**
 * The identity's published posts (newest MAX_POSTS), split into those with
 * results (each with the row that speaks for it) and those without.
 */
export async function loadPerformancePosts(
  database: PerformanceDb,
  accountId: string
): Promise<{ posts: PerformancePost[]; unmeasured: UnmeasuredPost[] }> {
  const drafts = await database
    .select({
      id: postDraftsTable.id,
      platform: postDraftsTable.platform,
      formatId: postDraftsTable.formatId,
      mediaFormat: postDraftsTable.mediaFormat,
      hook: postDraftsTable.hook,
      body: postDraftsTable.body,
      postedAt: postDraftsTable.postedAt,
      topic: ideasTable.title,
      goal: goalsTable.title,
      hasImage: sql<boolean>`exists (
        select 1 from ${postMediaTable}
        where ${postMediaTable.draftId} = ${postDraftsTable.id}
          and ${postMediaTable.status} = 'active'
          and ${postMediaTable.imageUrl} is not null
      )`
    })
    .from(postDraftsTable)
    .leftJoin(ideasTable, eq(ideasTable.id, postDraftsTable.ideaId))
    .leftJoin(goalsTable, eq(goalsTable.id, ideasTable.goalId))
    .where(
      and(
        eq(postDraftsTable.accountId, accountId),
        isNotNull(postDraftsTable.postedAt),
        inKnownFormat()
      )
    )
    .orderBy(desc(postDraftsTable.postedAt))
    .limit(MAX_POSTS)
  if (drafts.length === 0) return { posts: [], unmeasured: [] }

  const metricRows = await database
    .select()
    .from(postMetricsTable)
    .where(
      and(
        eq(postMetricsTable.accountId, accountId),
        inArray(
          postMetricsTable.draftId,
          drafts.map(d => d.id)
        )
      )
    )
  const rowsByPost = new Map<string, Array<PostMetricRow & { values: MetricValues }>>()
  for (const row of metricRows) {
    const list = rowsByPost.get(row.draftId!) ?? []
    list.push({ ...row, values: valuesOf(row) })
    rowsByPost.set(row.draftId!, list)
  }

  const posts: PerformancePost[] = []
  const unmeasured: UnmeasuredPost[] = []
  for (const d of drafts) {
    const chosen = pickMetrics(rowsByPost.get(d.id) ?? [])
    if (!chosen) {
      unmeasured.push({ id: d.id, platform: d.platform, hook: d.hook || d.body.slice(0, 120), postedAt: d.postedAt! })
      continue
    }
    posts.push({
      id: d.id,
      platform: d.platform,
      postType: resolveMediaFormat(formatOf(d.formatId), d.mediaFormat, { image: Boolean(d.hasImage) }),
      hook: d.hook,
      body: d.body,
      topic: d.topic ?? null,
      goal: d.goal ?? null,
      postedAt: d.postedAt!,
      metrics: chosen.values,
      source: chosen.source
    })
  }
  return { posts, unmeasured }
}

/** The zone weekdays and hours are read in: the identity's schedule's, else UTC. */
export async function identityTimeZone(database: PerformanceDb, accountId: string): Promise<string> {
  const [row] = await database
    .select({ timezone: schedulesTable.timezone })
    .from(schedulesTable)
    .where(eq(schedulesTable.accountId, accountId))
    .limit(1)
  return row?.timezone || 'UTC'
}

export class PostResultsError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PostResultsError'
  }
}

/**
 * Saves the results typed in for one of the identity's published posts (any
 * platform, published through the app or marked posted). Blank fields stay
 * null; all blank removes the hand-entered results.
 */
export async function saveManualResults(
  database: PerformanceDb,
  input: {
    accountId: string
    postId: string
    values: Partial<Record<ManualMetricField, number | null>>
    notes?: string | null
    now?: Date
  }
): Promise<'saved' | 'cleared'> {
  const now = input.now ?? new Date()
  const [post] = await database
    .select({ id: postDraftsTable.id, platform: postDraftsTable.platform, postedAt: postDraftsTable.postedAt })
    .from(postDraftsTable)
    .where(and(eq(postDraftsTable.id, input.postId), eq(postDraftsTable.accountId, input.accountId)))
    .limit(1)
  if (!post) throw new PostResultsError('Post not found.')
  if (!post.postedAt) throw new PostResultsError('Results can be added once the post is published or marked as posted.')

  const values = Object.fromEntries(
    MANUAL_METRIC_FIELDS.map(field => [field, input.values[field] ?? null])
  ) as Record<ManualMetricField, number | null>
  const manualKey = and(eq(postMetricsTable.draftId, post.id), eq(postMetricsTable.source, 'manual'))
  if (!hasResults({ ...EMPTY_METRICS, ...values })) {
    await database.delete(postMetricsTable).where(and(eq(postMetricsTable.accountId, input.accountId), manualKey))
    return 'cleared'
  }

  const [publication] = await database
    .select({ id: publicationsTable.id })
    .from(publicationsTable)
    .where(and(eq(publicationsTable.draftId, post.id), eq(publicationsTable.status, 'published')))
    .orderBy(desc(publicationsTable.publishedAt))
    .limit(1)
  const notes = input.notes?.trim().slice(0, 500) || null
  await database
    .insert(postMetricsTable)
    .values({
      accountId: input.accountId,
      draftId: post.id,
      publicationId: publication?.id ?? null,
      platform: post.platform,
      source: 'manual',
      ...values,
      notes,
      recordedAt: now,
      updatedAt: now
    })
    .onConflictDoUpdate({
      target: [postMetricsTable.draftId, postMetricsTable.source],
      targetWhere: isNotNull(postMetricsTable.draftId),
      set: { ...values, notes, publicationId: publication?.id ?? null, recordedAt: now, updatedAt: now }
    })
  return 'saved'
}

/** Writes what was read from Buffer for a post (or why it could not be). */
export async function upsertAutomaticResults(
  database: PerformanceDb,
  input: {
    accountId: string
    postId: string
    publicationId: string
    platform: PlatformId
    fields: {
      values?: MetricValues
      extra?: Record<string, number>
      platformUpdatedAt?: Date | null
      error?: string | null
    }
    now: Date
  }
): Promise<void> {
  const { fields, now } = input
  // A refusal or an empty answer keeps the last numbers read.
  const numbers = fields.values ? { ...fields.values, extra: fields.extra ?? {} } : {}
  const set = {
    ...numbers,
    publicationId: input.publicationId,
    error: fields.error ?? null,
    ...(fields.platformUpdatedAt !== undefined ? { platformUpdatedAt: fields.platformUpdatedAt } : {}),
    recordedAt: now,
    updatedAt: now
  }
  await database
    .insert(postMetricsTable)
    .values({
      accountId: input.accountId,
      draftId: input.postId,
      platform: input.platform,
      source: 'automatic',
      ...set
    })
    .onConflictDoUpdate({
      target: [postMetricsTable.draftId, postMetricsTable.source],
      targetWhere: isNotNull(postMetricsTable.draftId),
      set
    })
}

export async function listInsightRows(
  database: PerformanceDb,
  accountId: string
): Promise<PerformanceInsightRow[]> {
  return database
    .select()
    .from(performanceInsightsTable)
    .where(eq(performanceInsightsTable.accountId, accountId))
}

/** Turns a lesson off (it is never followed or proposed again) or back on. */
export async function setLessonOff(
  database: PerformanceDb,
  input: { accountId: string; platform: string; lessonId: string; off: boolean }
): Promise<boolean> {
  return database.transaction(async tx => {
    const [row] = await tx
      .select()
      .from(performanceInsightsTable)
      .where(
        and(
          eq(performanceInsightsTable.accountId, input.accountId),
          eq(performanceInsightsTable.platform, input.platform as PerformanceInsightRow['platform'])
        )
      )
      .for('update')
      .limit(1)
    if (!row) return false
    const isOff = row.dismissed.some(d => d.id === input.lessonId)
    if (input.off === isOff) return true
    let dismissed = row.dismissed
    if (input.off) {
      const lesson = row.lessons.find(l => l.id === input.lessonId)
      if (!lesson) return false
      dismissed = [...dismissed, { id: lesson.id, kind: lesson.kind, direction: lesson.direction, lesson: lesson.lesson }]
    } else {
      dismissed = dismissed.filter(d => d.id !== input.lessonId)
    }
    await tx
      .update(performanceInsightsTable)
      .set({ dismissed, updatedAt: new Date() })
      .where(eq(performanceInsightsTable.id, row.id))
    return true
  })
}

/** At most this many openings of the best posts per platform go into prompts. */
const MAX_BEST_OPENINGS = 3

/**
 * What the results taught, per platform, for prompts (GenerationContext):
 * the lessons still on, the code-measured facts, and the openings of the
 * best posts. Undefined when nothing was learned anywhere.
 */
export async function loadPerformanceContext(
  database: PerformanceDb,
  accountId: string
): Promise<PerformanceContext | undefined> {
  const rows = await listInsightRows(database, accountId)
  const useful = rows.filter(r => r.postsWithResults > 0 && (r.lessons.length > 0 || r.stats))
  if (useful.length === 0) return undefined

  const topIds = useful.flatMap(r =>
    r.ranking.filter(x => x.tier === 'top').slice(0, MAX_BEST_OPENINGS).map(x => x.postId)
  )
  const hooks = topIds.length
    ? await database
        .select({ id: postDraftsTable.id, hook: postDraftsTable.hook })
        .from(postDraftsTable)
        .where(and(eq(postDraftsTable.accountId, accountId), inArray(postDraftsTable.id, topIds)))
    : []
  const hookOf = new Map(hooks.map(h => [h.id, h.hook.trim()]))

  const platforms: PlatformPerformance[] = useful.map(r => {
    const off = new Set(r.dismissed.map(d => d.id))
    return {
      platform: r.platform,
      measure: r.stats?.measure ?? 'interactions',
      postsWithResults: r.postsWithResults,
      summary: r.status === 'ready' ? r.summary : null,
      lessons: r.status === 'failed' || r.status === 'ready' ? r.lessons.filter(l => !off.has(l.id)) : [],
      facts: statFacts(r.stats),
      bestOpenings: r.ranking
        .filter(x => x.tier === 'top')
        .slice(0, MAX_BEST_OPENINGS)
        .map(x => hookOf.get(x.postId))
        .filter((h): h is string => !!h)
    }
  })
  const withSomething = platforms.filter(
    p => p.lessons.length > 0 || p.facts.length > 0 || p.bestOpenings.length > 0
  )
  return withSomething.length > 0 ? { platforms: withSomething } : undefined
}
