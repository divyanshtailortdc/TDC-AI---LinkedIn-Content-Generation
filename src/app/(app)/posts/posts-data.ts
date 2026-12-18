import 'server-only'

import { db } from '@/db'
import {
  accountsTable,
  postDraftsTable,
  postVariantsTable,
  postCitationsTable,
  postMediaTable,
  postSlidesTable,
  postVideosTable,
  publicationsTable,
  ideasTable,
  aiUsageTable
} from '@/db/schema'
import { olderThan } from '@/lib/db-pagination'
import { inKnownFormat } from '@/lib/known-formats'
import { isPublishingConfigured, publishDeps } from '@/lib/publishing/config'
import {
  currentPublications,
  type PublicationSummary
} from '@/lib/publishing/engine'
import { isImageStyleChoice } from '@/lib/brand/theme'
import { FAILED_MEDIA_STATUS } from '@/lib/media/plan-record'
import { LOAD_BATCH_SIZE, pageOf } from '@/lib/pagination'
import { summarizePostUsage } from '@/lib/post-usage'
import { latestVersionsOf } from '@/lib/post-revisions'
import type { PlatformId } from '@/lib/platforms'
import { cleanSkillUses, ideaGoalIds } from '@/lib/skill-library'
import { and, count, desc, eq, inArray, isNotNull, isNull, max, ne, sql, sum, type SQL } from 'drizzle-orm'
import type { PostDetail } from './posts-client'

/** A run makes a handful of posts; this only bounds a pathological one. */
const RUN_POSTS_LIMIT = 500

/**
 * One page of an account's posts, newest first, with the variants, citation
 * counts and media each one shows in the queue. With `runId`, that run's posts
 * are included as well, wherever they fall.
 */
