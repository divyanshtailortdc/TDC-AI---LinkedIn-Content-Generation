import { loadAllAiSkillStates } from '@/lib/ai-skills/server'
import { getIdentity } from '@/lib/identity'
import { IDENTITY_PATH } from '@/lib/identity-path'
import { initialsOf } from '@/lib/initials'
import { ArrowRight } from 'lucide-react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { AiSkillsSection } from './ai-skills'

export const metadata: Metadata = {
  title: 'Configurations'
}

export const dynamic = 'force-dynamic'

/**
 * Settings → Configurations: the active identity's AI capabilities
 * (the identity's own Skills, Competitor Intelligence, the Content Gap
 * Finder, Trend Intelligence, Humanization). The only place they are
 * turned on or off. Learned Preferences keeps its own switch.
 */
export default async function ConfigurationsSettingsPage() {
  // Signed in is checked by getIdentity; the switches belong to the active identity.
  const identity = await getIdentity()

  if (!identity) {
    return (
      <section className="border-border bg-surface rounded-2xl border p-5 text-sm shadow-xs">
        <p className="text-foreground font-semibold">No identity yet</p>
        <p className="text-muted mt-1 text-xs">
          AI features are set per identity.{' '}
          <Link
            href={IDENTITY_PATH}
            className="text-accent font-medium hover:underline"
          >
            Create your identity
          </Link>{' '}
          first, then turn them on or off here.
        </p>
      </section>
    )
  }

  const skills = await loadAllAiSkillStates(identity.id)

  return (
    <>
      {/* Whose settings these are: each identity has its own. */}
      <section
        aria-label="Identity"
        className="border-border bg-surface flex flex-wrap items-center gap-3 rounded-2xl border p-4 shadow-xs"
      >
        <div
          aria-hidden
          className="bg-accent text-background flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-sm font-semibold"
        >
          {initialsOf(identity.name)}
        </div>
        <div className="min-w-0 flex-1">
          <p
            className="text-foreground truncate text-[15px] leading-5 font-semibold tracking-tight"
            title={identity.name}
          >
            {identity.name}
          </p>
          <p className="text-muted mt-0.5 text-xs">
            <span className="capitalize">{identity.accountType}</span> · Settings
            for this identity only
          </p>
        </div>
        <Link
          href={IDENTITY_PATH}
          className="text-accent inline-flex shrink-0 items-center gap-1 text-xs font-medium hover:underline"
        >
          Identity setup
          <ArrowRight className="h-3 w-3" />
        </Link>
      </section>
      <AiSkillsSection
        initialStates={skills.states}
        initialRefreshDays={skills.competitorRefreshDays}
      />
    </>
  )
}
