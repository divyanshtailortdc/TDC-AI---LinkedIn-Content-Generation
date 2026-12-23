'use server'

import { db } from '@/db'
import { startCompetitorResearchAfterResponse } from '@/jobs/competitors'
import { manualRefreshAllowed } from '@/lib/competitors/cache'
import {
  CompetitorInputError,
  cleanCompetitorPayload,
  type CompetitorPayload
} from '@/lib/competitors/input'
import {
  createCompetitor,
  deleteCompetitor,
  getCompetitorInsightsRow,
  listCompetitors,
  requestCompetitorRefresh,
  rowState,
  updateCompetitor
} from '@/lib/competitors/store'
import type {
  CompetitorIntelligenceBrief,
  CompetitorResearchView,
  CompetitorView
} from '@/lib/competitors/types'
import { loadCompetitorPageData } from '@/lib/competitors/views'
import { IDENTITY_PATH, requireIdentityId } from '@/lib/identity'
import { requireUser } from '@/lib/session'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'

/**
 * The Competitors setup step. Every action works on the signed-in user's
 * active identity (getIdentity checks ownership) and every query is scoped
 * to it. Reasons come back as values: production React hides thrown ones.
 */

const COMPETITORS_PATH = `${IDENTITY_PATH}/competitors`

type Result<T extends object> =
  ({ success: true } & T) | { success: false; error: string }

type PageState = {
  competitors: CompetitorView[]
  research: CompetitorResearchView
  brief: CompetitorIntelligenceBrief | null
  enabled: boolean
}

const IdSchema = z
  .string()
  .uuid('That competitor was removed. Reload the page.')

async function run<T extends object>(
  work: (accountId: string) => Promise<T>
): Promise<Result<T>> {
  try {
    const accountId = await requireIdentityId()
    const result = await work(accountId)
    return { success: true, ...result }
  } catch (error) {
    if (error instanceof CompetitorInputError || error instanceof z.ZodError) {
      return {
        success: false,
        error:
          error instanceof z.ZodError
            ? error.issues[0]?.message || 'Invalid request.'
            : error.message
      }
    }
    console.error('A competitor action failed:', error)
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : 'Something went wrong. Please try again.'
    }
  }
}

async function pageState(accountId: string): Promise<PageState> {
  const data = await loadCompetitorPageData(accountId)
  return {
    competitors: data.competitors,
    research: data.research,
    brief: data.brief,
    enabled: data.skills.competitor_intelligence.enabled
  }
}

/** For polling while research runs, and after any change. */
export async function loadCompetitorsAction(): Promise<Result<PageState>> {
  await requireUser()
  return run(pageState)
}

export async function addCompetitorAction(
  payload: CompetitorPayload
): Promise<Result<PageState>> {
  await requireUser()
  return run(async accountId => {
    await createCompetitor(db, accountId, cleanCompetitorPayload(payload))
    revalidatePath(COMPETITORS_PATH)
    return pageState(accountId)
  })
}

export async function updateCompetitorAction(
  competitorId: string,
  payload: CompetitorPayload
): Promise<Result<PageState>> {
  await requireUser()
  return run(async accountId => {
    await updateCompetitor(
      db,
      accountId,
      IdSchema.parse(competitorId),
      cleanCompetitorPayload(payload)
    )
    revalidatePath(COMPETITORS_PATH)
    return pageState(accountId)
  })
}

export async function removeCompetitorAction(
  competitorId: string
): Promise<Result<PageState>> {
  await requireUser()
  return run(async accountId => {
    await deleteCompetitor(db, accountId, IdSchema.parse(competitorId))
    revalidatePath(COMPETITORS_PATH)
    return pageState(accountId)
  })
}

/**
 * "Refresh now": refused while research runs or just finished, or while the
 * capability is off. The research itself runs after the response.
 */
export async function refreshCompetitorResearchAction(): Promise<
  Result<PageState>
> {
  await requireUser()
  return run(async accountId => {
    const state = await pageState(accountId)
    if (!state.enabled) {
      throw new CompetitorInputError(
        'Turn on Competitor Intelligence in Settings → Configurations to research your competitors.'
      )
    }
    const competitors = await listCompetitors(db, accountId)
    if (competitors.length === 0)
      throw new CompetitorInputError('Add a competitor first.')
    const allowed = manualRefreshAllowed(
      rowState(await getCompetitorInsightsRow(db, accountId)),
      new Date()
    )
    if (!allowed.allowed) throw new CompetitorInputError(allowed.reason)
    await requestCompetitorRefresh(db, accountId)
    startCompetitorResearchAfterResponse(accountId)
    return pageState(accountId)
  })
}