export async function loadPostsPage(
  accountId: string,
  options: {
    cursorId?: string | null
    runId?: string | null
    /** Exactly these posts (this account's), e.g. one just written. */
    ids?: string[]
  } = {}
): Promise<{ posts: PostDetail[]; nextCursor: string | null }> {
  const columns = {
    id: postDraftsTable.id,
    accountId: postDraftsTable.accountId,
    platform: postDraftsTable.platform,
    hook: postDraftsTable.hook,
    originalHook: postDraftsTable.originalHook,
    body: postDraftsTable.body,
    cta: postDraftsTable.cta,
    firstComment: postDraftsTable.firstComment,
    hashtags: postDraftsTable.hashtags,
    charCount: postDraftsTable.charCount,
    status: postDraftsTable.status,
    postedAt: postDraftsTable.postedAt,
    hiddenAt: postDraftsTable.hiddenAt,
    lintFindings: postDraftsTable.lintFindings,
    createdAt: postDraftsTable.createdAt,
    formatId: postDraftsTable.formatId,
    payload: postDraftsTable.payload,
    mediaFormat: postDraftsTable.mediaFormat,
    skillsUsed: postDraftsTable.skillsUsed,
    versionNumber: postDraftsTable.versionNumber,
    ideaId: postDraftsTable.ideaId,
    ideaGoalId: ideasTable.goalId,
    ideaGoalIds: ideasTable.goalIds,
    accountName: accountsTable.name,
    accountHeadline: accountsTable.headline,
    runId: ideasTable.runId
  }
  const select = (where: SQL | undefined, limit: number) =>
    db
      .select(columns)
      .from(postDraftsTable)
      .leftJoin(accountsTable, eq(postDraftsTable.accountId, accountsTable.id))
      .leftJoin(ideasTable, eq(postDraftsTable.ideaId, ideasTable.id))
      .where(and(eq(postDraftsTable.accountId, accountId), inKnownFormat(), where))
      .orderBy(desc(postDraftsTable.createdAt), desc(postDraftsTable.id))
      .limit(limit)

  const [pageRows, runRows] = await Promise.all([
    options.ids
      ? select(inArray(postDraftsTable.id, options.ids), options.ids.length)
      : select(
      options.cursorId
        ? olderThan(
            postDraftsTable,
            postDraftsTable.createdAt,
            postDraftsTable.id,
            options.cursorId
          )
        : undefined,
      LOAD_BATCH_SIZE + 1
      ),
    // A run's posts are always included, however far back they are, so a run
    // opens complete. The newest page is loaded too, so leaving the run's view
    // (Clear filters) shows every post, not just that run's.
    options.runId && !options.cursorId
      ? select(eq(ideasTable.runId, options.runId), RUN_POSTS_LIMIT)
      : Promise.resolve([])
  ])

  const { items: page, nextCursor } = options.ids
    ? { items: pageRows, nextCursor: null }
    : pageOf(pageRows)
  const onPage = new Set(page.map(row => row.id))
  const draftsRaw = [...page, ...runRows.filter(row => !onPage.has(row.id))].sort(
    (a, b) =>
      b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1)
  )
  const draftIds = draftsRaw.map((d) => d.id)
  const deps = publishDeps()

  const ideaIds = Array.from(
    new Set(draftsRaw.map(d => d.ideaId).filter((id): id is string => Boolean(id)))
  )
  const [
    allVariants,
    allCitationCounts,
    allMedia,
    failedMedia,
    publications,
    ideaFormatRows,
    latestVersions,
    slideCounts,
    deletions,
    usageRows,
    readyVideos
  ] = await Promise.all([
    draftIds.length > 0
      ? db
          .select()
          .from(postVariantsTable)
          .where(inArray(postVariantsTable.draftId, draftIds))
      : Promise.resolve([]),
    // Only the queue's source-count badge reads citations, so only the count
    // is loaded; the rows themselves are not shown anywhere on this page.
    draftIds.length > 0
      ? db
          .select({ draftId: postCitationsTable.draftId, count: count() })
          .from(postCitationsTable)
          .where(inArray(postCitationsTable.draftId, draftIds))
          .groupBy(postCitationsTable.draftId)
      : Promise.resolve([]),
    // `image_url` can hold a base64 data URL of roughly half a megabyte per
    // image (when STORAGE_BUCKET is unset, and for rows not yet moved to it).
    // Selecting it for every draft pushed ~12 MB into this page's payload even
    // though only the selected post ever renders one, so it is fetched on demand.
    draftIds.length > 0
      ? db
          .select({
            id: postMediaTable.id,
            draftId: postMediaTable.draftId,
            version: postMediaTable.version,
            status: postMediaTable.status,
            mode: postMediaTable.mode,
            altText: postMediaTable.altText,
            promptOrQuery: postMediaTable.promptOrQuery,
            metadata: postMediaTable.metadata,
            regenerationAttempt: postMediaTable.regenerationAttempt,
            createdAt: postMediaTable.createdAt
          })
          .from(postMediaTable)
          .where(
            and(
              inArray(postMediaTable.draftId, draftIds),
              eq(postMediaTable.status, 'active')
            )
          )
          .orderBy(desc(postMediaTable.version), desc(postMediaTable.createdAt))
      : Promise.resolve([]),
    // An image drafting tried and failed to make: the review says why.
    draftIds.length > 0
      ? db
          .select({
            draftId: postMediaTable.draftId,
            metadata: postMediaTable.metadata
          })
          .from(postMediaTable)
          .where(
            and(
              inArray(postMediaTable.draftId, draftIds),
              eq(postMediaTable.status, FAILED_MEDIA_STATUS)
            )
          )
          .orderBy(desc(postMediaTable.createdAt))
      : Promise.resolve([]),
    // These posts are already the identity's; their publications.
    // Skipped when publishing is not set up, so Posts does not depend on its tables.
    deps
      ? currentPublications(deps, draftIds)
      : Promise.resolve(new Map<string, PublicationSummary>()),
    // Which formats each idea already has, so the review screen offers only
    // the missing ones under "Add a version".
    ideaIds.length > 0
      ? db
          .select({ ideaId: postDraftsTable.ideaId, formatId: postDraftsTable.formatId })
          .from(postDraftsTable)
          .where(and(inArray(postDraftsTable.ideaId, ideaIds), inKnownFormat()))
      : Promise.resolve([]),
    // Each post's newest version, for its version switcher.
    draftIds.length > 0 ? latestVersionsOf(db, draftIds) : Promise.resolve([]),
    // How many carousel slides each post has; the slides load when it opens.
    draftIds.length > 0
      ? db
          .select({ draftId: postSlidesTable.draftId, count: count() })
          .from(postSlidesTable)
          .where(inArray(postSlidesTable.draftId, draftIds))
          .groupBy(postSlidesTable.draftId)
      : Promise.resolve([]),
    // When each post was last deleted from its platform through the app, for
    // its "Deleted from X" tag: kept once a newer publication exists too.
    isPublishingConfigured() && draftIds.length > 0
      ? db
          .select({
            draftId: publicationsTable.draftId,
            deletedAt: max(publicationsTable.deletedAt)
          })
          .from(publicationsTable)
          .where(
            and(
              inArray(publicationsTable.draftId, draftIds),
              isNotNull(publicationsTable.deletedAt)
            )
          )
          .groupBy(publicationsTable.draftId)
      : Promise.resolve([]),
    // What each post cost in AI, by kind of work (src/lib/post-usage.ts).
    // Only this identity's calls: a post's id says nothing about its owner.
    draftIds.length > 0
      ? db
          .select({
            draftId: aiUsageTable.draftId,
            stage: aiUsageTable.stage,
            calls: sum(aiUsageTable.calls).mapWith(Number),
            inputTokens: sum(aiUsageTable.inputTokens).mapWith(Number),
            outputTokens: sum(aiUsageTable.outputTokens).mapWith(Number),
            totalTokens: sum(aiUsageTable.totalTokens).mapWith(Number),
            costUsd: sum(aiUsageTable.costUsd).mapWith(Number),
            estimated: sql<boolean>`bool_or(${aiUsageTable.costEstimated})`
          })
          .from(aiUsageTable)
          .where(
            and(
              inArray(aiUsageTable.draftId, draftIds),
              eq(aiUsageTable.accountId, accountId)
            )
          )
          .groupBy(aiUsageTable.draftId, aiUsageTable.stage)
      : Promise.resolve([]),
    // Each post's ready videos (uploaded, edited or recorded), so its card
    // can say it has one and how long it is. No link: the card fetches one
    // as it scrolls into view (/api/posts/[id]/video-preview).
    draftIds.length > 0
      ? db
          .select({
            draftId: postVideosTable.draftId,
            durationSeconds: postVideosTable.durationSeconds,
            width: postVideosTable.width,
            height: postVideosTable.height
          })
          .from(postVideosTable)
          .where(
            and(
              inArray(postVideosTable.draftId, draftIds),
              eq(postVideosTable.status, 'ready'),
              isNotNull(postVideosTable.videoUrl)
            )
          )
          .orderBy(desc(postVideosTable.version))
      : Promise.resolve([])
  ])
  const usageByDraft = summarizePostUsage(
    usageRows.flatMap(row => (row.draftId ? [{ ...row, draftId: row.draftId }] : []))
  )
  const deletedByDraft = new Map(
    deletions.flatMap(r =>
      r.draftId && r.deletedAt ? [[r.draftId, new Date(r.deletedAt).toISOString()] as const] : []
    )
  )
  const slidesByDraft = new Map(slideCounts.map(r => [r.draftId, r.count]))
  const latestByDraft = new Map(latestVersions.map(r => [r.draftId, r.latest ?? 0]))
  const formatsByIdea = new Map<string, string[]>()
  for (const row of ideaFormatRows) {
    if (!row.ideaId) continue
    formatsByIdea.set(row.ideaId, [...(formatsByIdea.get(row.ideaId) ?? []), row.formatId])
  }

  // Grouped once, so each post looks its own up instead of scanning every row.
  const variantsByDraft = new Map<string, typeof allVariants>()
  for (const v of allVariants) {
    variantsByDraft.set(v.draftId, [...(variantsByDraft.get(v.draftId) ?? []), v])
  }
  const citationCountByDraft = new Map(allCitationCounts.map((c) => [c.draftId, c.count]))
  // Newest version first, so the first row seen for a draft is the one to show.
  const mediaByDraft = new Map<string, (typeof allMedia)[number]>()
  for (const m of allMedia) if (!mediaByDraft.has(m.draftId)) mediaByDraft.set(m.draftId, m)
  // Newest version first, as with media: the first row seen is the one shown.
  const videoByDraft = new Map<string, (typeof readyVideos)[number]>()
  for (const v of readyVideos) if (!videoByDraft.has(v.draftId)) videoByDraft.set(v.draftId, v)
  const mediaFailureByDraft = new Map<string, string>()
  for (const f of failedMedia) {
    const error = (f.metadata as { error?: unknown } | null)?.error
    if (typeof error === 'string' && !mediaFailureByDraft.has(f.draftId)) {
      mediaFailureByDraft.set(f.draftId, error)
    }
  }

  const fullPosts: PostDetail[] = draftsRaw.map((draft) => {
    const variants = (variantsByDraft.get(draft.id) ?? []).map((v) => ({
      id: v.id,
      variantType: v.variantType,
      content: v.content
    }))

    const media = mediaByDraft.get(draft.id) || null
    const video = videoByDraft.get(draft.id) ?? null

    return {
      id: draft.id,
      accountId: draft.accountId,
      accountName: draft.accountName || 'Unknown Identity',
      accountHeadline: draft.accountHeadline,
      platform: draft.platform,
      hook: draft.hook,
      originalHook: draft.originalHook,
      body: draft.body,
      cta: draft.cta,
      firstComment: draft.firstComment,
      hashtags: (draft.hashtags as string[]) || [],
      charCount: draft.charCount,
      status: draft.status,
      createdAt: draft.createdAt,
      runId: draft.runId,
      formatId: draft.formatId,
      payload: (draft.payload as Record<string, unknown> | null) ?? null,
      mediaFormat: draft.mediaFormat ?? null,
      skillsUsed: cleanSkillUses(draft.skillsUsed),
      skillGoalIds: skillGoalIdsOf(draft),
      slideCount: slidesByDraft.get(draft.id) ?? 0,
      ideaId: draft.ideaId,
      ideaFormats: draft.ideaId ? (formatsByIdea.get(draft.ideaId) ?? []) : [],
      versionNumber: draft.versionNumber,
      // The one in use is the newest until it is first saved as a version.
      latestVersion: Math.max(latestByDraft.get(draft.id) ?? 0, draft.versionNumber),
      variants,
      citationCount: citationCountByDraft.get(draft.id) ?? 0,
      media: media
        ? {
            id: media.id,
            version: media.version || 1,
            status: media.status || 'active',
            mode: media.mode,
            // Populated client-side when this post is opened.
            imageUrl: undefined,
            altText: media.altText,
            promptOrQuery: media.promptOrQuery,
            source: (media.metadata as any)?.source,
            workflow: (media.metadata as any)?.workflow,
            width: (media.metadata as any)?.width,
            height: (media.metadata as any)?.height,
            fallbackApplied: Boolean((media.metadata as any)?.fallbackApplied),
            visualType: (media.metadata as any)?.visualType,
            relevanceScore: (media.metadata as any)?.relevanceScore,
            relevanceExplanation: (media.metadata as any)?.relevanceExplanation,
            issues: (media.metadata as any)?.issues,
            mediaBrief: (media.metadata as any)?.mediaBrief,
            providerRequestId: (media.metadata as any)?.providerRequestId,
            seed: (media.metadata as any)?.seed,
            regenerationAttempt: media.regenerationAttempt || 0,
            hasLogo: Boolean((media.metadata as any)?.logo),
            reviewChecked: Boolean((media.metadata as any)?.review?.checked),
            usedReference: Boolean((media.metadata as any)?.usedReference),
            fromProduct: Boolean((media.metadata as any)?.product),
            imageStyle: isImageStyleChoice((media.metadata as any)?.imageStyle)
              ? (media.metadata as any).imageStyle
              : undefined
          }
        : null,
      mediaFailure: media ? null : (mediaFailureByDraft.get(draft.id) ?? null),
      video: video
        ? {
            durationSeconds: video.durationSeconds,
            width: video.width,
            height: video.height
          }
        : null,
      lintFindings: (draft.lintFindings as any[]) || [],
      postedAt: draft.postedAt?.toISOString() ?? null,
      hiddenAt: draft.hiddenAt?.toISOString() ?? null,
      publication: publications.get(draft.id) ?? null,
      deletedFromPlatformAt: deletedByDraft.get(draft.id) ?? null,
      usage: usageByDraft.get(draft.id) ?? null
    }
  })

  return { posts: fullPosts, nextCursor }
}

