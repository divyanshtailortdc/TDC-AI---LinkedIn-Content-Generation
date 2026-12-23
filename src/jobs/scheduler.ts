import cron from 'node-cron'
import { db } from '@/db'
import { goalsTable, schedulesTable } from '@/db/schema'
import { goalServes, PLATFORMS } from '@/lib/formats'
import { scheduledChannel } from '@/lib/schedule-payload'
import { dueSlot, WEEKDAY_NAMES } from '@/lib/schedule-time'
import { and, desc, eq } from 'drizzle-orm'
import { runCompetitorJobs } from './competitors'
import { runKnowledgeJobs } from './knowledge'
import { runLearningPass } from '~/lib/learning/pass'
import { runPerformancePass } from '~/lib/performance/pass'
import { runPublishing } from './publishing'
import { runVideoFinishing } from './videos'
import { runMailExtraction } from './mail-extraction'
import { runInboxSync } from './mail-sync'
import { enqueueRun } from './queue'
import { MAX_GOALS_PER_RUN } from './run-goals'
import { RunInProgressError } from './run-guard'
import {
  claimScheduleSlot,
  findRunnableSchedules,
  recordScheduleOutcome,
  releaseScheduleSlot
} from './schedule-claim'

declare global {
   
  var __schedulerRunning: boolean | undefined
}

type Schedule = typeof schedulesTable.$inferSelect

/**
 * The goals a scheduled run serves on one weekday: the ones the schedule names
 * for that day (every active goal when it names none) that still exist, are
 * active and, on a day for one platform, are meant for it; newest first.
 */
async function scheduledGoalIds(
  schedule: Schedule,
  weekday: number
): Promise<string[]> {
  const channel = scheduledChannel(schedule, weekday)
  const goals = await db
    .select({ id: goalsTable.id, platforms: goalsTable.platforms })
    .from(goalsTable)
    .where(
      and(
        eq(goalsTable.accountId, schedule.accountId),
        eq(goalsTable.isActive, true)
      )
    )
    .orderBy(desc(goalsTable.createdAt))
  const picked = schedule.dayGoals?.[String(weekday)]
  return goals
    .filter(g => !channel || goalServes(g, channel))
    .map(g => g.id)
    .filter(id => !picked || picked.includes(id))
    .slice(0, MAX_GOALS_PER_RUN)
}

/**
 * Starts a run for one schedule if its slot is due. This only generates
 * ideas: they wait on Ideas for review, and nothing is written into a post or
 * published until the user asks.
 */
export async function runScheduleIfDue(sched: Schedule, now = new Date()) {
  try {
    const due = dueSlot(sched, now)
    if (!due) return

    // Claim the slot before enqueueing. Every `next dev` on the shared
    // database runs its own scheduler, so the claim is conditional: only one
    // caller's write lands, and a second tick or process cannot double up.
    // The slot, not the tick, is recorded: a late-evening slot ticked after
    // midnight must still count for its own day (see dueSlot).
    if (!(await claimScheduleSlot(db, sched, due.slot))) return

    let goalIds: string[]
    try {
      goalIds = await scheduledGoalIds(sched, due.weekday)
      if (goalIds.length > 0) {
        await enqueueRun({
          accountId: sched.accountId,
          goalIds,
          trigger: 'schedule',
          channel: scheduledChannel(sched, due.weekday)
        })
      }
    } catch (err) {
      // The slot goes back, so the next tick retries until the grace period
      // ends. A run already in progress is expected, not a failure.
      await releaseScheduleSlot(db, sched, due.slot)
      if (err instanceof RunInProgressError) {
        console.warn(
          `Delayed the scheduled run for account ${sched.accountId}: one is already in progress.`
        )
        return
      }
      console.error(
        `Failed to enqueue scheduled run for account ${sched.accountId}:`,
        err
      )
      await recordScheduleOutcome(
        db,
        sched.id,
        'The last scheduled run could not be started. It will try again shortly.'
      )
      return
    }

    // From here the run is queued (or deliberately skipped), so a failure
    // below must not give the slot back: the next tick would queue it again.
    if (goalIds.length === 0) {
      // Not worth retrying: it stays so until the user picks a goal.
      const channel = scheduledChannel(sched, due.weekday)
      const message = channel
        ? `No goals to write for on ${WEEKDAY_NAMES[due.weekday]}: pick at least one active goal for ${PLATFORMS[channel].label} that day.`
        : `No goals to write for on ${WEEKDAY_NAMES[due.weekday]}: pick at least one active goal for that day.`
      console.warn(
        `Skipped the scheduled run for account ${sched.accountId}: ${message}`
      )
      await recordScheduleOutcome(db, sched.id, message)
      return
    }
    console.info(
      `Queued the scheduled run for account ${sched.accountId} (${WEEKDAY_NAMES[due.weekday]} ${due.slot.toISOString()}).`
    )
    await recordScheduleOutcome(db, sched.id, null)
  } catch (err) {
    // One schedule's failure must not stop the others.
    console.error(`Scheduler failed for account ${sched.accountId}:`, err)
  }
}

