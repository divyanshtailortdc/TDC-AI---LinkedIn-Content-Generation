import {
  ideasTable,
  postDraftsTable,
  postMetricsTable,
  publicationsTable,
  samplePostsTable,
  type PostMetricRow
} from '@/db/schema'
import { and, desc, eq, isNotNull } from 'drizzle-orm'
import type { PgDatabase } from 'drizzle-orm/pg-core'
import type { PostgresJsQueryResultHKT } from 'drizzle-orm/postgres-js'
import { getLinkedInInsightsRow } from '@/lib/linkedin-insights/store'
import { hasAnyEngagementMetric, sanitizeMetricValue } from './metrics'
import { analyzeLinkedInContent } from './analyze'
import type {
  LinkedInAnalyticsDraftInput,
  LinkedInAnalyticsReport,
  PostMetricEntry
} from './types'

export type LinkedInAnalyticsDb = PgDatabase<PostgresJsQueryResultHKT, any, any>

export interface UpsertManualMetricsInput {
  accountId: string
  publicationId: string
  draftId?: string | null
  impressions?: unknown
  reactions?: unknown
  comments?: unknown
  shares?: unknown
  notes?: string | null
  recordedAt?: Date
}

/**
 * Inserts or updates manually entered metrics for one published LinkedIn post.
 * Never fabricates missing numbers (omitted/blank stay null).
 */
export async function upsertManualLinkedInMetrics(
  database: LinkedInAnalyticsDb,
  input: UpsertManualMetricsInput
): Promise<PostMetricRow> {
  const impressions = sanitizeMetricValue(input.impressions)
  const reactions = sanitizeMetricValue(input.reactions)
  const comments = sanitizeMetricValue(input.comments)
  const shares = sanitizeMetricValue(input.shares)
  const now = input.recordedAt ?? new Date()

  // Verify the publication belongs to this identity and LinkedIn.
  const [pub] = await database
    .select({ id: publicationsTable.id, draftId: publicationsTable.draftId })
    .from(publicationsTable)
    .where(
      and(
        eq(publicationsTable.id, input.publicationId),
        eq(publicationsTable.accountId, input.accountId),
        eq(publicationsTable.platform, 'linkedin')
      )
    )
    .limit(1)
  if (!pub) {
    throw new Error('Published LinkedIn post not found for this identity.')
  }
  const draftId = input.draftId ?? pub.draftId ?? null

  const [row] = await database
    .insert(postMetricsTable)
    .values({
      accountId: input.accountId,
      publicationId: pub.id,
      draftId,
      platform: 'linkedin',
      source: 'manual',
      impressions,
      reactions,
      comments,
      shares,
      notes: input.notes?.trim() || null,
      recordedAt: now,
      updatedAt: now
    })
    // One row per post and source (post_metrics_draft_source_uq): a post
    // published again keeps its row. A publication whose post was deleted
    // has no post, so its own row. The index predicate goes in targetWhere:
    // Postgres matches a partial unique index only with it.
    .onConflictDoUpdate({
      ...(draftId
        ? {
            target: [postMetricsTable.draftId, postMetricsTable.source],
            targetWhere: isNotNull(postMetricsTable.draftId)
          }
        : {
            target: [postMetricsTable.publicationId, postMetricsTable.source],
            targetWhere: isNotNull(postMetricsTable.publicationId)
          }),
      set: {
        publicationId: pub.id,
        impressions,
        reactions,
        comments,
        shares,
        notes: input.notes?.trim() || null,
        recordedAt: now,
        updatedAt: now
      }
    })
    .returning()

  return row!
}

/**
 * Loads published LinkedIn posts, drafts, edits, manual/auto metrics, samples,
 * and the cached Phase 1 research brief, then computes the analytics report.
 */
