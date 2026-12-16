import 'server-only'

import { db } from '@/db'
import { sql } from 'drizzle-orm'
import { refreshLearning } from './distill'

/**
 * One pass of learning over the identities whose posts, ideas or blogs
 * changed since their feedback was last read: read the new feedback (free),
 * and distil it when enough waits (./distill). Run by the scheduler and the
 * cron route; never by a page or the pipeline, so no one waits on it.
 */

declare global {
  var __learningPassRunning: boolean | undefined
}

/** Identities per pass; the rest are reached on the next one. */
const PER_PASS = 15

export async function runLearningPass(now = new Date()): Promise<void> {
  if (globalThis.__learningPassRunning) return
  globalThis.__learningPassRunning = true
  try {
    const rows = await db.execute<{ id: string }>(sql`
      select a.id
      from accounts a
      left join writing_profiles p on p.account_id = a.id
      where coalesce(p.enabled, true)
        and (
          exists (select 1 from post_drafts d where d.account_id = a.id
                  and d.updated_at > coalesce(p.harvested_at, '-infinity'::timestamptz))
          or exists (select 1 from ideas i where i.account_id = a.id and i.status <> 'proposed'
                  and i.updated_at > coalesce(p.harvested_at, '-infinity'::timestamptz))
          or exists (select 1 from blogs b where b.account_id = a.id
                  and b.updated_at > coalesce(p.harvested_at, '-infinity'::timestamptz))
          or exists (select 1 from learning_signals s where s.account_id = a.id and s.distilled_at is null)
        )
      order by p.harvested_at asc nulls first
      limit ${PER_PASS}
    `)
    for (const { id } of rows) {
      try {
        const { distilled } = await refreshLearning(id, { now })
        if (distilled?.error) {
          console.warn(`Learning for ${id} could not distil its feedback:`, distilled.error)
        }
      } catch (err) {
        console.error(`Learning pass failed for ${id}:`, err)
      }
    }
  } catch (err) {
    console.error('Learning pass error:', err)
  } finally {
    globalThis.__learningPassRunning = false
  }
}
