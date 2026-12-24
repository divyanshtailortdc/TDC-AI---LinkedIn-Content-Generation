import 'server-only'

import { cleanSkillChoice } from '@/lib/skill-library'
import { withOwnSkills } from '@/lib/skill-library/server'
import { db } from '@/db'
import {
  feedbackTable,
  goalsTable,
  ideasTable,
  postDraftsTable,
  runsTable
} from '@/db/schema'
import { requireOwnedIdea, requireOwnedRun } from '@/lib/account-guard'
import { ideaGoalTitles } from '@/lib/ai/context-blocks'
import {
  settleRunAfterDrafting,
  settleRunAfterIdeaDecision
} from '@/lib/ai/pipeline/drafting-run'
import {
  claimDraftSelection,
  describeDraftSelection
} from '@/lib/ai/pipeline/draft-selection'
import { stopDrafting } from '@/lib/ai/pipeline/drafting-claim'
import { existingPostFormats } from '@/lib/ai/pipeline/idea-posts'
import { loadChannels } from '@/lib/channels'
import {
  canHaveImage,
  cleanFormats,
  FORMATS,
  formatsForIdeaPosts,
  isCreatableFormat,
  supportsMediaFormat,
  type FormatId
} from '@/lib/formats'
import { formatsStillToDraft } from '@/lib/formats/drafted'
import { isUuid } from '@/lib/ids'
import { isVideoFormat, VIDEO_GENERATION_ENABLED } from '@/lib/video/formats'
import { and, desc, eq, inArray, notInArray, sql } from 'drizzle-orm'
import {
  draftingErrorOf,
  dropFromDraftingQueue,
  wasDraftingStopped,
  enqueueDrafting,
  resumeAbandonedDrafting
} from '~/jobs/drafting-queue'
import type { ActorContext, BackgroundScheduler } from './context'

const NOT_YET_DRAFTED = notInArray(ideasTable.status, ['drafting', 'drafted'])

export function chosenDraftFormats(
  raw: unknown,
  enabled: readonly FormatId[]
): FormatId[] {
  const formats = cleanFormats(raw).filter(
    f => isCreatableFormat(f) || (VIDEO_GENERATION_ENABLED && isVideoFormat(f))
  )
  if (formats.length === 0) {
    throw new Error('Choose at least one platform to write these posts for.')
  }
  const off = formats.find(f => !isVideoFormat(f) && !enabled.includes(f))
  if (off) {
    throw new Error(
      `Turn on ${FORMATS[off].label}s under Identity → Preferences first.`
    )
  }
  return formats
}

/**
 * The formats these ideas' posts can be written in: those turned on, and
 * those of the platforms the ideas were made for (formatsForIdeaPosts).
 */
export async function draftableFormats(
  accountId: string,
  ideaIds: string[]
): Promise<FormatId[]> {
  const [{ enabledFormats }, ideas] = await Promise.all([
    loadChannels(accountId),
    db
      .select({
        runId: ideasTable.runId,
        formatFit: ideasTable.formatFit,
        runChannels: runsTable.channels
      })
      .from(ideasTable)
      .leftJoin(runsTable, eq(runsTable.id, ideasTable.runId))
      .where(
        and(eq(ideasTable.accountId, accountId), inArray(ideasTable.id, ideaIds))
      )
  ])
  return cleanFormats([
    ...enabledFormats,
    ...ideas.flatMap(idea => formatsForIdeaPosts(enabledFormats, idea))
  ])
}

/**
 * Adds skills to the ones each idea already has: its run's, or the "always
 * on" ones when none were picked for it. A skill left out of its run stays
 * out.
 */
async function addSkillsToIdeas(
  accountId: string,
  ideaIds: string[],
  skillIds: string[]
) {
  const rows = await db
    .select({ id: ideasTable.id, skillIds: ideasTable.skillIds })
    .from(ideasTable)
    .where(
      and(
        inArray(ideasTable.id, ideaIds),
        eq(ideasTable.accountId, accountId),
        inArray(ideasTable.status, ['approved', 'drafted'])
      )
    )
  for (const row of rows) {
    await db
      .update(ideasTable)
      .set({
        skillIds: await withOwnSkills(accountId, skillIds, row.skillIds),
        updatedAt: new Date()
      })
      .where(eq(ideasTable.id, row.id))
  }
}