/**
 * One of the account's posts, for its own page, with every version of its
 * idea (itself included) for the Versions bar. Null when the account has no
 * such post.
 */
export async function loadPostWithVersions(
  accountId: string,
  postId: string
): Promise<{ post: PostDetail; versions: PostDetail[] } | null> {
  const [row] = await db
    .select({ id: postDraftsTable.id, ideaId: postDraftsTable.ideaId })
    .from(postDraftsTable)
    .where(
      and(eq(postDraftsTable.id, postId), eq(postDraftsTable.accountId, accountId))
    )
    .limit(1)
  if (!row) return null

  const ids = row.ideaId
    ? (
        await db
          .select({ id: postDraftsTable.id })
          .from(postDraftsTable)
          .where(
            and(
              eq(postDraftsTable.ideaId, row.ideaId),
              eq(postDraftsTable.accountId, accountId)
            )
          )
      ).map(r => r.id)
    : [row.id]
  const { posts } = await loadPostsPage(accountId, { ids })
  const post = posts.find(p => p.id === postId)
  return post ? { post, versions: posts } : null
}

/**
 * The post to review after this one: the account's newest other post awaiting
 * review that is not hidden or already posted, as the list shows it first.
 * Kept to the list's platform and run when it was narrowed to one, so the
 * reviewer stays in the queue they were working through. Null when there is
 * none.
 */
