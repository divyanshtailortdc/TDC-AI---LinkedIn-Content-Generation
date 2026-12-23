import 'server-only'

import { db } from '@/db'
import { preferencesTable } from '@/db/schema'
import { eq } from 'drizzle-orm'
import {
  AI_SKILL_IDS,
  resolveAiSkills,
  withAiSkillEnabled,
  withCompetitorRefreshDays,
  type AiSkillId,
  type ResolvedAiSkills
} from './registry'

/**
 * Reads and writes the AI capability switches of one identity, saved in
 * preferences.ai_skills (see ./registry). Callers check that the identity is the
 * user's before calling.
 */

export interface AiSkillState {
  id: AiSkillId
  enabled: boolean
}

/** The identity's stored switches with defaults; the defaults when it has no preferences row. */
export async function loadAiSkills(
  accountId: string
): Promise<ResolvedAiSkills> {
  const row = await db.query.preferencesTable.findFirst({
    columns: { aiSkills: true },
    where: eq(preferencesTable.accountId, accountId)
  })
  return resolveAiSkills(row?.aiSkills)
}

/** Every capability's state. */
export async function loadAllAiSkillStates(accountId: string): Promise<{
  states: Record<AiSkillId, boolean>
  competitorRefreshDays: number
}> {
  const stored = await loadAiSkills(accountId)
  const states = Object.fromEntries(
    AI_SKILL_IDS.map(id => [id, stored[id].enabled])
  ) as Record<AiSkillId, boolean>
  return {
    states,
    competitorRefreshDays: stored.competitor_intelligence.refreshDays
  }
}

/**
 * Turns one capability on or off, leaving every other one as it was. The
 * row is locked while it is read and written, so two switches flipped at
 * once in two tabs cannot undo each other.
 */
export async function setAiSkillEnabled(
  accountId: string,
  id: AiSkillId,
  enabled: boolean
): Promise<void> {
  await db.transaction(async tx => {
    const [row] = await tx
      .select({ id: preferencesTable.id, aiSkills: preferencesTable.aiSkills })
      .from(preferencesTable)
      .where(eq(preferencesTable.accountId, accountId))
      .for('update')
    const aiSkills = withAiSkillEnabled(row?.aiSkills, id, enabled)
    if (row) {
      await tx
        .update(preferencesTable)
        .set({ aiSkills, updatedAt: new Date() })
        .where(eq(preferencesTable.id, row.id))
    } else {
      await tx.insert(preferencesTable).values({ accountId, aiSkills })
    }
  })
}

export async function setCompetitorRefreshDays(
  accountId: string,
  days: number
): Promise<void> {
  await db.transaction(async tx => {
    const [row] = await tx
      .select({ id: preferencesTable.id, aiSkills: preferencesTable.aiSkills })
      .from(preferencesTable)
      .where(eq(preferencesTable.accountId, accountId))
      .for('update')
    const aiSkills = withCompetitorRefreshDays(row?.aiSkills, days)
    if (row) {
      await tx
        .update(preferencesTable)
        .set({ aiSkills, updatedAt: new Date() })
        .where(eq(preferencesTable.id, row.id))
    } else {
      await tx.insert(preferencesTable).values({ accountId, aiSkills })
    }
  })
}
