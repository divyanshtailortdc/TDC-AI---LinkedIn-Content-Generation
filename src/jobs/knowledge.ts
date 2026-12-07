import { after } from 'next/server'
import { env } from '~/env'
import { runKnowledgePass } from '~/lib/knowledge/refresh/pass'
import { tidyKnowledge } from '~/lib/knowledge/tidy'
import { runsJobsHere } from './role'

declare global {
  var __knowledgePassRunning: boolean | undefined
  var __knowledgeTidiedAt: number | undefined
}

const TIDY_EVERY_MS = 24 * 3_600_000

/**
 * One knowledge pass (src/lib/knowledge/refresh/pass.ts): discovers websites
 * due for a refresh, reads their due pages, finishes crawls and embeds what
 * waited. The scheduler's tick, /api/cron/jobs and a manual refresh call
 * this. A call while this process already runs a pass returns at once;
 * other processes are kept apart by the claims on each source and page. It
 * never takes a run slot. KNOWLEDGE_CRAWL=off stops it. Once a day it also
 * tidies the knowledge base (src/lib/knowledge/tidy.ts).
 */
export async function runKnowledgeJobs() {
  if (env.KNOWLEDGE_CRAWL === 'off') return
  if (globalThis.__knowledgePassRunning) return
  globalThis.__knowledgePassRunning = true
  try {
    const { discovered, pages, finished, embedded } = await runKnowledgePass()
    if (discovered + pages + finished + embedded > 0) {
      console.info(
        `Knowledge pass: ${discovered} source(s) discovered, ${pages} page(s) read, ${finished} crawl(s) finished, ${embedded} chunk(s) embedded.`
      )
    }
    await tidyOncePerDay()
  } catch (err) {
    console.error('Knowledge pass crashed:', err)
  } finally {
    globalThis.__knowledgePassRunning = false
  }
}

async function tidyOncePerDay() {
  const last = globalThis.__knowledgeTidiedAt ?? 0
  if (Date.now() - last < TIDY_EVERY_MS) return
  globalThis.__knowledgeTidiedAt = Date.now()
  try {
    const { tombstones, crawls, sources } = await tidyKnowledge()
    if (tombstones + crawls + sources > 0) {
      console.info(
        `Knowledge upkeep: ${tombstones} removed page(s), ${crawls} old crawl record(s) and ${sources} empty source(s) deleted.`
      )
    }
  } catch (err) {
    console.error('Knowledge upkeep failed:', err)
  }
}

/**
 * Starts a pass once the response is sent, for a refresh or a new source:
 * on a process that runs jobs it begins at once instead of at the next tick
 * (and on Vercel, where nothing ticks, it is what starts it). A web-only
 * process leaves it to the worker, which picks it up within a minute.
 */
export function startKnowledgePassAfterResponse() {
  if (!runsJobsHere() || env.KNOWLEDGE_CRAWL === 'off') return
  after(() => runKnowledgeJobs())
}
