import { measureHookDiversity } from '@/lib/linkedin-hooks/formulas'
import type { LinkedInResearchBrief } from '@/lib/linkedin-insights/types'
import type { LinkedInIdeaItem } from './schema'

/**
 * Deterministic guard for Phase 3 LinkedIn-only ideation:
 * - Removes repeated topics (vs recent topics and within the same batch).
 * - Validates supportingEvidence sourceUrls against provided research & KB refs.
 * - Downgrades unsupported verified_fact claims to observation/assumption.
 * - Flags fabricated personal-story wording when needsPersonalInput is false.
 * - Measures content-style and hook-formula diversity across kept ideas.
 */

const normalize = (value: string): string =>
  value.toLowerCase().replace(/[^\p{L}\p{N}\s]+/gu, ' ').replace(/\s+/g, ' ').trim()

const tokens = (value: string): Set<string> =>
  new Set(normalize(value).split(' ').filter(w => w.length > 2))

function overlap(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0
  let shared = 0
  for (const w of a) if (b.has(w)) shared++
  return shared / (a.size + b.size - shared)
}

const GENERIC_PATTERNS = [
  /^(?:why|how)\s+ai\s+matters$/i,
  /^the future of\s+\w+$/i,
  /^tips for\s+\w+$/i,
  /^thoughts on\s+\w+$/i
]

const FABRICATED_PERSONAL_MARKER =
  /\b(?:last week a client cried|yesterday my ceo|a stranger in the coffee shop|i remember when i lost \$?\d)/i

export interface GuardLinkedInIdeasOptions {
  recentTopics: string[]
  allowedSourceUrls: Set<string>
  verifiedSourceUrls: Set<string>
  researchBrief?: LinkedInResearchBrief | null
  allowedGoalTitles: Set<string>
}

export interface GuardedLinkedInIdeasResult {
  ideas: LinkedInIdeaItem[]
  droppedRepeated: number
  droppedGeneric: number
  droppedInvalidUrls: number
  downgradedEvidence: number
  flaggedForPersonalInput: number
  styleDiversityRatio: number
  hookDiversityRatio: number
}

const STAT_REGEX = /\b\d+(?:\.\d+)?%|\$\d[\d,.]*[kmb]?|\b\d{2,},\d{3}\b/gi

function collectKnownStats(
  researchBrief: LinkedInResearchBrief | null | undefined,
  extraCorpusTexts: string[] = []
): Set<string> {
  const textParts = [...extraCorpusTexts]
  if (researchBrief) {
    textParts.push(researchBrief.summary)
    for (const list of [
      researchBrief.industryTrends,
      researchBrief.emergingTopics,
      researchBrief.customerProblems,
      researchBrief.marketDevelopments
    ]) {
      for (const item of list) {
        textParts.push(item.statement, item.whyItMattersNow, item.excerpt ?? '')
      }
    }
  }
  const matches = textParts.join(' ').match(STAT_REGEX) ?? []
  return new Set(matches.map(m => m.toLowerCase()))
}

export function guardLinkedInIdeas(
  proposed: LinkedInIdeaItem[],
  options: GuardLinkedInIdeasOptions & { knownCorpusTexts?: string[] }
): GuardedLinkedInIdeasResult {
  const seenNorm = new Set(options.recentTopics.map(normalize).filter(Boolean))
  const seenToks = options.recentTopics.map(tokens).filter(s => s.size > 0)
  const knownStats = collectKnownStats(
    options.researchBrief,
    options.knownCorpusTexts
  )

  const kept: LinkedInIdeaItem[] = []
  let droppedRepeated = 0
  let droppedGeneric = 0
  let droppedInvalidUrls = 0
  let downgradedEvidence = 0
  let flaggedForPersonalInput = 0

  for (const raw of proposed) {
    const topic = raw.topic.trim()
    if (!topic) continue

    if (GENERIC_PATTERNS.some(p => p.test(topic))) {
      droppedGeneric++
      continue
    }

    const norm = normalize(topic)
    const toks = tokens(topic)
    if (seenNorm.has(norm) || seenToks.some(prev => overlap(prev, toks) >= 0.6)) {
      droppedRepeated++
      continue
    }

    const evidence = raw.supportingEvidence.map(ev => {
      let url = ev.sourceUrl.trim()
      if (url && !options.allowedSourceUrls.has(url)) {
        url = ''
        droppedInvalidUrls++
      }
      let classification = ev.classification
      if (classification === 'verified_fact' && (!url || !options.verifiedSourceUrls.has(url))) {
        classification = url ? 'observation' : 'assumption'
        downgradedEvidence++
      }
      const statsInClaim = ev.claim.match(STAT_REGEX) ?? []
      if (
        statsInClaim.some(stat => !knownStats.has(stat.toLowerCase())) &&
        classification === 'verified_fact'
      ) {
        classification = 'assumption'
        downgradedEvidence++
      }
      return { ...ev, sourceUrl: url, classification }
    })

    // Reject fabricated personal story cues by flagging for human input.
    const combinedText = `${raw.topic} ${raw.angle} ${raw.storySpine.moment}`
    let needsPersonalInput = raw.needsPersonalInput
    if (!needsPersonalInput && FABRICATED_PERSONAL_MARKER.test(combinedText)) {
      needsPersonalInput = true
      flaggedForPersonalInput++
    }

    seenNorm.add(norm)
    seenToks.push(toks)
    kept.push({
      ...raw,
      topic,
      supportingEvidence: evidence,
      needsPersonalInput,
      relatedGoal:
        options.allowedGoalTitles.size === 0 || options.allowedGoalTitles.has(raw.relatedGoal)
          ? raw.relatedGoal
          : [...options.allowedGoalTitles][0]!
    })
  }

  const uniqueStyles = new Set(kept.map(i => i.contentStyle)).size
  const styleDiversityRatio =
    kept.length > 0 ? Number((uniqueStyles / kept.length).toFixed(2)) : 1
  const hookDiv = measureHookDiversity(kept.map(i => i.suggestedHookFormula))

  return {
    ideas: kept,
    droppedRepeated,
    droppedGeneric,
    droppedInvalidUrls,
    downgradedEvidence,
    flaggedForPersonalInput,
    styleDiversityRatio,
    hookDiversityRatio: hookDiv.diversityRatio
  }
}
