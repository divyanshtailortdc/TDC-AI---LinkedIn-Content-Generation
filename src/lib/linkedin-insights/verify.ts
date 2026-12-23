import type { SourceTier } from '@/lib/research/source-credibility'
import type {
  EvidenceClassification,
  LinkedInFinding,
  LinkedInOpportunity,
  LinkedInResearchBrief,
  LinkedInResearchCounts,
  LinkedInResearchSource,
  LinkedInStyleObservation
} from './types'

/**
 * Pure deterministic verification and evidence-classification guard for
 * LinkedIn research briefs.
 *
 * Core rule: a claim may ONLY remain `verified_fact` when backed by at least
 * one factual-tier source whose underlying content was actually checked
 * (pageVerified === true for web sources, or identity own/knowledge base),
 * and when any quoted excerpt appears verbatim in the checked text.
 * Search snippets alone, social posts, forums, and low-quality pages can
 * NEVER be stored as `verified_fact` — they are downgraded to `observation`
 * or `assumption` with an explicit verificationNote.
 */

const FACTUAL_TIERS = new Set<SourceTier>([
  'own',
  'knowledge',
  'official',
  'news',
  'industry',
  'reference'
])

const normalizeText = (value: string): string =>
  value.toLowerCase().replace(/\s+/g, ' ').trim()

const normalizeUrl = (url: string): string => url.trim().replace(/\/+$/, '')

export interface VerificationSourceMapEntry {
  source: LinkedInResearchSource
  /** Full text checked for quotes (pageText for web, document summary/excerpt for knowledge). */
  checkedText?: string
}

export interface ClassificationOutcome {
  classification: EvidenceClassification
  validSourceUrls: string[]
  publishedAt?: string
  retrievedAt: string
  excerpt?: string
  verificationNote?: string
  downgradedFrom?: EvidenceClassification
  droppedUrls: number
}

/**
 * Verifies a single finding/observation/opportunity against the retrieved
 * source map and full checked page texts. Pure and deterministic.
 */
export function verifyEvidenceClaim(
  input: {
    proposed: EvidenceClassification
    sourceUrls: string[]
    excerpt?: string
  },
  sourceMap: Map<string, VerificationSourceMapEntry>,
  fallbackRetrievedAt: string
): ClassificationOutcome {
  const validEntries: VerificationSourceMapEntry[] = []
  const seen = new Set<string>()
  let droppedUrls = 0

  for (const rawUrl of input.sourceUrls) {
    const key = normalizeUrl(rawUrl)
    if (!key) continue
    if (seen.has(key)) continue
    const entry = sourceMap.get(key)
    if (!entry) {
      droppedUrls++
      continue
    }
    seen.add(key)
    validEntries.push(entry)
  }

  const validSourceUrls = validEntries.map(e => e.source.url)
  const publishedDates = validEntries
    .map(e => e.source.publishedAt)
    .filter((d): d is string => Boolean(d))
    .sort()
    .reverse()
  const retrievedDates = validEntries
    .map(e => e.source.retrievedAt)
    .filter(Boolean)
    .sort()
    .reverse()
  const retrievedAt = retrievedDates[0] ?? fallbackRetrievedAt

  // Verify verbatim excerpt only when present and >= 15 chars.
  const rawExcerpt = input.excerpt?.trim()
  let verifiedExcerpt: string | undefined
  let excerptFoundInCheckedPage = false

  if (rawExcerpt && rawExcerpt.length >= 15) {
    const normExcerpt = normalizeText(rawExcerpt)
    excerptFoundInCheckedPage = validEntries.some(
      e =>
        e.source.pageVerified &&
        e.checkedText &&
        normalizeText(e.checkedText).includes(normExcerpt)
    )
    if (excerptFoundInCheckedPage) {
      verifiedExcerpt = rawExcerpt.slice(0, 500)
    }
  }

  const notes: string[] = []
  if (droppedUrls > 0) {
    notes.push(`Removed ${droppedUrls} unrecognized source reference${droppedUrls > 1 ? 's' : ''}.`)
  }

  // No valid source at all → must be an assumption.
  if (validEntries.length === 0) {
    const downgradedFrom =
      input.proposed !== 'assumption' ? input.proposed : undefined
    if (downgradedFrom) {
      notes.push(
        `Downgraded from ${downgradedFrom} to assumption: no valid retrieved source reference.`
      )
    }
    return {
      classification: 'assumption',
      validSourceUrls: [],
      retrievedAt,
      ...(notes.length > 0 ? { verificationNote: notes.join(' ') } : {}),
      ...(downgradedFrom ? { downgradedFrom } : {}),
      droppedUrls
    }
  }

  if (input.proposed === 'verified_fact') {
    const factualVerified = validEntries.filter(
      e => e.source.pageVerified && FACTUAL_TIERS.has(e.source.tier)
    )
    if (factualVerified.length === 0) {
      const hasSnippetOnly = validEntries.some(e => !e.source.pageVerified)
      notes.push(
        hasSnippetOnly
          ? 'Downgraded from verified_fact to observation: underlying source page was not verified (snippet only).'
          : 'Downgraded from verified_fact to observation: source tier is not sufficient for a verified fact.'
      )
      return {
        classification: 'observation',
        validSourceUrls,
        publishedAt: publishedDates[0],
        retrievedAt,
        verificationNote: notes.join(' '),
        downgradedFrom: 'verified_fact',
        droppedUrls
      }
    }
    if (rawExcerpt && rawExcerpt.length >= 15 && !excerptFoundInCheckedPage) {
      notes.push(
        'Downgraded from verified_fact to observation: cited excerpt did not match the fetched page text verbatim.'
      )
      return {
        classification: 'observation',
        validSourceUrls,
        publishedAt: publishedDates[0],
        retrievedAt,
        verificationNote: notes.join(' '),
        downgradedFrom: 'verified_fact',
        droppedUrls
      }
    }
    return {
      classification: 'verified_fact',
      validSourceUrls,
      publishedAt: publishedDates[0],
      retrievedAt,
      ...(verifiedExcerpt ? { excerpt: verifiedExcerpt } : {}),
      ...(notes.length > 0 ? { verificationNote: notes.join(' ') } : {}),
      droppedUrls
    }
  }

  return {
    classification: input.proposed,
    validSourceUrls,
    publishedAt: publishedDates[0],
    retrievedAt,
    ...(verifiedExcerpt ? { excerpt: verifiedExcerpt } : {}),
    ...(notes.length > 0 ? { verificationNote: notes.join(' ') } : {}),
    droppedUrls
  }
}

