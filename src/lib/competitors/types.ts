import type { PlatformId } from '@/lib/platforms'

/**
 * Competitor Content Intelligence: types and limits. Pure (no server or DB
 * imports), so the schema, the UI and tests share them.
 *
 * Competitors are configured per identity (the `competitors` table) and kept
 * apart from the capability switch (src/lib/ai-skills): turning Competitor
 * Intelligence off never deletes them or their research.
 */

export const COMPETITOR_INSIGHT_STATUSES = [
  'idle',
  'refreshing',
  'ready',
  'failed'
] as const

export type CompetitorInsightStatus =
  (typeof COMPETITOR_INSIGHT_STATUSES)[number]

/** At most this many competitors per identity, so research stays bounded. */
export const MAX_COMPETITORS = 8
export const COMPETITOR_NAME_MAX = 120
export const COMPETITOR_NOTES_MAX = 500

/** A refresh stuck in 'refreshing' longer than this is treated as interrupted. */
export const COMPETITOR_REFRESH_STALE_MS = 15 * 60_000

/** Automatic retries after a failed refresh, with backoff, before waiting for the next period. */
export const COMPETITOR_MAX_RETRIES = 3
export const COMPETITOR_RETRY_BASE_MS = 30 * 60_000

/** A manual refresh soon after the last one is refused, so it is not spent twice by accident. */
export const COMPETITOR_MANUAL_COOLDOWN_MS = 10 * 60_000

/** Searches per competitor and results per search: spend and latency stay predictable. */
export const COMPETITOR_RESULTS_PER_QUERY = 6
export const COMPETITOR_SEARCH_FRESHNESS_DAYS = 365
export const COMPETITOR_PAGE_EXCERPT_CHARS = 3000

/** Identities researched per background pass. */
export const COMPETITOR_IDENTITIES_PER_PASS = 3

/** A public profile of a competitor on one platform. */
export type CompetitorProfileLink = { platform: PlatformId; url: string }

/** Where a source came from. */
export type CompetitorSourceChannel = PlatformId | 'website' | 'web'

/** One public page or search result gathered for a competitor. */
export interface CompetitorSource {
  /** S1, S2 ... as the model sees it. */
  ref: string
  competitorId: string
  url: string
  title: string
  snippet: string
  channel: CompetitorSourceChannel
  /** YYYY-MM-DD from the search engine, when dated. */
  publishedAt?: string
  /** ISO timestamp this app retrieved it. */
  retrievedAt: string
  /** True only when the page itself was read (the competitor's website), not just a search snippet. */
  pageRead: boolean
}

export type CoverageStatus = 'found' | 'none_found' | 'not_searched'

/** What could be researched for one competitor, platform by platform. */
export interface CompetitorCoverage {
  competitorId: string
  name: string
  website: {
    status: 'read' | 'unreadable' | 'not_given'
    url?: string
  }
  platforms: Array<{
    platform: PlatformId
    status: CoverageStatus
    sources: number
    /** Set when nothing could be found, so the UI says so instead of guessing. */
    note?: string
  }>
  /** Sources found anywhere on the web about it (articles, blogs). */
  webSources: number
}

/**
 * observation: stated in, or directly visible from, the cited sources.
 * assumption: a reasoned inference the sources do not state; labelled as such.
 */
export type CompetitorEvidence = 'observation' | 'assumption'

export interface CompetitorFinding {
  title: string
  detail: string
  classification: CompetitorEvidence
  sourceUrls: string[]
  /** Set when verification changed the classification or dropped something. */
  verificationNote?: string
}

export interface CompetitorProfileBrief {
  competitorId: string
  name: string
  overview: string
  positioning: string
  messaging: string
  themes: CompetitorFinding[]
  formats: CompetitorFinding[]
  audienceProblems: CompetitorFinding[]
  /**
   * Only when the sources show engagement figures themselves; null otherwise.
   * Never estimated.
   */
  engagementNote: string | null
  /** What could not be researched, in plain words. */
  limitations: string[]
}

export interface CompetitorOpportunity {
  /** O1, O2 ... stable within one brief, so ideas can name the one they act on. */
  id: string
  opportunity: string
  whyItMatters: string
  competitorDifferentiation: string
  uniqueAngle: string
  audienceRelevance: string
  classification: CompetitorEvidence
  sourceUrls: string[]
}

/** The identity's competitor intelligence brief (competitor_insights.brief). */
export interface CompetitorIntelligenceBrief {
  summary: string
  competitors: CompetitorProfileBrief[]
  topThemes: CompetitorFinding[]
  emergingTopics: CompetitorFinding[]
  contentPatterns: CompetitorFinding[]
  audienceInsights: CompetitorFinding[]
  overlookedTopics: CompetitorFinding[]
  opportunities: CompetitorOpportunity[]
  recommendedAngles: Array<{ angle: string; rationale: string }>
  generatedAt: string
}

export interface CompetitorResearchCounts {
  sources?: number
  websitesRead?: number
  searches?: number
  droppedSourceRefs?: number
  downgradedToAssumption?: number
  droppedUnsupportedFigures?: number
}

/** A competitor as the setup page and the actions see it. */
export interface CompetitorView {
  id: string
  name: string
  websiteUrl: string | null
  profiles: CompetitorProfileLink[]
  notes: string
  createdAt: string
  updatedAt: string
  /** researched: in the last brief, unchanged since; pending: added or changed after it. */
  researchStatus: 'researched' | 'pending' | 'never'
  researchedAt: string | null
  coverage: CompetitorCoverage | null
}

/** The identity's research state, for the status line and polling. */
export interface CompetitorResearchView {
  status: CompetitorInsightStatus
  /** The refresh in progress started at; null when none is running. */
  startedAt: string | null
  /** Last successful refresh. */
  fetchedAt: string | null
  /** When the next scheduled refresh is due. */
  expiresAt: string | null
  error: string | null
  attempts: number
  /** "Refresh now" was pressed and the refresh has not started yet. */
  queued: boolean
  /** Competitors were added, removed or changed after the last refresh. */
  outOfDate: boolean
  hasBrief: boolean
  counts: CompetitorResearchCounts
}
