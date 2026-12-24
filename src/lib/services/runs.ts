import 'server-only'

import { db } from '@/db'
import {
  accountsTable,
  researchFindingsTable,
  runStepsTable,
  runsTable
} from '@/db/schema'
import { goalIdsOfRun } from '@/lib/ai/pipeline/ideation-run'
import {
  mayBeInterrupted,
  recoverInterruptedRuns,
  stopActiveRun
} from '@/lib/ai/run-lifecycle'
import { cleanGoalPlatforms, isCreatablePlatform, isPlatformId } from '@/lib/formats'
import { isUuid } from '@/lib/ids'
import { cleanSkillChoice } from '@/lib/skill-library'
import { findOwnedRun, ownedByUser } from '@/lib/ownership'
import { PAGE_SIZE } from '@/lib/pagination'
import { and, asc, desc, eq, getTableColumns, inArray } from 'drizzle-orm'
import { enqueueRun, getRunDetails } from '~/jobs/queue'
import { runsJobsHere } from '~/jobs/role'
import { processRunImmediately } from '~/jobs/worker'
import type { ActorContext, BackgroundScheduler } from './context'

function scheduleRun(runId: string, schedule?: BackgroundScheduler) {
  if (!runsJobsHere() || !schedule) return
  schedule(() =>
    processRunImmediately(runId).catch(err => {
      console.error(`Background execution error for run ${runId}:`, err)
    })
  )
}

export async function startRunForIdentity(
  actor: Pick<ActorContext, 'accountId'>,
  goalIds: string[],
  /**
   * One platform, or null for every one turned on; or the platforms ticked
   * for the run (a list), which may be turned off in Preferences.
   */
  channel?: string | string[] | null,
  schedule?: BackgroundScheduler,
  /** The skills picked for the run (SkillChoice); null for the default. */
  skillIds?: unknown
) {
  if (!Array.isArray(goalIds) || !goalIds.every(isUuid)) {
    throw new Error('Goal not found.')
  }
  const ticked = Array.isArray(channel) ? cleanGoalPlatforms(channel) : null
  if (ticked && (ticked.length === 0 || !ticked.every(isCreatablePlatform))) {
    throw new Error('Choose at least one platform ideas can be written for.')
  }
  if (!Array.isArray(channel) && channel != null && !isPlatformId(channel)) {
    throw new Error('Choose a platform this identity posts on.')
  }

  const { run } = await enqueueRun({
    accountId: actor.accountId,
    goalIds,
    trigger: 'manual',
    channel: isPlatformId(channel) ? channel : null,
    channels: ticked,
    skillIds: cleanSkillChoice(skillIds)
  })

  if (!run) {
    throw new Error('Failed to create run record')
  }
  scheduleRun(run.id, schedule)
  return run
}

export async function stopRunForUser(
  userId: string,
  runId: string,
  options?: { accountId?: string }
) {
  const run = await findOwnedRun(db, userId, runId)
  if (!run || (options?.accountId && run.accountId !== options.accountId)) {
    return { success: false as const, error: 'Run not found' }
  }
  if (!(await stopActiveRun(run.id))) {
    return {
      success: false as const,
      error: 'This analysis has already finished.'
    }
  }
  return { success: true as const, runId: run.id, accountId: run.accountId }
}

export async function reanalyzeRunForUser(
  userId: string,
  runId: string,
  options?: { accountId?: string; schedule?: BackgroundScheduler }
) {
  const owned = await findOwnedRun(db, userId, runId)
  if (!owned || (options?.accountId && owned.accountId !== options.accountId)) {
    throw new Error('Run not found')
  }
  const source = await db.query.runsTable.findFirst({
    where: eq(runsTable.id, owned.id),
    columns: { goalIds: true, goalId: true, channel: true, channels: true, skillIds: true }
  })
  if (!source) throw new Error('Run not found')

  const { run } = await enqueueRun({
    accountId: owned.accountId,
    goalIds: goalIdsOfRun(source),
    trigger: 'manual',
    channel: isPlatformId(source.channel) ? source.channel : null,
    channels: cleanGoalPlatforms(source.channels),
    // Analysed again with the skills it had.
    skillIds: cleanSkillChoice(source.skillIds)
  })
  if (!run) {
    throw new Error('Failed to create run record')
  }
  scheduleRun(run.id, options?.schedule)
  return { runId: run.id, accountId: owned.accountId }
}

