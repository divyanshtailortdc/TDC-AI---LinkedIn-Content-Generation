import 'server-only'

import { db } from '@/db'
import type { CompetitorInsightRow, CompetitorRow } from '@/db/schema'
import type { ResolvedAiSkills } from '@/lib/ai-skills/registry'
import { loadAiSkills } from '@/lib/ai-skills/server'
import {
  competitorResearchStatus,
  computeCompetitorsHash,
  isRunning
} from './cache'
import type { CompetitorIntel } from './render'
import { getCompetitorInsightsRow, listCompetitors } from './store'
import type {
  CompetitorIntelligenceBrief,
  CompetitorResearchView,
  CompetitorView
} from './types'

/** Competitors and research state, as the setup page and its polling show them. */

export function toCompetitorViews(
  competitors: CompetitorRow[],
  row: CompetitorInsightRow | null
): CompetitorView[] {
  const brief = row
    ? { competitorIds: row.competitorIds, fetchedAt: row.fetchedAt }
    : null
  return competitors.map(c => ({
    id: c.id,
    name: c.name,
    websiteUrl: c.websiteUrl,
    profiles: c.profiles,
    notes: c.notes,
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
    researchStatus: competitorResearchStatus(c, brief),
    researchedAt:
      row?.fetchedAt && row.competitorIds.includes(c.id)
        ? row.fetchedAt.toISOString()
        : null,
    coverage: row?.coverage.find(cov => cov.competitorId === c.id) ?? null
  }))
}

export function toResearchView(
  competitors: CompetitorRow[],
  row: CompetitorInsightRow | null,
  now: Date = new Date()
): CompetitorResearchView {
  const running = isRunning(row, now)
  return {
    // A claim past its stale limit is shown as interrupted, not running forever.
    status: row
      ? row.status === 'refreshing' && !running
        ? 'failed'
        : row.status
      : 'idle',
    startedAt: running ? (row?.startedAt?.toISOString() ?? null) : null,
    fetchedAt: row?.fetchedAt?.toISOString() ?? null,
    expiresAt: row?.expiresAt?.toISOString() ?? null,
    error:
      row?.status === 'refreshing' && !running
        ? 'The last refresh was interrupted. It will be retried.'
        : (row?.error ?? null),
    attempts: row?.attempts ?? 0,
    queued: Boolean(
      !running &&
      row?.requestedAt &&
      (!row.startedAt || row.requestedAt > row.startedAt)
    ),
    outOfDate: Boolean(
      row?.brief &&
      competitors.length > 0 &&
      row.competitorsHash !== computeCompetitorsHash(competitors)
    ),
    hasBrief: Boolean(row?.brief),
    counts: row?.counts ?? {}
  }
}

export async function loadCompetitorPageData(accountId: string): Promise<{
  competitors: CompetitorView[]
  research: CompetitorResearchView
  /** The last brief, shown on the page even while the capability is off. */
  brief: CompetitorIntelligenceBrief | null
  skills: ResolvedAiSkills
}> {
  const [competitors, row, skills] = await Promise.all([
    listCompetitors(db, accountId),
    getCompetitorInsightsRow(db, accountId),
    loadAiSkills(accountId)
  ])
  return {
    competitors: toCompetitorViews(competitors, row),
    research: toResearchView(competitors, row),
    brief: row?.brief ?? null,
    skills
  }
}

/**
 * What generation may use: the last brief, only while Competitor
 * Intelligence is on. Null when it is off, never researched, or unreadable,
 * so prompts read exactly as they did without it. Never starts research.
 */
export async function loadCompetitorIntel(
  accountId: string,
  skills?: Pick<ResolvedAiSkills, 'competitor_intelligence'>
): Promise<CompetitorIntel | null> {
  try {
    const resolved = skills ?? (await loadAiSkills(accountId))
    if (!resolved.competitor_intelligence.enabled) return null
    const row = await getCompetitorInsightsRow(db, accountId)
    if (!row?.brief || !row.fetchedAt) return null
    return {
      brief: row.brief,
      coverage: row.coverage,
      fetchedAt: row.fetchedAt.toISOString()
    }
  } catch (err) {
    console.warn(
      `Could not load competitor intelligence for ${accountId}:`,
      err
    )
    return null
  }
}
