'use client'

import {
  AI_SKILL_IDS,
  AI_SKILLS,
  type AiSkillId
} from '@/lib/ai-skills/registry'
import { createContext, useContext, type ReactNode } from 'react'

/**
 * The active identity's AI capability switches (Settings → Configurations),
 * for client components that show or hide what a capability adds: the
 * Competitors setup step, opportunity chips, the Learned Preferences link.
 * The (app) layout provides them; elsewhere the defaults apply.
 */

export type AiSkillStates = Record<AiSkillId, boolean>

export const DEFAULT_AI_SKILL_STATES = Object.fromEntries(
  AI_SKILL_IDS.map(id => [id, AI_SKILLS[id].defaultEnabled])
) as AiSkillStates

const AiSkillsContext = createContext<AiSkillStates>(DEFAULT_AI_SKILL_STATES)

export function AiSkillsProvider({
  states,
  children
}: {
  states: AiSkillStates
  children: ReactNode
}) {
  return (
    <AiSkillsContext.Provider value={states}>
      {children}
    </AiSkillsContext.Provider>
  )
}

export function useAiSkillStates(): AiSkillStates {
  return useContext(AiSkillsContext)
}

/** Whether one capability is on for the active identity. */
export function useAiSkillOn(id: AiSkillId): boolean {
  return useContext(AiSkillsContext)[id]
}
