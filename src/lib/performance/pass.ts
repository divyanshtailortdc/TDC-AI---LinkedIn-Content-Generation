import 'server-only'

import { db } from '@/db'
import { publishDeps } from '@/lib/publishing/config'
import { collectPostMetrics } from '@/lib/publishing/metrics-sync'
import { sql } from 'drizzle-orm'
import { learnFromPerformance } from './learn'
import { runSearchConsolePass } from '@/lib/search-console/sync'
import { runWeeklyDigestPass } from './weekly-digest'

/**
 * One pass of post performance: read published posts' results from Buffer
 * (src/lib/publishing/metrics-sync.ts), then learn again for identities
 * whose results changed since they last learned, or who last learned over a
 * day ago (a post's results settle two days after it goes out, with no new
 * numbers to say so), read blogs' Google search results for identities with
 * Search Console connected (daily, src/lib/search-console/sync.ts), and send
 * the weekly results email on Monday mornings (./weekly-digest.ts). Run hourly by the scheduler and the cron route; never
 * by a page, so no one waits on it.
 */

declare global {
  var __performancePassRunning: boolean | undefined
}

/** Posts read from Buffer per pass; the rest wait for the next. */
const READS_PER_PASS = 40
/** Identities learned for per pass. */
const LEARN_PER_PASS = 10

export async function runPerformancePass(now = new Date()): Promise<void> {
  if (globalThis.__performancePassRunning) return
  globalThis.__performancePassRunning = true
  try {
    const deps = publishDeps()
    if (deps) {
      try {
        const read = await collectPostMetrics(deps, { limit: READS_PER_PASS, now })
        if (read.checked > 0) console.info('Post results pass:', { ...read, accountIds: read.accountIds.length })
      } catch (err) {
        console.error('Reading post results failed:', err)
      }
    }

    const rows = await db.execute<{ id: string }>(sql`
      select m.account_id as id
      from post_metrics m
      left join (
        select account_id, max(updated_at) as learned
        from performance_insights
        group by account_id
      ) p on p.account_id = m.account_id
      where m.draft_id is not null
      group by m.account_id, p.learned
      having max(m.updated_at) > coalesce(p.learned, '-infinity'::timestamptz)
          or coalesce(p.learned, '-infinity'::timestamptz) < ${new Date(now.getTime() - 24 * 3_600_000).toISOString()}::timestamptz
      order by p.learned asc nulls first
      limit ${LEARN_PER_PASS}
    `)
    for (const { id } of rows) {
      try {
        const results = await learnFromPerformance(id, { now })
        for (const r of results) {
          if (r.error) console.warn(`Performance learning for ${id} (${r.platform}) failed:`, r.error)
        }
      } catch (err) {
        console.error(`Performance learning failed for ${id}:`, err)
      }
    }

    // The weekly results email, on Monday mornings, after the lessons above.
    // Blog search results, before the weekly email that reports them.
    try {
      const search = await runSearchConsolePass(now)
      if (search.synced + search.failed > 0) console.info('Search Console:', search)
    } catch (err) {
      console.error('Search Console pass failed:', err)
    }
    try {
      const weekly = await runWeeklyDigestPass(now)
      if (weekly.sent + weekly.failed > 0) console.info('Weekly results email:', weekly)
    } catch (err) {
      console.error('Weekly results email pass failed:', err)
    }
  } catch (err) {
    console.error('Performance pass error:', err)
  } finally {
    globalThis.__performancePassRunning = false
  }
}