export async function listIdeasForIdentity(
  accountId: string,
  filters?: {
    status?: string
    runId?: string
    goalId?: string
    limit?: number
  }
) {
  const limit = Math.min(Math.max(filters?.limit ?? 15, 1), 30)
  const conditions = [eq(ideasTable.accountId, accountId)]
  if (filters?.status && filters.status !== 'all') {
    conditions.push(eq(ideasTable.status, filters.status))
  }
  if (filters?.runId && isUuid(filters.runId)) {
    conditions.push(eq(ideasTable.runId, filters.runId))
  }
  if (filters?.goalId && isUuid(filters.goalId)) {
    conditions.push(eq(ideasTable.goalId, filters.goalId))
  }

  const [rows, goals] = await Promise.all([
    db
      .select({
        id: ideasTable.id,
        runId: ideasTable.runId,
        goalId: ideasTable.goalId,
        goalIds: ideasTable.goalIds,
        goalSnapshot: ideasTable.goalSnapshot,
        title: ideasTable.title,
        hook: ideasTable.hook,
        angle: ideasTable.angle,
        thesis: ideasTable.thesis,
        coreArgument: ideasTable.coreArgument,
        audienceTakeaway: ideasTable.audienceTakeaway,
        status: ideasTable.status,
        score: ideasTable.score,
        groundingScore: ideasTable.groundingScore,
        originalityScore: ideasTable.originalityScore,
        goalFitScore: ideasTable.goalFitScore,
        goalFitNote: ideasTable.goalFitNote,
        formatFit: ideasTable.formatFit,
        targetFormats: ideasTable.targetFormats,
        createdAt: ideasTable.createdAt
      })
      .from(ideasTable)
      .where(and(...conditions))
      .orderBy(desc(ideasTable.createdAt), desc(ideasTable.id))
      .limit(limit),
    db
      .select({ id: goalsTable.id, title: goalsTable.title })
      .from(goalsTable)
      .where(eq(goalsTable.accountId, accountId))
  ])

  const counts = await db
    .select({
      status: ideasTable.status,
      n: sql<number>`count(*)::int`
    })
    .from(ideasTable)
    .where(eq(ideasTable.accountId, accountId))
    .groupBy(ideasTable.status)

  return {
    ideas: rows.map(r => ({
      id: r.id,
      runId: r.runId,
      title: r.title,
      hook: r.hook,
      angle: r.angle,
      thesis: r.thesis,
      audienceTakeaway: r.audienceTakeaway,
      status: r.status,
      score: r.score,
      goalFitScore: r.goalFitScore,
      goalFitNote: r.goalFitNote,
      goalTitles: ideaGoalTitles(r, goals),
      formatFit: r.formatFit,
      targetFormats: r.targetFormats,
      createdAt: r.createdAt.toISOString()
    })),
    statusCounts: Object.fromEntries(counts.map(c => [c.status, c.n]))
  }
}

async function resolveOwnedIdeaScoped(
  userId: string,
  ideaId: string,
  accountId?: string
) {
  const idea = await requireOwnedIdea(userId, ideaId)
  if (accountId && idea.accountId !== accountId) {
    throw new Error('Idea not found')
  }
  return idea
}

export async function approveIdeaForUser(
  userId: string,
  ideaId: string,
  options?: { accountId?: string }
) {
  const idea = await resolveOwnedIdeaScoped(userId, ideaId, options?.accountId)
  const approved = await db
    .update(ideasTable)
    .set({ status: 'approved', updatedAt: new Date() })
    .where(and(eq(ideasTable.id, idea.id), NOT_YET_DRAFTED))
    .returning({ id: ideasTable.id })
  if (approved.length === 0) {
    throw new Error('This idea is already drafted or being drafted')
  }
  if (idea.runId) {
    await settleRunAfterIdeaDecision(idea.runId).catch(err =>
      console.error(`Could not settle run ${idea.runId}:`, err)
    )
  }
  return { id: idea.id }
}

export async function rejectIdeaForUser(
  userId: string,
  ideaId: string,
  reason?: string,
  options?: { accountId?: string }
) {
  const idea = await resolveOwnedIdeaScoped(userId, ideaId, options?.accountId)
  const rejected = await db
    .update(ideasTable)
    .set({ status: 'rejected', updatedAt: new Date() })
    .where(and(eq(ideasTable.id, idea.id), NOT_YET_DRAFTED))
    .returning({ id: ideasTable.id })
  if (rejected.length === 0) {
    throw new Error('This idea is already drafted or being drafted')
  }
  if (idea.runId) {
    await settleRunAfterIdeaDecision(idea.runId).catch(err =>
      console.error(`Could not settle run ${idea.runId}:`, err)
    )
  }
  if (reason?.trim()) {
    await db.insert(feedbackTable).values({
      accountId: idea.accountId,
      verdict: 'rejected',
      reasonText: reason.trim(),
      // The idea it is about, so learning reads the reason with the idea
      // (src/lib/learning/harvest.ts).
      reasonTags: ['idea_rejected', `idea:${idea.id}`]
    })
  }
  return { id: idea.id }
}