export async function pollRunsForIdentity(
  accountId: string,
  runIds: string[]
) {
  const ids = Array.isArray(runIds)
    ? runIds.filter(isUuid).slice(0, PAGE_SIZE)
    : []
  const [runs, [latest]] = await Promise.all([
    ids.length > 0
      ? db
          .select({
            id: runsTable.id,
            status: runsTable.status,
            currentStep: runsTable.currentStep,
            totalSteps: runsTable.totalSteps,
            costUsd: runsTable.costUsd,
            tokenCounts: runsTable.tokenCounts,
            error: runsTable.error
          })
          .from(runsTable)
          .where(
            and(eq(runsTable.accountId, accountId), inArray(runsTable.id, ids))
          )
      : Promise.resolve([]),
    db
      .select({ id: runsTable.id })
      .from(runsTable)
      .where(eq(runsTable.accountId, accountId))
      .orderBy(desc(runsTable.createdAt), desc(runsTable.id))
      .limit(1)
  ])
  return { runs, latestRunId: latest?.id ?? null }
}

export async function pollRunProgressForUser(
  userId: string,
  runId: string,
  needFindings: boolean,
  options?: { accountId?: string }
) {
  if (!isUuid(runId)) return null
  const [[owned], steps, findings] = await Promise.all([
    db
      .select({ run: getTableColumns(runsTable) })
      .from(runsTable)
      .innerJoin(accountsTable, eq(accountsTable.id, runsTable.accountId))
      .where(
        and(
          eq(runsTable.id, runId),
          ownedByUser(userId),
          options?.accountId
            ? eq(runsTable.accountId, options.accountId)
            : undefined
        )
      )
      .limit(1),
    db
      .select({ step: getTableColumns(runStepsTable) })
      .from(runStepsTable)
      .innerJoin(runsTable, eq(runsTable.id, runStepsTable.runId))
      .innerJoin(accountsTable, eq(accountsTable.id, runsTable.accountId))
      .where(
        and(
          eq(runStepsTable.runId, runId),
          ownedByUser(userId),
          options?.accountId
            ? eq(runsTable.accountId, options.accountId)
            : undefined
        )
      )
      .orderBy(desc(runStepsTable.createdAt))
      .then(rows => rows.map(row => row.step)),
    needFindings === true
      ? db
          .select({ finding: getTableColumns(researchFindingsTable) })
          .from(researchFindingsTable)
          .innerJoin(runsTable, eq(runsTable.id, researchFindingsTable.runId))
          .innerJoin(accountsTable, eq(accountsTable.id, runsTable.accountId))
          .where(
            and(
              eq(researchFindingsTable.runId, runId),
              ownedByUser(userId),
              options?.accountId
                ? eq(runsTable.accountId, options.accountId)
                : undefined
            )
          )
          .orderBy(
            asc(researchFindingsTable.createdAt),
            asc(researchFindingsTable.id)
          )
          .then(rows => rows.map(row => row.finding))
      : Promise.resolve(null)
  ])
  if (!owned) return null
  if (mayBeInterrupted(owned.run)) {
    const recovered = await recoverInterruptedRuns(owned.run.id)
    if (recovered.length > 0) {
      const run = await db.query.runsTable.findFirst({
        where: eq(runsTable.id, owned.run.id)
      })
      if (run) return { run, steps, findings }
    }
  }
  return { run: owned.run, steps, findings }
}

export async function getRunStatusForUser(
  userId: string,
  runId: string,
  options?: { accountId?: string }
) {
  const run = await findOwnedRun(db, userId, runId)
  if (!run || (options?.accountId && run.accountId !== options.accountId)) {
    return null
  }
  await recoverInterruptedRuns(run.id)
  return getRunDetails(run.id, run.accountId)
}