export interface RawBriefDraft {
  summary: string
  industryTrends: Array<{
    statement: string
    classification: EvidenceClassification
    whyItMattersNow: string
    sourceUrls: string[]
    excerpt?: string
  }>
  emergingTopics: Array<{
    statement: string
    classification: EvidenceClassification
    whyItMattersNow: string
    sourceUrls: string[]
    excerpt?: string
  }>
  customerProblems: Array<{
    statement: string
    classification: EvidenceClassification
    whyItMattersNow: string
    sourceUrls: string[]
    excerpt?: string
  }>
  marketDevelopments: Array<{
    statement: string
    classification: EvidenceClassification
    whyItMattersNow: string
    sourceUrls: string[]
    excerpt?: string
  }>
  contentStyles: Array<{
    pattern: string
    kind: 'content_style' | 'storytelling' | 'hook_pattern'
    description: string
    classification: EvidenceClassification
    sourceUrls: string[]
  }>
  opportunities: Array<{
    topic: string
    audienceRelevance: string
    suggestedAngle: string
    linkedOffering?: string
    classification: EvidenceClassification
    supportingFindingIds: string[]
    sourceUrls: string[]
  }>
}

/**
 * Verifies every finding, style observation, and opportunity in a synthesized
 * LinkedIn research brief and computes audit counters.
 */