export async function editIdeaForUser(
  userId: string,
  ideaId: string,
  payload: {
    angle?: string
    hookConcept?: string
    mediaMode?: 'ai_generated' | 'stock' | 'none'
  },
  options?: { accountId?: string }
) {
  const idea = await resolveOwnedIdeaScoped(userId, ideaId, options?.accountId)
  const currentMedia = (idea.suggestedMedia as Record<string, unknown>) || {
    mode: 'none'
  }
  const edited = await db
    .update(ideasTable)
    .set({
      angle: payload.angle ?? idea.angle,
      hookConcept: payload.hookConcept ?? idea.hookConcept,
      hook: payload.hookConcept ?? idea.hook,
      suggestedMedia: {
        ...currentMedia,
        mode: (payload.mediaMode ??
          (currentMedia.mode as 'ai_generated' | 'stock' | 'none' | undefined) ??
          'none') as 'ai_generated' | 'stock' | 'none'
      },
      updatedAt: new Date()
    })
    .where(and(eq(ideasTable.id, idea.id), NOT_YET_DRAFTED))
    .returning({ id: ideasTable.id })
  if (edited.length === 0) {
    throw new Error('This idea is already drafted or being drafted')
  }
  return { id: idea.id }
}

export async function approveManyIdeasForIdentity(
  accountId: string,
  ideaIds: string[]
) {
  const ids = Array.isArray(ideaIds) ? ideaIds.filter(isUuid) : []
  if (ids.length === 0) {
    return { success: false as const, error: 'No ideas to approve' }
  }
  const approved = await db
    .update(ideasTable)
    .set({ status: 'approved', updatedAt: new Date() })
    .where(
      and(
        inArray(ideasTable.id, ids),
        eq(ideasTable.accountId, accountId),
        NOT_YET_DRAFTED
      )
    )
    .returning({ id: ideasTable.id, runId: ideasTable.runId })

  if (approved.length === 0) {
    return {
      success: false as const,
      error:
        'None of these ideas could be approved. They may already be drafted. Refresh the page to see their current status.'
    }
  }

  const runIds = new Set(
    approved.map(i => i.runId).filter((id): id is string => Boolean(id))
  )
  await Promise.all(
    [...runIds].map(runId =>
      settleRunAfterIdeaDecision(runId).catch(err =>
        console.error(`Could not settle run ${runId}:`, err)
      )
    )
  )
  return { success: true as const, approvedIds: approved.map(i => i.id) }
}

export async function approveRunIdeasForUser(
  userId: string,
  runId: string,
  ideaIds: string[],
  options?: { accountId?: string }
) {
  if (ideaIds.length === 0) {
    return { success: false as const, error: 'No ideas to approve' }
  }
  const run = await requireOwnedRun(userId, runId)
  if (options?.accountId && run.accountId !== options.accountId) {
    return { success: false as const, error: 'Run not found' }
  }
  const approved = await db
    .update(ideasTable)
    .set({ status: 'approved', updatedAt: new Date() })
    .where(
      and(
        eq(ideasTable.runId, run.id),
        inArray(ideasTable.id, ideaIds),
        NOT_YET_DRAFTED
      )
    )
    .returning({ id: ideasTable.id })

  if (approved.length === 0) {
    return {
      success: false as const,
      error:
        'None of these ideas could be approved. They may already be drafted. Refresh the page to see their current status.'
    }
  }
  await settleRunAfterIdeaDecision(run.id).catch(err =>
    console.error(`Could not settle run ${run.id}:`, err)
  )
  return { success: true as const, approvedIds: approved.map(i => i.id) }
}

export async function deleteIdeasForIdentity(
  accountId: string,
  rawIdeaIds: string[]
) {
  const ids = Array.isArray(rawIdeaIds)
    ? rawIdeaIds.filter(isUuid).slice(0, 500)
    : []
  if (ids.length === 0) {
    return { success: false as const, error: 'Select the ideas to delete.' }
  }
  const deleted = await db
    .delete(ideasTable)
    .where(
      and(
        inArray(ideasTable.id, ids),
        eq(ideasTable.accountId, accountId),
        notInArray(ideasTable.status, ['drafting'])
      )
    )
    .returning({ id: ideasTable.id, runId: ideasTable.runId })

  if (deleted.length === 0) {
    return {
      success: false as const,
      error:
        'None of these ideas could be deleted. They may be being drafted right now, or already deleted. Refresh the page to see where they stand.'
    }
  }
  const runIds = new Set(
    deleted.map(i => i.runId).filter((id): id is string => Boolean(id))
  )
  await Promise.all(
    [...runIds].map(runId =>
      settleRunAfterIdeaDecision(runId).catch(err =>
        console.error(`Could not settle run ${runId}:`, err)
      )
    )
  )
  return { success: true as const, deletedIds: deleted.map(i => i.id) }
}

