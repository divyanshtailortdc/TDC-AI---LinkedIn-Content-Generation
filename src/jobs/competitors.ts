import { db } from '@/db'
import { after } from 'next/server'
import { resolveAiSkills } from '~/lib/ai-skills/registry'
import {
  computeCompetitorsHash,
  refreshDecision
} from '~/lib/competitors/cache'
import { researchCompetitors } from '~/lib/competitors/research'
import {
  findCompetitorIntelIdentities,
  getCompetitorInsightsRow,
  listCompetitors,
  rowState
} from '~/lib/competitors/store'
import { COMPETITOR_IDENTITIES_PER_PASS } from '~/lib/competitors/types'
import { onVercel } from '~/lib/function-limit'
import { runsJobsHere } from './role'

declare global {
  var __competitorPassRunning: boolean | undefined
}

/**
 * One competitor research pass: identities with Competitor Intelligence on
 * and competitors configured whose research is due (requested, never run,
 * expired, competitors changed, or a failed one due for retry). The
 * scheduler's tick and /api/cron/jobs call it. At most a few identities per
 * pass, one at a time, so a pass has a bounded cost; the rest wait for the
 * next one. On Vercel only one per call: a function has a time limit, and
 * research cut off by it is wasted. Identities with the capability off are
 * never even read.
 *
 * A call while this process already runs a pass returns at once; other
 * processes are kept apart by the claim on each identity's row.
 */
export async function runCompetitorJobs(
  now: Date = new Date()
): Promise<number> {
  if (globalThis.__competitorPassRunning) return 0
  globalThis.__competitorPassRunning = true
  let researched = 0
  const perPass = onVercel() ? 1 : COMPETITOR_IDENTITIES_PER_PASS
  try {
    const candidates = await findCompetitorIntelIdentities(db)
    for (const candidate of candidates) {
      if (researched >= perPass) break
      try {
        const skills = resolveAiSkills(candidate.aiSkills)
        const [competitors, row] = await Promise.all([
          listCompetitors(db, candidate.accountId),
          getCompetitorInsightsRow(db, candidate.accountId)
        ])
        const decision = refreshDecision({
          enabled: skills.competitor_intelligence.enabled,
          competitorCount: competitors.length,
          currentHash: computeCompetitorsHash(competitors),
          row: rowState(row),
          refreshDays: skills.competitor_intelligence.refreshDays,
          now
        })
        if (!decision.due) continue
        researched++
        const outcome = await researchCompetitors(candidate.accountId)
        if (outcome.status === 'failed') {
          console.warn(
            `Competitor research failed for ${candidate.accountId} (${decision.reason}): ${outcome.error}`
          )
        } else {
          console.info(
            `Competitor research for ${candidate.accountId} (${decision.reason}): ${outcome.status}.`
          )
        }
      } catch (err) {
        // One identity's failure must not stop the others.
        console.error(
          `Competitor research pass failed for ${candidate.accountId}:`,
          err
        )
      }
    }
  } catch (err) {
    console.error('Competitor research pass crashed:', err)
  } finally {
    globalThis.__competitorPassRunning = false
  }
  return researched
}

/**
 * Starts research once the response is sent ("Refresh now", first
 * competitors added): it begins at once instead of at the next tick, and on
 * Vercel, where nothing ticks, it is what starts it. A web-only process
 * leaves it to the worker, whose next pass sees the request.
 */
export function startCompetitorResearchAfterResponse(accountId: string) {
  if (!runsJobsHere()) return
  after(() =>
    researchCompetitors(accountId)
      .then(outcome => {
        if (outcome.status === 'failed') {
          console.warn(
            `Competitor research failed for ${accountId}: ${outcome.error}`
          )
        }
      })
      .catch(err =>
        console.error(`Competitor research crashed for ${accountId}:`, err)
      )
  )
}
