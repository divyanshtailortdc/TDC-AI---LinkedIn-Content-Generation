import 'server-only'

import { db } from '@/db'
import {
  blogsTable,
  ideasTable,
  postDraftsTable,
  publicationsTable,
  runsTable
} from '@/db/schema'
import { inKnownFormat } from '@/lib/known-formats'
import type { PlatformId } from '@/lib/platforms'
import { isPublishingConfigured, publishDeps } from '@/lib/publishing/config'
import {
  currentPublications,
  type PublicationSummary
} from '@/lib/publishing/engine'
import {
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  gte,
  inArray,
  isNotNull,
  isNull,
  sql
} from 'drizzle-orm'
import { stageOf, type Stage } from './schedule/post-stage'

/** A post planned for a day, as Up next lists it. */
export type UpNextPost = {
  id: string
  platform: PlatformId
  hook: string
  /** YYYY-MM-DD. */
  plannedFor: string
  stage: Stage
  /** When its queued publication goes out (ISO), if it is queued. */
  queuedAt: string | null
}

/** A recent run, as the Dashboard lists it. */
export type RecentRun = {
  id: string
  status: string
  trigger: string
  createdAt: Date
  ideas: number
}

/** What the Dashboard shows of the active identity's work. */
export type DashboardData = {
  ideasToReview: number
  postsToReview: number
  /** Approved, not out, and not given a day or a publishing time yet. */
  readyToSchedule: number
  /** Approved posts whose newest attempt to publish failed. */
  publishFailures: number
  blogDrafts: number
  blogsWriting: number
  upNext: UpNextPost[]
  recentRuns: RecentRun[]
}

/** How many posts Up next shows. */
const UP_NEXT_LIMIT = 6
/**
 * Up next reaches back this many days, so a post that missed its day (not
 * published, not marked posted) still shows, flagged, instead of vanishing.
 */
const MISSED_DAYS = 7
const RECENT_RUNS = 4

/** YYYY-MM-DD, `days` before today in UTC: a bound wide enough for any zone. */
function utcDayBefore(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10)
}

/**
 * Whether the post has a publication queued, going out or out (not deleted
 * from its platform): it needs no day or time from the user.
 */
function hasLivePublication() {
  return exists(
    db
      .select({ id: publicationsTable.id })
      .from(publicationsTable)
      .where(
        and(
          eq(publicationsTable.draftId, postDraftsTable.id),
          inArray(publicationsTable.status, ['scheduled', 'publishing', 'published']),
          isNull(publicationsTable.deletedAt)
        )
      )
  )
}

/** Approved, not out, whose newest publication failed. */
async function countPublishFailures(accountId: string): Promise<number> {
  const rows = await db.execute<{ n: number }>(sql`
    select count(*)::int as n from (
      select distinct on (p.draft_id) p.status
      from ${publicationsTable} p
      join ${postDraftsTable} d on d.id = p.draft_id
      where d.account_id = ${accountId}
        and d.status = 'approved'
        and d.posted_at is null
      order by p.draft_id, p.created_at desc
    ) latest
    where latest.status = 'failed'`)
  return Number(rows[0]?.n ?? 0)
}

/**
 * Everything the Dashboard shows for one identity, in one round of queries:
 * what waits on the user, what goes out next, and the latest runs.
 */
