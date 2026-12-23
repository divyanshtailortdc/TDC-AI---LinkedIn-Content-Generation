import type { CompetitorBriefOutput } from '@/lib/ai/skills/competitor-intelligence/schema'
import type {
  CompetitorFinding,
  CompetitorIntelligenceBrief,
  CompetitorOpportunity,
  CompetitorProfileBrief,
  CompetitorResearchCounts,
  CompetitorSource
} from './types'

/**
 * Checks the model's competitor brief against what was actually gathered,
 * so nothing reaches idea generation that the sources do not support:
 * - source labels the model made up are dropped;
 * - an "observation" left with no real source becomes an "assumption";
 * - a figure (a count, a percentage, an engagement number) that no source,
 *   website text or the identity's own details show is removed with the
 *   item that states it;
 * - an engagement note no source supports is dropped.
 * Pure, so tests cover it without a model.
 */

/**
 * Figures worth checking: two or more digits, or any number with a unit
 * that makes it a metric (%, k, m, million, x). Years (1900-2099) are
 * dates, not metrics, and single digits are ordinary words ("3 tips").
 */
const FIGURE_RE =
  /\d[\d,.]*\s?(?:%|percent\b|k\b|m\b|million\b|billion\b|thousand\b|x\b)|\d[\d,.]*\d/gi

/** Lowercased, without thousands separators, "percent" as "%", a unit joined to its number. */
const digitsOf = (s: string) =>
  s
    .toLowerCase()
    .replace(/(\d),(?=\d{3})/g, '$1')
    .replace(/\s*percent\b/g, '%')
    .replace(/(\d)\s+(%|k\b|m\b|x\b)/g, '$1$2')
    .replace(/\s+/g, ' ')

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export function figuresIn(text: string): string[] {
  const out: string[] = []
  for (const match of text.matchAll(FIGURE_RE)) {
    const raw = match[0].trim().replace(/[.,]$/, '')
    if (/^(19|20)\d{2}$/.test(raw)) continue
    out.push(raw)
  }
  return out
}

/** The figures in `text` that `corpus` does not contain (compared without commas or spaces). */
export function unsupportedFigures(text: string, corpus: string): string[] {
  const haystack = digitsOf(corpus)
  // Whole numbers only: "25" is not supported by "2500".
  return figuresIn(text).filter(f => {
    const needle = digitsOf(f)
    return !new RegExp(`(^|[^\\d.])${escapeRe(needle)}(?![\\d])`).test(haystack)
  })
}

/** Removes the sentences of `text` that state a figure `corpus` does not show. */
export function stripUnsupportedSentences(
  text: string,
  corpus: string
): { text: string; removed: number } {
  const sentences = text.split(/(?<=[.!?])\s+/)
  const kept = sentences.filter(s => unsupportedFigures(s, corpus).length === 0)
  return {
    text: kept.join(' ').trim(),
    removed: sentences.length - kept.length
  }
}

type RawFinding = {
  title: string
  detail: string
  evidence: 'observation' | 'assumption'
  sourceRefs: string[]
}

export interface VerifyInput {
  output: CompetitorBriefOutput
  competitors: Array<{ ref: string; id: string; name: string }>
  sources: CompetitorSource[]
  /** Website text read per competitor, which supports figures too. */
  websiteText: Record<string, string>
  /** The identity's own details (bio, offerings), which support its own figures. */
  identityText: string
  generatedAt: string
}

