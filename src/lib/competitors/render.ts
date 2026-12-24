import { PLATFORMS, type PlatformId } from '@/lib/platforms'
import type {
  CompetitorCoverage,
  CompetitorFinding,
  CompetitorIntelligenceBrief
} from './types'

/**
 * Compact competitor blocks for prompts. Summaries only: no source text, no
 * full competitor history, so a run pays for a few hundred tokens rather
 * than the whole research. Pure.
 */

/** What a prompt needs from the competitor research. */
export interface CompetitorIntel {
  brief: CompetitorIntelligenceBrief
  coverage: CompetitorCoverage[]
  fetchedAt: string
}

const MAX_BLOCK_CHARS = 3200

const line = (f: CompetitorFinding) =>
  `- ${f.title}: ${f.detail}${f.classification === 'assumption' ? ' (inferred)' : ''}`

/** Which platforms had public competitor content, and which did not, for the platforms in scope. */
export function renderCoverageLine(
  coverage: CompetitorCoverage[],
  platforms: readonly PlatformId[]
): string {
  const parts: string[] = []
  for (const platform of platforms) {
    const searched = coverage.filter(c =>
      c.platforms.some(p => p.platform === platform)
    )
    if (searched.length === 0) continue
    const found = searched.filter(c =>
      c.platforms.some(p => p.platform === platform && p.status === 'found')
    )
    parts.push(
      `${PLATFORMS[platform].name}: ${found.length ? `public posts found for ${found.map(c => c.name).join(', ')}` : 'no public competitor posts found, so nothing is known about competitors there'}`
    )
  }
  return parts.join('; ')
}

function clip(text: string): string {
  return text.length > MAX_BLOCK_CHARS
    ? `${text.slice(0, MAX_BLOCK_CHARS - 1).trimEnd()}…`
    : text
}

/**
 * For ideation: what competitors cover, what they miss and the opportunities
 * for this account, with the rule that ideas differ from them, not follow
 * them. Empty when there is nothing usable.
 */
export function renderCompetitorIdeationBlock(
  intel: CompetitorIntel | null | undefined,
  platforms: readonly PlatformId[]
): string {
  if (!intel) return ''
  const b = intel.brief
  const covered = [
    ...b.topThemes,
    ...b.competitors.flatMap(c => c.themes)
  ].slice(0, 6)
  const overlooked = b.overlookedTopics.slice(0, 4)
  const opportunities = b.opportunities.slice(0, 5)
  if (covered.length + overlooked.length + opportunities.length === 0) return ''
  const coverage = renderCoverageLine(intel.coverage, platforms)
  const names = b.competitors.map(c => c.name).join(', ')
  const text = `
COMPETITOR LANDSCAPE (public research of ${names}, ${intel.fetchedAt.slice(0, 10)}). Background for choosing subjects and angles, never evidence: no fact, figure or claim may come from it.
${coverage ? `Where competitors were seen: ${coverage}.\n` : ''}${covered.length ? `What competitors already post about (an idea on one of these needs an angle they do not take):\n${covered.map(line).join('\n')}\n` : ''}${overlooked.length ? `What they overlook or treat thinly:\n${overlooked.map(line).join('\n')}\n` : ''}${opportunities.length ? `Openings for this account:\n${opportunities.map(o => `- ${o.opportunity}. Angle: ${o.uniqueAngle}. Unlike competitors: ${o.competitorDifferentiation}`).join('\n')}\n` : ''}Use this to make ideas different, not to follow competitors: never propose a subject only because competitors cover it, never copy or answer a competitor's post, and never name a competitor in an idea. Originality, these readers and the goals come first.
`
  return clip(text)
}

/** For the gap finder: the same research, shorter, with each competitor's themes named. */
export function renderCompetitorGapBlock(
  intel: CompetitorIntel | null | undefined
): string {
  if (!intel) return ''
  const b = intel.brief
  const perCompetitor = b.competitors
    .filter(c => c.themes.length > 0)
    .map(
      c =>
        `- ${c.name}: ${c.themes
          .slice(0, 4)
          .map(t => t.title)
          .join('; ')}`
    )
  const overlooked = b.overlookedTopics.slice(0, 4).map(line)
  const opportunities = b.opportunities
    .slice(0, 4)
    .map(o => `- ${o.opportunity}: ${o.competitorDifferentiation}`)
  if (perCompetitor.length + overlooked.length + opportunities.length === 0)
    return ''
  return clip(
    [
      `Competitor research from ${intel.fetchedAt.slice(0, 10)} (summaries of public content; not evidence for facts):`,
      perCompetitor.length
        ? `What each competitor posts about:\n${perCompetitor.join('\n')}`
        : '',
      overlooked.length ? `What they overlook:\n${overlooked.join('\n')}` : '',
      opportunities.length
        ? `Openings for this account:\n${opportunities.join('\n')}`
        : ''
    ]
      .filter(Boolean)
      .join('\n')
  )
}