export async function startDraftingForActor(
  actor: ActorContext,
  options: {
    ideaIds: string[]
    runId?: string
    formats?: string[]
    imageFormats?: string[]
    carouselFormats?: string[]
    /**
     * The skills picked in Create posts (SkillChoice), saved on the ideas
     * for their posts. Absent: each idea keeps its own (its run's).
     */
    skillIds?: string[] | null
    /**
     * Skills added to each idea's own (its run's, else the "always on"
     * ones), instead of replacing them: Kavi's pick card.
     */
    addSkillIds?: string[]
    /** When true, only scope to `actor.accountId` instead of letting `runId` pivot accounts. */
    strictAccountScope?: boolean
  },
  schedule?: BackgroundScheduler
) {
  const ideaIds = Array.isArray(options?.ideaIds)
    ? options.ideaIds.filter(isUuid)
    : []
  if (ideaIds.length === 0) {
    return {
      success: false as const,
      error: 'Select the approved ideas to turn into posts.'
    }
  }
  const run = options.runId
    ? await requireOwnedRun(actor.userId, options.runId)
    : null
  if (run && options.strictAccountScope && run.accountId !== actor.accountId) {
    return { success: false as const, error: 'Run not found' }
  }
  const accountId = run?.accountId ?? actor.accountId
  const runId = run?.id ?? null

  if (options.skillIds !== undefined) {
    await db
      .update(ideasTable)
      .set({ skillIds: cleanSkillChoice(options.skillIds), updatedAt: new Date() })
      .where(
        and(
          inArray(ideasTable.id, ideaIds),
          eq(ideasTable.accountId, accountId),
          inArray(ideasTable.status, ['approved', 'drafted'])
        )
      )
  }

  const added = cleanSkillChoice(options.addSkillIds) ?? []
  if (added.length > 0) await addSkillsToIdeas(accountId, ideaIds, added)

  const nothingNew: string[] = []
  if (options.formats !== undefined) {
    const formats = chosenDraftFormats(
      options.formats,
      await draftableFormats(accountId, ideaIds)
    )
    const imageFormats =
      options.imageFormats === undefined
        ? undefined
        : cleanFormats(options.imageFormats).filter(
            f => formats.includes(f) && canHaveImage(f)
          )
    const carouselFormats =
      imageFormats && options.carouselFormats !== undefined
        ? cleanFormats(options.carouselFormats).filter(
            f => imageFormats.includes(f) && supportsMediaFormat(f, 'carousel')
          )
        : undefined
    const videoFormats = formats.filter(isVideoFormat)
    const mediaChoice = {
      ...(imageFormats && { imageFormats }),
      ...(carouselFormats && { carouselFormats }),
      videoFormats
    }
    const mergeMedia = (choice: object) =>
      sql`coalesce(${ideasTable.suggestedMedia}, '{"mode":"none"}'::jsonb) || ${JSON.stringify(choice)}::text::jsonb`
    const writable = and(
      eq(ideasTable.accountId, accountId),
      inArray(ideasTable.status, ['approved', 'drafted'])
    )
    const selected = await db
      .select({
        id: ideasTable.id,
        suggestedMedia: ideasTable.suggestedMedia
      })
      .from(ideasTable)
      .where(and(inArray(ideasTable.id, ideaIds), writable))
    const existing = await existingPostFormats(
      db,
      selected.map(i => i.id)
    )
    const firstTime = selected.filter(i => !existing.has(i.id))
    if (firstTime.length > 0) {
      await db
        .update(ideasTable)
        .set({
          targetFormats: formats,
          suggestedMedia: mergeMedia(mediaChoice),
          updatedAt: new Date()
        })
        .where(
          and(
            inArray(
              ideasTable.id,
              firstTime.map(i => i.id)
            ),
            writable
          )
        )
    }
    for (const idea of selected.filter(i => existing.has(i.id))) {
      const has = existing.get(idea.id) ?? []
      const missing = formatsStillToDraft(formats, has)
      if (missing.length === 0) {
        nothingNew.push(idea.id)
        continue
      }
      const before = idea.suggestedMedia
      const keep = (old: string[] | undefined, now: FormatId[]) => [
        ...cleanFormats(old ?? []).filter(f => !missing.includes(f)),
        ...now.filter(f => missing.includes(f))
      ]
      const choice = {
        ...(imageFormats && {
          imageFormats: keep(before?.imageFormats, imageFormats)
        }),
        ...(carouselFormats && {
          carouselFormats: keep(before?.carouselFormats, carouselFormats)
        }),
        videoFormats: keep(before?.videoFormats, videoFormats)
      }
      await db
        .update(ideasTable)
        .set({
          targetFormats: cleanFormats([...has, ...missing]),
          suggestedMedia: mergeMedia(choice),
          updatedAt: new Date()
        })
        .where(and(eq(ideasTable.id, idea.id), writable))
    }
  }

  const outcome = await claimDraftSelection(
    db,
    {
      accountId,
      ideaIds: ideaIds.filter(id => !nothingNew.includes(id)),
      runId
    },
    { settleRun: settleRunAfterDrafting }
  )
  const why = [
    describeDraftSelection(outcome),
    nothingNew.length > 0
      ? `${nothingNew.length} selected idea${nothingNew.length === 1 ? ' already has a post' : 's already have posts'} on every platform you picked.`
      : ''
  ]
    .filter(Boolean)
    .join(' ')

  const queuedIds = outcome.claimed.map(c => c.ideaId)
  const postsBefore =
    queuedIds.length === 0
      ? {}
      : Object.fromEntries(
          (
            await db
              .select({
                ideaId: postDraftsTable.ideaId,
                n: sql<number>`count(*)::int`
              })
              .from(postDraftsTable)
              .where(inArray(postDraftsTable.ideaId, queuedIds))
              .groupBy(postDraftsTable.ideaId)
          ).map(row => [row.ideaId, row.n])
        )

  if (schedule && outcome.claimed.length > 0) {
    schedule(() =>
      enqueueDrafting(outcome.claimed).catch(err =>
        console.error('Drafting failed:', err)
      )
    )
  }

  if (outcome.queued === 0) {
    return {
      success: false as const,
      error: why || 'No approved ideas found to draft'
    }
  }
  return {
    success: true as const,
    queuedIds,
    postsBefore: postsBefore as Record<string, number>,
    note: why || null
  }
}

