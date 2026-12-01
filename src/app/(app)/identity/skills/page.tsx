import { SetupShell } from '@/components/account-setup/setup-shell'
import { db } from '@/db'
import { audiencesTable, preferencesTable } from '@/db/schema'
import { resolveChannels } from '@/lib/formats'
import { requireIdentity } from '@/lib/identity'
import {
  cleanDisabledSkills,
  cleanIdentitySkills,
  matchSharedSkill,
  resolveSkills,
  SHARED_SKILLS,
  SKILL_BUDGET,
  skillProfileOf,
  WRITING_CONTENT_TYPES
} from '@/lib/skill-library'
import { eq } from 'drizzle-orm'
import { SkillsClient, type SharedSkillView } from './skills-client'

export const dynamic = 'force-dynamic'

export default async function SkillsPage() {
  const account = await requireIdentity()
  const [preferences, audiences] = await Promise.all([
    db.query.preferencesTable.findFirst({
      columns: {
        enabledFormats: true,
        channelSettings: true,
        identitySkills: true,
        disabledSkills: true
      },
      where: eq(preferencesTable.accountId, account.id)
    }),
    db.query.audiencesTable.findMany({
      where: eq(audiencesTable.accountId, account.id)
    })
  ])

  // Matched exactly as generation matches them (loadGenerationContext).
  const channels = resolveChannels(preferences)
  const profile = skillProfileOf({
    account,
    audiences,
    channelAudiences: Object.values(channels.settings).map(note => note?.audience)
  })
  const identitySkills = cleanIdentitySkills(preferences?.identitySkills)
  const disabled = new Set(cleanDisabledSkills(preferences?.disabledSkills))

  const shared: SharedSkillView[] = SHARED_SKILLS.map(skill => {
    const match = matchSharedSkill(skill, profile)
    return {
      slug: skill.slug,
      name: skill.name,
      description: skill.description,
      instructions: skill.instructions,
      imageInstructions: skill.imageInstructions ?? null,
      applies: match.applies,
      reasons: match.reasons,
      enabled: !disabled.has(skill.slug),
      matchedOn: [
        ...(skill.when.industries?.length
          ? [`industry: ${skill.when.industries.slice(0, 6).join(', ')}…`]
          : []),
        ...(skill.when.audiences?.length
          ? [`audience: ${skill.when.audiences.slice(0, 6).join(', ')}…`]
          : [])
      ].join('; ')
    }
  })

  // Whether everything that applies to a written post is more than one
  // prompt carries: the page then says what is left out first.
  const writing = resolveSkills({
    profile,
    identitySkills,
    disabledShared: [...disabled]
  }).filter(s => s.contentTypes.some(t => WRITING_CONTENT_TYPES.includes(t)))
  const writingChars = writing.reduce(
    (sum, s) => sum + s.name.length + s.instructions.length,
    0
  )

  return (
    <SetupShell account={account}>
      <SkillsClient
        accountId={account.id}
        initialSkills={identitySkills}
        shared={shared}
        overBudget={
          writingChars > SKILL_BUDGET.chars || writing.length > SKILL_BUDGET.skills
        }
      />
    </SetupShell>
  )
}
