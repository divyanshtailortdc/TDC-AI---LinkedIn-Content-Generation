import { db } from '@/db'
import { isUuid } from '@/lib/ids'
import { findOwnedAccount } from '@/lib/ownership'
import { fetchIdeaStatusesForIdentity } from '@/lib/services/ideas'
import { getPostDetailForActor } from '@/lib/services/posts'
import { getRunStatusForUser } from '@/lib/services/runs'
import { getSessionUser } from '@/lib/session'
import { after } from 'next/server'

const noStore = { 'Cache-Control': 'private, no-store' }

export async function GET(request: Request) {
  const user = await getSessionUser()
  if (!user) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const url = new URL(request.url)
  const accountId = url.searchParams.get('accountId')
  if (!accountId || !isUuid(accountId)) {
    return Response.json(
      { error: 'Valid accountId query parameter is required.' },
      { status: 400 }
    )
  }

  const owned = await findOwnedAccount(db, user.id, accountId)
  if (!owned) {
    return Response.json({ error: 'Identity not found.' }, { status: 404 })
  }

  const runId = url.searchParams.get('runId')
  const draftId = url.searchParams.get('draftId')
  const rawIdeaIds = url.searchParams.get('ideaIds')

  const [runDetails, ideas, post] = await Promise.all([
    runId && isUuid(runId)
      ? getRunStatusForUser(user.id, runId, { accountId: owned.id })
      : Promise.resolve(null),
    rawIdeaIds
      ? fetchIdeaStatusesForIdentity(
          owned.id,
          rawIdeaIds
            .split(',')
            .map(s => s.trim())
            .filter(isUuid)
            .slice(0, 50),
          after
        )
      : Promise.resolve(null),
    draftId && isUuid(draftId)
      ? getPostDetailForActor({ userId: user.id, accountId: owned.id }, draftId)
      : Promise.resolve(null)
  ])

  return Response.json(
    {
      run: runDetails?.run
        ? {
            id: runDetails.run.id,
            status: runDetails.run.status,
            channel: runDetails.run.channel,
            currentStep: runDetails.run.currentStep,
            totalSteps: runDetails.run.totalSteps,
            error: runDetails.run.error,
            ideasCount: runDetails.ideas.length,
            steps: runDetails.steps.map(s => ({
              stage: s.stage,
              status: s.status,
              durationMs: s.durationMs,
              error: s.error
            })),
            ideas: runDetails.ideas.slice(0, 20).map(i => ({
              id: i.id,
              title: i.title,
              hook: i.hook,
              status: i.status,
              score: i.score,
              goalFitScore: i.goalFitScore,
              formatFit: i.formatFit
            }))
          }
        : null,
      ideas,
      post
    },
    { headers: noStore }
  )
}
