import { SetupShell } from '@/components/account-setup/setup-shell'
import { loadCompetitorPageData } from '@/lib/competitors/views'
import { requireIdentity } from '@/lib/identity'
import { CONFIGURATIONS_SETTINGS_PATH } from '@/lib/settings-path'
import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { CompetitorsClient } from './competitors-client'

export const metadata: Metadata = { title: 'Competitors · Account Setup' }

export const dynamic = 'force-dynamic'

/**
 * Optional setup step: the competitors this identity researches with
 * Competitor Intelligence. Changes save on the spot, so the step has no
 * header Save, and skipping it leaves everything as it was. Only there
 * while Competitor Intelligence is on (Settings → Configurations).
 */
export default async function CompetitorsPage() {
  const account = await requireIdentity()
  const data = await loadCompetitorPageData(account.id)
  // Turned off: the step is hidden, and its address leads to the switch.
  if (!data.skills.competitor_intelligence.enabled) {
    redirect(CONFIGURATIONS_SETTINGS_PATH)
  }
  return (
    <SetupShell account={account}>
      <CompetitorsClient
        initialCompetitors={data.competitors}
        initialResearch={data.research}
        initialBrief={data.brief}
        initialEnabled={data.skills.competitor_intelligence.enabled}
        refreshDays={data.skills.competitor_intelligence.refreshDays}
      />
    </SetupShell>
  )
}
