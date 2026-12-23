import type { Metadata } from 'next'
import { SetupShell } from '@/components/account-setup/setup-shell'
import { db } from '@/db'
import { audiencesTable, preferencesTable } from '@/db/schema'
import { resolveChannels } from '@/lib/formats'
import { requireIdentity } from '@/lib/identity'
import { loadAiSkills } from '@/lib/ai-skills/server'
import { CONFIGURATIONS_SETTINGS_PATH } from '@/lib/settings-path'
import {
  SKILL_TEMPLATES,
  skillProfileOf,
  templateSkills,
  templateSuggestion
} from '@/lib/skill-library'
import { listSkills } from '@/lib/skill-library/server'
import { eq } from 'drizzle-orm'
import { redirect } from 'next/navigation'
import { SkillsClient, type TemplateView } from './skills-client'

export const metadata: Metadata = { title: 'Skills · Account Setup' }

export const dynamic = 'force-dynamic'

export default async function SkillsPage() {
  const account = await requireIdentity()
  // Skills turned off in Settings → Configurations: the step is hidden, and
  // its address leads to the switch. The skills themselves are kept.
  if (!(await loadAiSkills(account.id)).custom_skills.enabled) {
    redirect(CONFIGURATIONS_SETTINGS_PATH)
  }
  const [skills, preferences, audiences] = await Promise.all([
    listSkills(account.id),
    db.query.preferencesTable.findFirst({
      columns: { enabledFormats: true, channelSettings: true },
      where: eq(preferencesTable.accountId, account.id)
    }),
    db.query.audiencesTable.findMany({
      where: eq(audiencesTable.accountId, account.id)
    })
  ])

  // Templates are only suggested from what the identity says about itself;
  // none is used until it is added.
  const channels = resolveChannels(preferences)
  const profile = skillProfileOf({
    account,
    audiences,
    channelAudiences: Object.values(channels.settings).map(note => note?.audience)
  })
  const templates: TemplateView[] = SKILL_TEMPLATES.map(template => ({
    slug: template.slug,
    name: template.name,
    description: template.description,
    skills: templateSkills(template).map(s => ({
      name: s.name,
      instructions: s.instructions,
      contentTypes: s.contentTypes
    })),
    suggestion: templateSuggestion(template, profile)
  })).sort((a, b) => Number(Boolean(b.suggestion)) - Number(Boolean(a.suggestion)))

  return (
    <SetupShell account={account}>
      <SkillsClient initialSkills={skills} templates={templates} />
    </SetupShell>
  )
}