export function verifyCompetitorBrief(input: VerifyInput): {
  brief: CompetitorIntelligenceBrief
  counts: CompetitorResearchCounts
} {
  const byRef = new Map(input.sources.map(s => [s.ref.toUpperCase(), s]))
  const corpus = [
    ...input.sources.map(s => `${s.title} ${s.snippet}`),
    ...Object.values(input.websiteText),
    input.identityText
  ].join('\n')
  const counts = {
    droppedSourceRefs: 0,
    downgradedToAssumption: 0,
    droppedUnsupportedFigures: 0
  }

  const urlsFor = (refs: string[]): string[] => {
    const urls: string[] = []
    for (const ref of refs) {
      const source = byRef.get(ref.trim().toUpperCase())
      if (!source) {
        counts.droppedSourceRefs++
        continue
      }
      if (!urls.includes(source.url)) urls.push(source.url)
    }
    return urls
  }

  const finding = (raw: RawFinding): CompetitorFinding | null => {
    if (!raw.title?.trim() && !raw.detail?.trim()) return null
    if (unsupportedFigures(`${raw.title} ${raw.detail}`, corpus).length > 0) {
      counts.droppedUnsupportedFigures++
      return null
    }
    const sourceUrls = urlsFor(raw.sourceRefs ?? [])
    if (raw.evidence === 'observation' && sourceUrls.length === 0) {
      counts.downgradedToAssumption++
      return {
        title: raw.title.trim(),
        detail: raw.detail.trim(),
        classification: 'assumption',
        sourceUrls,
        verificationNote:
          'No source shows this, so it is treated as an assumption.'
      }
    }
    return {
      title: raw.title.trim(),
      detail: raw.detail.trim(),
      classification: raw.evidence,
      sourceUrls
    }
  }
  const findings = (list: RawFinding[] | undefined) =>
    (list ?? []).map(finding).filter((f): f is CompetitorFinding => f !== null)

  const cleanText = (text: string) => {
    const { text: cleaned, removed } = stripUnsupportedSentences(
      text ?? '',
      corpus
    )
    counts.droppedUnsupportedFigures += removed
    return cleaned
  }

  const refToCompetitor = new Map(
    input.competitors.map(c => [c.ref.toUpperCase(), c])
  )
  const profiles = new Map<string, CompetitorProfileBrief>()
  for (const raw of input.output.competitors ?? []) {
    const competitor = refToCompetitor.get(
      raw.competitorRef.trim().toUpperCase()
    )
    if (!competitor || profiles.has(competitor.id)) continue
    let engagementNote: string | null = raw.engagementNote?.trim() || null
    if (engagementNote) {
      const supported = unsupportedFigures(engagementNote, corpus).length === 0
      // An engagement note must rest on a source the model cited by label.
      const cites = /\bS\d+\b/i.test(engagementNote)
      if (!supported || !cites) {
        counts.droppedUnsupportedFigures++
        engagementNote = null
      }
    }
    profiles.set(competitor.id, {
      competitorId: competitor.id,
      name: competitor.name,
      overview: cleanText(raw.overview),
      positioning: cleanText(raw.positioning),
      messaging: cleanText(raw.messaging),
      themes: findings(raw.themes),
      formats: findings(raw.formats),
      audienceProblems: findings(raw.audienceProblems),
      engagementNote,
      limitations: (raw.limitations ?? [])
        .map(l => l.trim())
        .filter(Boolean)
        .slice(0, 4)
    })
  }
  // Every configured competitor gets a profile, even when the model skipped it.
  for (const c of input.competitors) {
    if (profiles.has(c.id)) continue
    profiles.set(c.id, {
      competitorId: c.id,
      name: c.name,
      overview:
        'Not enough public content was found to describe this competitor.',
      positioning: '',
      messaging: '',
      themes: [],
      formats: [],
      audienceProblems: [],
      engagementNote: null,
      limitations: ['The analysis returned nothing for this competitor.']
    })
  }

  const opportunities: CompetitorOpportunity[] = []
  for (const raw of input.output.opportunities ?? []) {
    const text = [
      raw.opportunity,
      raw.whyItMatters,
      raw.competitorDifferentiation,
      raw.uniqueAngle,
      raw.audienceRelevance
    ].join(' ')
    if (!raw.opportunity?.trim()) continue
    if (unsupportedFigures(text, corpus).length > 0) {
      counts.droppedUnsupportedFigures++
      continue
    }
    const sourceUrls = urlsFor(raw.sourceRefs ?? [])
    const downgraded = raw.evidence === 'observation' && sourceUrls.length === 0
    if (downgraded) counts.downgradedToAssumption++
    opportunities.push({
      id: `O${opportunities.length + 1}`,
      opportunity: raw.opportunity.trim(),
      whyItMatters: raw.whyItMatters.trim(),
      competitorDifferentiation: raw.competitorDifferentiation.trim(),
      uniqueAngle: raw.uniqueAngle.trim(),
      audienceRelevance: raw.audienceRelevance.trim(),
      classification: downgraded ? 'assumption' : raw.evidence,
      sourceUrls
    })
  }

  return {
    brief: {
      summary: cleanText(input.output.summary),
      competitors: input.competitors.map(c => profiles.get(c.id)!),
      topThemes: findings(input.output.topThemes),
      emergingTopics: findings(input.output.emergingTopics),
      contentPatterns: findings(input.output.contentPatterns),
      audienceInsights: findings(input.output.audienceInsights),
      overlookedTopics: findings(input.output.overlookedTopics),
      opportunities,
      recommendedAngles: (input.output.recommendedAngles ?? [])
        .filter(
          a =>
            a.angle?.trim() &&
            unsupportedFigures(`${a.angle} ${a.rationale}`, corpus).length === 0
        )
        .map(a => ({ angle: a.angle.trim(), rationale: a.rationale.trim() })),
      generatedAt: input.generatedAt
    },
    counts
  }
}