export async function loadDashboard(accountId: string): Promise<DashboardData> {
  const publishingOn = isPublishingConfigured()
  const ofAccount = and(eq(postDraftsTable.accountId, accountId), inKnownFormat())

  const [[ideas], [posts], [blogs], planned, recentRuns, publishFailures] =
    await Promise.all([
      db
        .select({ n: count() })
        .from(ideasTable)
        .where(
          and(eq(ideasTable.accountId, accountId), eq(ideasTable.status, 'proposed'))
        ),
      db
        .select({
          toReview: sql<number>`count(*) filter (where ${postDraftsTable.status} = 'awaiting_review' and ${postDraftsTable.hiddenAt} is null)`.mapWith(
            Number
          ),
          // As the Schedule's "Not planned yet", approved ones only; without
          // publishing set up there are no publications to look at.
          readyToSchedule: (publishingOn
            ? sql<number>`count(*) filter (where ${postDraftsTable.status} = 'approved' and ${postDraftsTable.plannedFor} is null and ${postDraftsTable.postedAt} is null and not ${hasLivePublication()})`
            : sql<number>`count(*) filter (where ${postDraftsTable.status} = 'approved' and ${postDraftsTable.plannedFor} is null and ${postDraftsTable.postedAt} is null)`
          ).mapWith(Number)
        })
        .from(postDraftsTable)
        .where(ofAccount),
      db
        .select({
          drafts: sql<number>`count(*) filter (where ${blogsTable.status} = 'draft' and ${blogsTable.generationStatus} = 'ready')`.mapWith(
            Number
          ),
          writing: sql<number>`count(*) filter (where ${blogsTable.generationStatus} = 'generating')`.mapWith(
            Number
          )
        })
        .from(blogsTable)
        .where(eq(blogsTable.accountId, accountId)),
      // Planned for a day from a week ago on, not marked posted. Twice the
      // list's length: posts already out through the app drop out below.
      db
        .select({
          id: postDraftsTable.id,
          platform: postDraftsTable.platform,
          hook: postDraftsTable.hook,
          status: postDraftsTable.status,
          plannedFor: postDraftsTable.plannedFor,
          postedAt: postDraftsTable.postedAt
        })
        .from(postDraftsTable)
        .where(
          and(
            ofAccount,
            inArray(postDraftsTable.status, ['awaiting_review', 'approved']),
            isNotNull(postDraftsTable.plannedFor),
            gte(postDraftsTable.plannedFor, utcDayBefore(MISSED_DAYS)),
            isNull(postDraftsTable.postedAt)
          )
        )
        .orderBy(asc(postDraftsTable.plannedFor), asc(postDraftsTable.createdAt))
        .limit(UP_NEXT_LIMIT * 2),
      db
        .select({
          id: runsTable.id,
          status: runsTable.status,
          trigger: runsTable.trigger,
          createdAt: runsTable.createdAt,
          // Both sides named in full: in a one-table select drizzle writes
          // columns bare, and a bare "id" here would be the idea's own.
          ideas: sql<number>`(select count(*) from ${ideasTable} where ${ideasTable}.run_id = ${runsTable}.id)`.mapWith(
            Number
          )
        })
        .from(runsTable)
        .where(eq(runsTable.accountId, accountId))
        .orderBy(desc(runsTable.createdAt))
        .limit(RECENT_RUNS),
      publishingOn ? countPublishFailures(accountId) : 0
    ])

  // Each planned post's newest publication, as the Schedule reads them.
  const deps = publishingOn ? publishDeps() : null
  const publications = deps
    ? await currentPublications(
        deps,
        planned.map(post => post.id)
      )
    : new Map<string, PublicationSummary>()

  const upNext: UpNextPost[] = []
  for (const post of planned) {
    const publication = publications.get(post.id) ?? null
    const stage = stageOf({ ...post, publication })
    if (stage === 'posted' || !post.plannedFor) continue
    upNext.push({
      id: post.id,
      platform: post.platform as PlatformId,
      hook: post.hook,
      plannedFor: post.plannedFor,
      stage,
      queuedAt:
        publication?.status === 'scheduled'
          ? publication.attempts > 0
            ? publication.nextAttemptAt
            : publication.scheduledAt
          : null
    })
    if (upNext.length === UP_NEXT_LIMIT) break
  }

  return {
    ideasToReview: ideas?.n ?? 0,
    postsToReview: posts?.toReview ?? 0,
    readyToSchedule: posts?.readyToSchedule ?? 0,
    publishFailures,
    blogDrafts: blogs?.drafts ?? 0,
    blogsWriting: blogs?.writing ?? 0,
    upNext,
    recentRuns
  }
}