/** Every enabled schedule whose slot is due. */
export async function runDueSchedules(now = new Date()) {
  for (const sched of await findRunnableSchedules(db)) {
    await runScheduleIfDue(sched, now)
  }
}

export function startScheduler() {
  if (globalThis.__schedulerRunning) return
  globalThis.__schedulerRunning = true

  // Every 5 minutes: a slot is due for two hours after its time (see
  // dueSlot), so a run that could not start is retried on a later tick.
  cron.schedule(
    '*/5 * * * *',
    async () => {
      try {
        await runDueSchedules()
      } catch (err) {
        console.error('Scheduler tick error:', err)
      }
    },
    // node-cron drops a tick whose timer fires over a second late, as it does
    // while a run's work holds the event loop. A late tick is still right to
    // run: dueSlot decides from the time it actually runs.
    { missedExecutionTolerance: 60_000 }
  )

  // Every minute: the inbox, when its interval passed or someone pressed
  // Refresh, then extraction of what arrived. Not awaited: a pass can
  // outlast the tick (see mail-sync and mail-extraction).
  cron.schedule(
    '* * * * *',
    () => {
      void runInboxSync().then(runMailExtraction)
    },
    { missedExecutionTolerance: 60_000 }
  )

  // Every minute: posts scheduled (or auto-published) to their platform that
  // are due, and videos not yet recorded.
  cron.schedule(
    '* * * * *',
    () => {
      void runPublishing()
      void runVideoFinishing()
    },
    { missedExecutionTolerance: 60_000 }
  )
  // Every minute: the knowledge base's websites, when a refresh is due or
  // someone pressed Refresh (src/lib/knowledge/refresh/pass.ts). Not awaited:
  // a pass can outlast the tick, and its own guard skips overlapping ones.
  cron.schedule(
    '* * * * *',
    () => {
      void runKnowledgeJobs()
    },
    { missedExecutionTolerance: 60_000 }
  )
  // Every 10 minutes: what the authors' edits, rewrite requests and verdicts
  // taught (src/lib/learning/pass.ts). Reading feedback is free; a model is
  // called only for identities with enough new feedback waiting.
  cron.schedule(
    '*/10 * * * *',
    () => {
      void runLearningPass()
    },
    { missedExecutionTolerance: 60_000 }
  )
  // Every hour, at :23: published posts' results read from Buffer, and what
  // they teach (src/lib/performance/pass.ts). Buffer reads networks once a
  // day; each post is read at most once every 20 hours.
  cron.schedule(
    '23 * * * *',
    () => {
      void runPerformancePass()
    },
    { missedExecutionTolerance: 60_000 }
  )
  // Every 15 minutes: competitor research that is due (src/jobs/competitors.ts).
  // Only identities with Competitor Intelligence on and competitors added
  // are read; a refresh is due every week or few, so most ticks do nothing.
  cron.schedule(
    '*/15 * * * *',
    () => {
      void runCompetitorJobs()
    },
    { missedExecutionTolerance: 60_000 }
  )
  console.info(
    'Scheduler started: checking schedules every 5 minutes, learning every 10, competitor research every 15, post results hourly, and the inbox, publishing and knowledge base every minute.'
  )
}
