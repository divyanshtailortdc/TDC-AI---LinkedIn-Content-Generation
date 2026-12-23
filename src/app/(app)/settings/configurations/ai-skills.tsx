'use client'

import { showToast } from '@/components/toast-notification'
import { Select } from '@/components/ui/field'
import { Switch } from '@/components/ui/switch'
import {
  AI_SKILL_IDS,
  AI_SKILLS,
  COMPETITOR_REFRESH_DAY_OPTIONS,
  type AiSkillId
} from '@/lib/ai-skills/registry'
import { IDENTITY_PATH } from '@/lib/identity-path'
import { PLATFORMS, type PlatformId } from '@/lib/platforms'
import { ArrowRight, Cpu } from 'lucide-react'
import Link from 'next/link'
import { useState } from 'react'
import {
  setAiSkillAction,
  setCompetitorRefreshDaysAction
} from './ai-skills-actions'

/** Where a capability has more settings of its own. */
const MORE: Partial<Record<AiSkillId, { href: string; label: string }>> = {
  custom_skills: { href: `${IDENTITY_PATH}/skills`, label: 'Manage skills' },
  competitor_intelligence: {
    href: `${IDENTITY_PATH}/competitors`,
    label: 'Manage competitors'
  }
}

/**
 * Settings → Configurations: one switch per built-in capability,
 * for this identity. Each saves on its own as soon as it is flipped, and only
 * changes that capability.
 */
export function AiSkillsSection({
  initialStates,
  initialRefreshDays
}: {
  initialStates: Record<AiSkillId, boolean>
  initialRefreshDays: number
}) {
  const [states, setStates] = useState(initialStates)
  const [refreshDays, setRefreshDays] = useState(initialRefreshDays)
  const [saving, setSaving] = useState<string | null>(null)

  const toggle = async (id: AiSkillId, enabled: boolean) => {
    setSaving(id)
    // Shown at once; put back if the save fails.
    setStates(prev => ({ ...prev, [id]: enabled }))
    try {
      const result = await setAiSkillAction(id, enabled)
      if (!result.success) {
        setStates(prev => ({ ...prev, [id]: !enabled }))
        showToast({
          type: 'error',
          title: 'Setting not saved',
          message: result.error
        })
        return
      }
      setStates(result.states)
      setRefreshDays(result.competitorRefreshDays)
      showToast({
        type: 'success',
        title: `${AI_SKILLS[id].name} ${enabled ? 'on' : 'off'}`,
        message: enabled ? AI_SKILLS[id].whenOn : AI_SKILLS[id].whenOff
      })
    } finally {
      setSaving(null)
    }
  }

  const changeRefreshDays = async (days: number) => {
    const before = refreshDays
    setSaving('refresh-days')
    setRefreshDays(days)
    try {
      const result = await setCompetitorRefreshDaysAction(days)
      if (!result.success) {
        setRefreshDays(before)
        showToast({
          type: 'error',
          title: 'Setting not saved',
          message: result.error
        })
        return
      }
      setRefreshDays(result.competitorRefreshDays)
    } finally {
      setSaving(null)
    }
  }

  return (
    <section
      aria-labelledby="ai-skills-heading"
      className="border-border bg-surface rounded-2xl border p-5 shadow-xs"
    >
      <h2
        id="ai-skills-heading"
        className="text-foreground flex items-center gap-2.5 text-base font-semibold"
      >
        <span className="bg-accent/10 rounded-lg p-1.5">
          <Cpu className="text-accent h-4 w-4" />
        </span>
        AI features
      </h2>
      <p className="text-muted mt-0.5 text-xs">
        Turn on only what you use. Saved at once.
      </p>

      <ul className="divide-border border-border mt-4 divide-y rounded-xl border">
        {AI_SKILL_IDS.map(id => {
          const skill = AI_SKILLS[id]
          const on = states[id]
          const more = MORE[id]
          const refresh = id === 'competitor_intelligence'
          return (
            <li
              key={id}
              className="flex items-center justify-between gap-4 px-4 py-3"
            >
              <div className="min-w-0 flex-1">
                <p className="text-foreground flex flex-wrap items-center gap-2 text-sm font-medium">
                  {skill.name}
                  {skill.platforms.length > 0 && (
                    <span className="text-muted bg-surface-hover rounded px-1.5 py-px text-[10px] font-medium">
                      {skill.platforms
                        .map(p => PLATFORMS[p as PlatformId]?.name ?? p)
                        .join(', ')}
                    </span>
                  )}
                </p>
                <p className="text-muted mt-0.5 text-xs">{skill.description}</p>
                {on && (refresh || more) && (
                  <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                    {refresh && (
                      <span className="text-muted flex items-center gap-1.5">
                        Refresh every
                        <Select
                          aria-label="Refresh research every"
                          wrapperClassName="w-24"
                          className="h-7 py-0 text-xs"
                          value={String(refreshDays)}
                          disabled={saving !== null}
                          onChange={e =>
                            changeRefreshDays(Number(e.target.value))
                          }
                        >
                          {COMPETITOR_REFRESH_DAY_OPTIONS.map(d => (
                            <option key={d} value={d}>
                              {d} days
                            </option>
                          ))}
                        </Select>
                      </span>
                    )}
                    {more && (
                      <Link
                        href={more.href}
                        className="text-accent inline-flex items-center gap-1 font-medium hover:underline"
                      >
                        {more.label}
                        <ArrowRight className="h-3 w-3" />
                      </Link>
                    )}
                  </div>
                )}
              </div>
              <Switch
                checked={on}
                label={skill.name}
                disabled={saving !== null}
                onChange={next => toggle(id, next)}
              />
            </li>
          )
        })}
      </ul>
    </section>
  )
}