export async function fetchIdeaStatusesForIdentity(
  accountId: string,
  ideaIds: string[],
  schedule?: BackgroundScheduler
) {
  const ids = Array.isArray(ideaIds)
    ? ideaIds.filter(isUuid).slice(0, 200)
    : []
  const ideas =
    ids.length === 0
      ? []
      : await db
          .select({
            id: ideasTable.id,
            status: ideasTable.status,
            posts: sql<number>`(select count(*)::int from ${postDraftsTable} where ${sql.identifier('post_drafts')}.${sql.identifier('idea_id')} = ${sql.identifier('ideas')}.${sql.identifier('id')})`
          })
          .from(ideasTable)
          .where(
            and(
              eq(ideasTable.accountId, accountId),
              inArray(ideasTable.id, ids)
            )
          )
  if (schedule && ideas.some(idea => idea.status === 'drafting')) {
    schedule(() =>
      resumeAbandonedDrafting().catch(err =>
        console.error('Drafting recovery error:', err)
      )
    )
  }
  return ideas.map(idea => {
    // Of an idea with no post only: a drafted one is over either way, and may
    // have been written since by another server.
    if (idea.status !== 'approved') return idea
    if (wasDraftingStopped(idea.id)) return { ...idea, stopped: true }
    const error = draftingErrorOf(idea.id)
    return error ? { ...idea, error } : idea
  })
}

/**
 * Stop generating: the identity's ideas still being drafted go back to how
 * they were (approved, or drafted with their posts); a post still being
 * written is dropped when it would be saved. Only ideas of `accountId`.
 * Returns the ideas' statuses after, for the page.
 */
export async function stopDraftingForIdentity(accountId: string, ideaIds: string[]) {
  const ids = Array.isArray(ideaIds) ? ideaIds.filter(isUuid).slice(0, 200) : []
  const stopped = await stopDrafting(db, accountId, ids)
  dropFromDraftingQueue(stopped.map(i => i.id))
  const runIds = [...new Set(stopped.flatMap(i => (i.runId ? [i.runId] : [])))]
  for (const runId of runIds) {
    await settleRunAfterDrafting(runId).catch(err =>
      console.error(`Could not settle run ${runId}:`, err)
    )
  }
  return {
    stopped: stopped.length,
    stoppedIds: stopped.map(i => i.id),
    ideas: await fetchIdeaStatusesForIdentity(accountId, ids)
  }
}