export function verifyLinkedInResearchBrief(
  raw: RawBriefDraft,
  sources: LinkedInResearchSource[],
  pageTexts: Record<string, string>,
  options: {
    audienceQuestions: string[]
    contextSummary: LinkedInResearchBrief['contextSummary']
    generatedAt: string
  }
): { brief: LinkedInResearchBrief; counts: LinkedInResearchCounts } {
  const sourceMap = new Map<string, VerificationSourceMapEntry>()
  for (const source of sources) {
    const key = normalizeUrl(source.url)
    sourceMap.set(key, {
      source,
      checkedText: pageTexts[source.url] ?? pageTexts[key] ?? (source.origin !== 'web' ? source.snippet : undefined)
    })
  }

  let verifiedFacts = 0
  let observations = 0
  let assumptions = 0
  let downgradedToObservation = 0
  let downgradedToAssumption = 0
  let droppedInvalidSources = 0

  const track = (outcome: ClassificationOutcome) => {
    if (outcome.classification === 'verified_fact') verifiedFacts++
    else if (outcome.classification === 'observation') observations++
    else assumptions++
    if (outcome.downgradedFrom === 'verified_fact' && outcome.classification === 'observation') {
      downgradedToObservation++
    } else if (outcome.downgradedFrom && outcome.classification === 'assumption') {
      downgradedToAssumption++
    }
    droppedInvalidSources += outcome.droppedUrls
  }

  const verifyList = (
    prefix: string,
    items: RawBriefDraft['industryTrends']
  ): LinkedInFinding[] =>
    items
      .filter(item => item.statement.trim().length > 0)
      .map((item, idx) => {
        const outcome = verifyEvidenceClaim(
          {
            proposed: item.classification,
            sourceUrls: item.sourceUrls,
            excerpt: item.excerpt
          },
          sourceMap,
          options.generatedAt
        )
        track(outcome)
        return {
          id: `${prefix}-${idx + 1}`,
          statement: item.statement.trim(),
          classification: outcome.classification,
          whyItMattersNow: item.whyItMattersNow.trim(),
          sourceUrls: outcome.validSourceUrls,
          retrievedAt: outcome.retrievedAt,
          ...(outcome.excerpt ? { excerpt: outcome.excerpt } : {}),
          ...(outcome.publishedAt ? { publishedAt: outcome.publishedAt } : {}),
          ...(outcome.verificationNote ? { verificationNote: outcome.verificationNote } : {})
        }
      })

  const industryTrends = verifyList('trend', raw.industryTrends)
  const emergingTopics = verifyList('topic', raw.emergingTopics)
  const customerProblems = verifyList('problem', raw.customerProblems)
  const marketDevelopments = verifyList('market', raw.marketDevelopments)

  const knownIds = new Set(
    [...industryTrends, ...emergingTopics, ...customerProblems, ...marketDevelopments].map(
      f => f.id
    )
  )

  const contentStyles: LinkedInStyleObservation[] = raw.contentStyles
    .filter(item => item.pattern.trim().length > 0)
    .map(item => {
      const outcome = verifyEvidenceClaim(
        {
          proposed: item.classification,
          sourceUrls: item.sourceUrls
        },
        sourceMap,
        options.generatedAt
      )
      track(outcome)
      return {
        pattern: item.pattern.trim(),
        kind: item.kind,
        description: item.description.trim(),
        classification: outcome.classification,
        sourceUrls: outcome.validSourceUrls,
        retrievedAt: outcome.retrievedAt,
        ...(outcome.verificationNote ? { verificationNote: outcome.verificationNote } : {})
      }
    })

  const opportunities: LinkedInOpportunity[] = raw.opportunities
    .filter(item => item.topic.trim().length > 0)
    .map(item => {
      const outcome = verifyEvidenceClaim(
        {
          proposed: item.classification,
          sourceUrls: item.sourceUrls
        },
        sourceMap,
        options.generatedAt
      )
      track(outcome)
      const supportingFindingIds = item.supportingFindingIds.filter(id =>
        knownIds.has(id)
      )
      return {
        topic: item.topic.trim(),
        audienceRelevance: item.audienceRelevance.trim(),
        suggestedAngle: item.suggestedAngle.trim(),
        ...(item.linkedOffering?.trim()
          ? { linkedOffering: item.linkedOffering.trim() }
          : {}),
        classification: outcome.classification,
        supportingFindingIds,
        sourceUrls: outcome.validSourceUrls,
        retrievedAt: outcome.retrievedAt,
        ...(outcome.verificationNote ? { verificationNote: outcome.verificationNote } : {})
      }
    })

  const brief: LinkedInResearchBrief = {
    summary: raw.summary.trim(),
    industryTrends,
    emergingTopics,
    customerProblems,
    marketDevelopments,
    contentStyles,
    opportunities,
    audienceQuestions: Array.from(
      new Set(options.audienceQuestions.map(q => q.trim()).filter(Boolean))
    ).slice(0, 12),
    generatedAt: options.generatedAt,
    contextSummary: options.contextSummary
  }

  const counts: LinkedInResearchCounts = {
    verifiedFacts,
    observations,
    assumptions,
    downgradedToObservation,
    downgradedToAssumption,
    droppedInvalidSources,
    sourcesTotal: sources.length,
    sourcesPageVerified: sources.filter(s => s.pageVerified).length
  }

  return { brief, counts }
}

/** Builds a normalized URL lookup key matching verifyEvidenceClaim. */
export function normalizeResearchUrl(url: string): string {
  return normalizeUrl(url)
}
