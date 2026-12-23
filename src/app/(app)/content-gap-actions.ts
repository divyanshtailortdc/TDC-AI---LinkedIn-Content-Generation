'use server'

import { db } from '@/db'
import { ideasTable, postDraftsTable } from '@/db/schema'
import { loadAiSkills } from '@/lib/ai-skills/server'
import { hashIdeaText } from '@/lib/content-gaps/guard'
import {
  analyzeIdeaForAccount,
  analyzePostForAccount,
  applyPostGap,
  GapFinderError,
  postAnalysisState,
  type AppliedPostGap
} from '@/lib/content-gaps/service'
import type { IdeaGapAnalysis, PostGapAnalysis } from '@/lib/content-gaps/types'
import { requireIdentityId } from '@/lib/identity'
import { requireUser } from '@/lib/session'
import { and, eq } from 'drizzle-orm'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'

/**
 * The Content Gap Finder on ideas and posts. Every action works on the active
 * identity (ownership checked by getIdentity) and only reads or writes that
 * identity's ideas and posts. Analysing never changes the idea or the post;
 * Apply changes the post.
 */

type Result<T extends object> =
  ({ success: true } & T) | { success: false; error: string }

const IdSchema = z.string().uuid('That item was deleted. Reload the page.')

async function run<T extends object>(
  fallback: string,
  work: (accountId: string) => Promise<T>
): Promise<Result<T>> {
  try {
    return { success: true, ...(await work(await requireIdentityId())) }
  } catch (error) {
    if (error instanceof GapFinderError || error instanceof z.ZodError) {
      return {
        success: false,
        error:
          error instanceof z.ZodError
            ? error.issues[0]?.message || fallback
            : error.message
      }
    }
    console.error(`${fallback}:`, error)
    return {
      success: false,
      error: error instanceof Error ? error.message : fallback
    }
  }
}

/** Whether the Find content gaps action is shown for the active identity. */
export async function gapFinderEnabledAction(): Promise<
  Result<{ enabled: boolean }>
> {
  await requireUser()
  return run('Could not read the AI settings', async accountId => ({
    enabled: (await loadAiSkills(accountId)).content_gap_finder.enabled
  }))
}

export async function getIdeaGapAnalysisAction(ideaId: string): Promise<
  Result<{
    enabled: boolean
    analysis: IdeaGapAnalysis | null
    current: boolean
  }>
> {
  await requireUser()
  return run('Could not load the analysis', async accountId => {
    const [skills, idea] = await Promise.all([
      loadAiSkills(accountId),
      db.query.ideasTable.findFirst({
        columns: {
          title: true,
          thesis: true,
          angle: true,
          hookConcept: true,
          coreArgument: true,
          gapAnalysis: true
        },
        where: and(
          eq(ideasTable.id, IdSchema.parse(ideaId)),
          eq(ideasTable.accountId, accountId)
        )
      })
    ])
    const analysis = idea?.gapAnalysis ?? null
    return {
      enabled: skills.content_gap_finder.enabled,
      analysis,
      current: Boolean(
        analysis && idea && analysis.contentHash === hashIdeaText(idea)
      )
    }
  })
}

export async function analyzeIdeaGapsAction(
  ideaId: string
): Promise<Result<{ analysis: IdeaGapAnalysis }>> {
  await requireUser()
  return run('The idea could not be analysed', async accountId => ({
    analysis: await analyzeIdeaForAccount(accountId, IdSchema.parse(ideaId))
  }))
}

export async function getPostGapAnalysisAction(postId: string): Promise<
  Result<{
    enabled: boolean
    analysis: PostGapAnalysis | null
    current: boolean
  }>
> {
  await requireUser()
  return run('Could not load the analysis', async accountId => {
    const [skills, post] = await Promise.all([
      loadAiSkills(accountId),
      db.query.postDraftsTable.findFirst({
        columns: {
          hook: true,
          body: true,
          cta: true,
          firstComment: true,
          gapAnalysis: true
        },
        where: and(
          eq(postDraftsTable.id, IdSchema.parse(postId)),
          eq(postDraftsTable.accountId, accountId)
        )
      })
    ])
    const state = post
      ? postAnalysisState(post)
      : { analysis: null, current: false }
    return { enabled: skills.content_gap_finder.enabled, ...state }
  })
}

export async function analyzePostGapsAction(
  postId: string
): Promise<Result<{ analysis: PostGapAnalysis }>> {
  await requireUser()
  return run('The post could not be analysed', async accountId => ({
    analysis: await analyzePostForAccount(accountId, IdSchema.parse(postId))
  }))
}

/** Applies one suggestion and saves it as a new version, put in use. */
export async function applyPostGapAction(
  postId: string,
  gapId: string
): Promise<Result<{ applied: AppliedPostGap }>> {
  await requireUser()
  return run('The suggestion could not be applied', async accountId => {
    const applied = await applyPostGap(
      accountId,
      IdSchema.parse(postId),
      z
        .string()
        .regex(/^g\d{1,2}$/)
        .parse(gapId)
    )
    revalidatePath('/posts')
    return { applied }
  })
}