export async function loadNextToReview(
  accountId: string,
  exceptId: string,
  scope: { platform?: PlatformId | null; runId?: string | null } = {}
): Promise<string | null> {
  const [row] = await db
    .select({ id: postDraftsTable.id })
    .from(postDraftsTable)
    .where(
      and(
        eq(postDraftsTable.accountId, accountId),
        eq(postDraftsTable.status, 'awaiting_review'),
        isNull(postDraftsTable.hiddenAt),
        isNull(postDraftsTable.postedAt),
        ne(postDraftsTable.id, exceptId),
        inKnownFormat(),
        scope.platform ? eq(postDraftsTable.platform, scope.platform) : undefined,
        scope.runId
          ? inArray(
              postDraftsTable.ideaId,
              db
                .select({ id: ideasTable.id })
                .from(ideasTable)
                .where(eq(ideasTable.runId, scope.runId))
            )
          : undefined
      )
    )
    .orderBy(desc(postDraftsTable.createdAt), desc(postDraftsTable.id))
    .limit(1)
  return row?.id ?? null
}

export async function countPosts(accountId: string) {
  const [row] = await db
    .select({ total: count() })
    .from(postDraftsTable)
    .where(and(eq(postDraftsTable.accountId, accountId), inKnownFormat()))
  return row?.total ?? 0
}

/**
 * The goals whose skills Regenerate adds to a post, as it writes it: its
 * idea's goals, or the goal picked for a post made from uploaded media.
 */
function skillGoalIdsOf(draft: {
  ideaId: string | null
  ideaGoalId: string | null
  ideaGoalIds: unknown
  payload: unknown
}): string[] {
  if (draft.ideaId) return ideaGoalIds({ goalId: draft.ideaGoalId, goalIds: draft.ideaGoalIds })
  const upload = (draft.payload as { upload?: { goalId?: unknown } } | null)?.upload
  return typeof upload?.goalId === 'string' && upload.goalId ? [upload.goalId] : []
}