export async function loadAndAnalyzeLinkedIn(
  database: LinkedInAnalyticsDb,
  accountId: string
): Promise<LinkedInAnalyticsReport> {
  const [draftRows, pubRows, metricRows, sampleRows, insightsRow] = await Promise.all([
    database
      .select({
        id: postDraftsTable.id,
        ideaId: postDraftsTable.ideaId,
        status: postDraftsTable.status,
        hook: postDraftsTable.hook,
        body: postDraftsTable.body,
        cta: postDraftsTable.cta,
        hashtags: postDraftsTable.hashtags,
        originalHook: postDraftsTable.originalHook,
        originalBody: postDraftsTable.originalBody,
        title: ideasTable.title
      })
      .from(postDraftsTable)
      .leftJoin(ideasTable, eq(postDraftsTable.ideaId, ideasTable.id))
      .where(
        and(
          eq(postDraftsTable.accountId, accountId),
          eq(postDraftsTable.platform, 'linkedin')
        )
      )
      .orderBy(desc(postDraftsTable.updatedAt))
      .limit(200),
    database
      .select({
        id: publicationsTable.id,
        draftId: publicationsTable.draftId,
        status: publicationsTable.status,
        publishedAt: publicationsTable.publishedAt
      })
      .from(publicationsTable)
      .where(
        and(
          eq(publicationsTable.accountId, accountId),
          eq(publicationsTable.platform, 'linkedin'),
          eq(publicationsTable.status, 'published')
        )
      ),
    database
      .select()
      .from(postMetricsTable)
      .where(
        and(
          eq(postMetricsTable.accountId, accountId),
          eq(postMetricsTable.platform, 'linkedin')
        )
      ),
    database
      .select({
        content: samplePostsTable.content,
        performedWell: samplePostsTable.performedWell,
        engagementNote: samplePostsTable.engagementNote
      })
      .from(samplePostsTable)
      .where(
        and(
          eq(samplePostsTable.accountId, accountId),
          eq(samplePostsTable.isActive, true)
        )
      ),
    getLinkedInInsightsRow(database, accountId)
  ])

  const pubByDraft = new Map(
    pubRows.filter(p => p.draftId).map(p => [p.draftId!, p])
  )
  // Rows are kept per post (post_metrics_draft_source_uq) and, for a post
  // since deleted, per publication. Automatic numbers win when they hold
  // any; a row recording that Buffer refused holds none.
  const metricByPub = new Map<string, PostMetricRow>()
  const metricByDraft = new Map<string, PostMetricRow>()
  const better = (existing: PostMetricRow | undefined, m: PostMetricRow) =>
    hasAnyEngagementMetric(m) &&
    (!existing || !hasAnyEngagementMetric(existing) || (existing.source === 'manual' && m.source === 'automatic'))
  for (const m of metricRows) {
    if (m.publicationId && better(metricByPub.get(m.publicationId), m)) {
      metricByPub.set(m.publicationId, m)
    }
    if (m.draftId && better(metricByDraft.get(m.draftId), m)) {
      metricByDraft.set(m.draftId, m)
    }
  }

  const drafts: LinkedInAnalyticsDraftInput[] = draftRows.map(d => {
    const pub = pubByDraft.get(d.id)
    const metricRow = metricByDraft.get(d.id) ?? (pub ? metricByPub.get(pub.id) : undefined)
    const metrics: PostMetricEntry | null = metricRow
      ? {
          publicationId: metricRow.publicationId,
          draftId: metricRow.draftId,
          source: metricRow.source,
          impressions: metricRow.impressions,
          reactions: metricRow.reactions,
          comments: metricRow.comments,
          shares: metricRow.shares,
          recordedAt: metricRow.recordedAt.toISOString(),
          notes: metricRow.notes
        }
      : null
    const wasEdited = Boolean(
      (d.originalHook && d.originalHook !== d.hook) ||
        (d.originalBody && d.originalBody !== d.body)
    )
    return {
      id: d.id,
      status: d.status,
      hook: d.hook,
      body: d.body,
      cta: d.cta,
      hashtags: d.hashtags,
      topic: d.title,
      wasEdited,
      isPublished: Boolean(pub),
      publishedAt: pub?.publishedAt?.toISOString() ?? null,
      publicationId: pub?.id ?? null,
      metrics
    }
  })

  return analyzeLinkedInContent({
    drafts,
    samples: sampleRows,
    researchBrief: insightsRow?.brief ?? null
  })
}
