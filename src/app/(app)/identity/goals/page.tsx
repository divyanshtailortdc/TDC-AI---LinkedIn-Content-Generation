import type { Metadata } from 'next'
import { SetupShell } from '@/components/account-setup/setup-shell'
import { db } from '@/db'
import { goalsTable, ideasTable, postDraftsTable } from '@/db/schema'
import { loadChannels } from '@/lib/channels'
import { styleOf } from '@/lib/formats'
import { requireIdentity } from '@/lib/identity'
import { loadRunPicker } from '@/lib/run-picker'
import { desc, eq, sql } from 'drizzle-orm'
import { GoalsClient } from './goals-client'

export const metadata: Metadata = { title: 'Goals · Account Setup' }

export const dynamic = 'force-dynamic'

/** The Goals step of account setup, after Knowledge. */
export default async function GoalsPage() {
  const identity = await requireIdentity()

  const [goals, usageRows, picker, channels] = await Promise.all([
    db
      .select()
      .from(goalsTable)
      .where(eq(goalsTable.accountId, identity.id))
      .orderBy(desc(goalsTable.createdAt)),
    // How much each goal has produced, so a goal that is doing nothing shows.
    // An idea counts for every goal it serves, not only its main one.
    db.execute<{ goal_id: string; ideas: number; posts: number }>(sql`
      select served.goal_id,
        count(distinct ${ideasTable.id})::int as ideas,
        count(distinct ${postDraftsTable.id})::int as posts
      from ${ideasTable}
      cross join lateral jsonb_array_elements_text(${ideasTable.goalIds}) as served(goal_id)
      left join ${postDraftsTable} on ${postDraftsTable.ideaId} = ${ideasTable.id}
      where ${ideasTable.accountId} = ${identity.id}
      group by served.goal_id
    `),
    loadRunPicker(identity.id),
    loadChannels(identity.id)
  ])
  // Which objectives are offered follows how the identity posts on the goal's
  // platforms: professional, casual or fun, or a mix.
  const platformStyles = Object.fromEntries(
    channels.platforms.map(p => [p, styleOf(channels.settings, p)])
  )

  const usage = Object.fromEntries(
    [...usageRows].map(r => [r.goal_id, { ideas: r.ideas, posts: r.posts }])
  )

  return (
    <SetupShell account={identity}>
      <GoalsClient
        accountId={identity.id}
        platforms={channels.platforms}
        platformStyles={platformStyles}
        initialGoals={goals}
        usage={usage}
        picker={picker}
      />
    </SetupShell>
  )
}
