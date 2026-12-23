import { timingSafeEqual } from 'node:crypto'
import { after } from 'next/server'
import { env } from '~/env'
import { runCompetitorJobs } from '~/jobs/competitors'
import { recoverAbandonedDrafting } from '~/jobs/drafting-queue'
import { runKnowledgeJobs } from '~/jobs/knowledge'
import { runLearningPass } from '~/lib/learning/pass'
import { runPerformancePass } from '~/lib/performance/pass'
import { runPublishing } from '~/jobs/publishing'
import { runVideoFinishing } from '~/jobs/videos'
import { runMailExtraction } from '~/jobs/mail-extraction'
import { runInboxSync } from '~/jobs/mail-sync'
import { runsJobsHere } from '~/jobs/role'
import { runDueSchedules } from '~/jobs/scheduler'
import { processQueuedRuns } from '~/jobs/worker'     
import { recoverInterruptedRuns } from '~/lib/ai/run-lifecycle'

/** The runs and drafts it starts with `after()` get Vercel's most; see src/lib/function-limit.ts. */
export const maxDuration = 300

/**
 * One pass of the job timers, for hosts where they do not run (Vercel; see
 * runsJobTimers): fails runs whose process died, starts the runs of due
 * schedules, runs queued runs, resumes abandoned drafting, syncs the inbox
 * when it is due and extracts what arrived, publishes posts that are due
 * (as late as this is called), refreshes knowledge-base websites, learns
 * from the authors' feedback, and reads and learns from published posts' results. Call it every few minutes from a scheduler with
 * `Authorization: Bearer <CRON_SECRET>`; Vercel Cron sends that header itself.
 * A schedule's slot stays due for two hours, so a late call still starts it.
 */

function authorized(request: Request) {
  if (!env.CRON_SECRET) return false
  const expected = Buffer.from(`Bearer ${env.CRON_SECRET}`)
  const given = Buffer.from(request.headers.get('authorization') ?? '')
  return given.length === expected.length && timingSafeEqual(given, expected)
}

export async function GET(request: Request) {
  if (!authorized(request)) {
    return Response.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  }
  // A separate worker service (APP_ROLE=web here) does all of this itself.
  if (!runsJobsHere()) return Response.json({ success: true, skipped: true })

  // Each step on its own: a failing schedules query must not stop the
  // publishing below, which on Vercel nothing else drives.
  const recovered = await recoverInterruptedRuns().catch(err => {
    console.error('Cron run recovery error:', err)
    return []
  })
  await runDueSchedules().catch(err => console.error('Cron schedules error:', err))

  // The runs and drafts take minutes: they continue after the response, and
  // `after` keeps the function alive until they finish.
  after(() =>
    Promise.all([
      processQueuedRuns().catch(err => console.error('Cron run error:', err)),
      recoverAbandonedDrafting().catch(err =>
        console.error('Drafting recovery error:', err)
      ),
      runInboxSync()
        .then(runMailExtraction)
        .catch(err => console.error('Cron inbox error:', err)),
      // Side by side, so a slow or stuck video never holds up publishing; a
      // Reel stored now is auto-published on the next pass.
      runPublishing().catch(err => console.error('Cron publishing error:', err)),
      runVideoFinishing().catch(err => console.error('Cron video error:', err)),
      // Websites in the knowledge base that are due for a refresh.
      runKnowledgeJobs().catch(err => console.error('Cron knowledge error:', err)),
      // What the authors' feedback taught (src/lib/learning/pass.ts).
      runLearningPass().catch(err => console.error('Cron learning error:', err)),
      // Published posts' results, and what they teach (src/lib/performance/pass.ts).
      // Each post is read at most once every 20 hours, so frequent calls cost little.
      runPerformancePass().catch(err => console.error('Cron performance error:', err)),
      // Competitor research that is due (src/jobs/competitors.ts).
      runCompetitorJobs().catch(err => console.error('Cron competitor error:', err))
    ])
  )

  return Response.json({ success: true, recoveredRuns: recovered.length })
}
