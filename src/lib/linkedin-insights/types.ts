import type { SourceTier } from '@/lib/research/source-credibility'

/**
 * Dedicated LinkedIn Research & Content Intelligence types and constants.
 * Pure (no server or DB imports), so schema, UI, and tests can share them.
 */

export const LINKEDIN_INSIGHT_STATUSES = [
  'idle',
  'refreshing',
  'ready',
  'failed'
] as const

export type LinkedInInsightStatus = (typeof LINKEDIN_INSIGHT_STATUSES)[number]

/**
 * How strongly a research finding is supported:
 * - verified_fact: backed by a checked underlying source (page read via
 *   Jina/direct fetch, identity's own details, or active knowledge base) and
 *   a factual source tier — never a search snippet alone.
 * - observation: grounded in a search snippet, social/creator post, forum
 *   thread, or "People also ask" question — directional signal, not proof.
 * - assumption: strategic inference or hypothesis without direct source
 *   verification; must be labeled as such and never stated as fact.
 */
export const EVIDENCE_CLASSIFICATIONS = [
  'verified_fact',
  'observation',
  'assumption'
] as const

export type EvidenceClassification = (typeof EVIDENCE_CLASSIFICATIONS)[number]

export const LINKEDIN_RESEARCH_CATEGORIES = [
  'industry_trend',
  'emerging_topic',
  'customer_problem',
  'market_development',
  'content_style',
  'hook_pattern',
  'creator_content'
] as const

export type LinkedInResearchCategory =
  (typeof LINKEDIN_RESEARCH_CATEGORIES)[number]

/** Default cache lifetime for a completed LinkedIn research brief: 7 days. */
export const LINKEDIN_INSIGHTS_TTL_DAYS = 7
export const LINKEDIN_INSIGHTS_TTL_MS = LINKEDIN_INSIGHTS_TTL_DAYS * 86_400_000

/** A row stuck in 'refreshing' longer than this is treated as interrupted. */
export const LINKEDIN_REFRESH_STALE_MS = 10 * 60_000

/** Minimum delay between automatic refreshes of the same identity (when not forced). */
export const LINKEDIN_REFRESH_COOLDOWN_MS = 60 * 60_000

/** Bounds on external API calls per refresh to keep latency and spend predictable. */
export const MAX_LINKEDIN_QUERIES = 10
export const MAX_PAGES_TO_VERIFY = 6
export const LINKEDIN_RESULTS_PER_QUERY = 5
export const LINKEDIN_FRESHNESS_DAYS = 30
export const LINKEDIN_NEWS_FRESHNESS_DAYS = 14

/** A planned search query for LinkedIn research. */
export interface PlannedLinkedInQuery {
  query: string
  endpoint: 'search' | 'news' | 'questions'
  category: LinkedInResearchCategory
  freshnessDays: number
  purpose: string
}

/** A source collected and optionally verified during a LinkedIn research run. */
export interface LinkedInResearchSource {
  url: string
  title: string
  publisher?: string
  snippet: string
  category: LinkedInResearchCategory
  tier: SourceTier
  credibilityScore: number
  credibilityLabel: string
  /** YYYY-MM-DD from the search engine when dated. */
  publishedAt?: string
  /** ISO timestamp when this app fetched the source. */
  retrievedAt: string
  /** True only when the underlying page text was fetched and passed usablePage. */
  pageVerified: boolean
  /** Exact source origin within our pipeline. */
  origin: 'web' | 'knowledge' | 'own'
  /** Optional explanation when verification failed or was skipped. */
  verificationNote?: string
}

/** A single source-attributed finding inside a LinkedIn research brief. */
export interface LinkedInFinding {
  id: string
  statement: string
  classification: EvidenceClassification
  /** Why this topic, problem, or development matters now for this identity. */
  whyItMattersNow: string
  /** URLs (or knowledge/own refs) supporting this finding. */
  sourceUrls: string[]
  /** Verbatim quote from a verified page or knowledge document, when available. */
  excerpt?: string
  /** ISO timestamp when the supporting source was retrieved (or brief generated). */
  retrievedAt: string
  /** Earliest/most relevant publication date among cited sources (YYYY-MM-DD). */
  publishedAt?: string
  /** Set when deterministic verification downgraded or adjusted the classification. */
  verificationNote?: string
}

/** Observed LinkedIn content style, storytelling format, or hook pattern. */
export interface LinkedInStyleObservation {
  pattern: string
  kind: 'content_style' | 'storytelling' | 'hook_pattern'
  description: string
  classification: EvidenceClassification
  sourceUrls: string[]
  retrievedAt: string
  verificationNote?: string
}

/** An identity-specific LinkedIn content opportunity derived from the brief. */
export interface LinkedInOpportunity {
  topic: string
  audienceRelevance: string
  suggestedAngle: string
  linkedOffering?: string
  classification: EvidenceClassification
  supportingFindingIds: string[]
  sourceUrls: string[]
  retrievedAt: string
  verificationNote?: string
}

/** The identity-specific LinkedIn research brief stored in linkedin_insights.brief. */
export interface LinkedInResearchBrief {
  summary: string
  industryTrends: LinkedInFinding[]
  emergingTopics: LinkedInFinding[]
  customerProblems: LinkedInFinding[]
  marketDevelopments: LinkedInFinding[]
  contentStyles: LinkedInStyleObservation[]
  opportunities: LinkedInOpportunity[]
  /** Audience questions returned by Serper "People also ask" / related searches. */
  audienceQuestions: string[]
  generatedAt: string
  contextSummary: {
    identityName: string
    accountType: 'person' | 'company'
    industry: string | null
    region: string | null
    offeringsCount: number
    audiencesCount: number
    linkedinGoalsCount: number
    knowledgeDocsCount: number
  }
}

/** Summary counters persisted alongside the brief for observability and auditing. */
export interface LinkedInResearchCounts {
  verifiedFacts?: number
  observations?: number
  assumptions?: number
  downgradedToObservation?: number
  downgradedToAssumption?: number
  droppedInvalidSources?: number
  queriesRun?: number
  sourcesTotal?: number
  sourcesPageVerified?: number
  agentModeUsed?: boolean
  knowledgeDocsReferenced?: number
}

export type LinkedInStalenessReason =
  | 'fresh'
  | 'missing'
  | 'failed'
  | 'expired'
  | 'context_changed'
  | 'refreshing'
  | 'stale_lock'

export interface LinkedInInsightsStaleness {
  isStale: boolean
  reason: LinkedInStalenessReason
  expiresAt: Date | null
  fetchedAt: Date | null
  ageMs: number | null
}

/** Public view of an identity's LinkedIn research row. */
export interface LinkedInInsightsView {
  accountId: string
  status: LinkedInInsightStatus
  contextHash: string | null
  brief: LinkedInResearchBrief | null
  sources: LinkedInResearchSource[]
  queries: PlannedLinkedInQuery[]
  counts: LinkedInResearchCounts
  modelUsed: string | null
  error: string | null
  startedAt: string | null
  fetchedAt: string | null
  expiresAt: string | null
  staleness: {
    isStale: boolean
    reason: LinkedInStalenessReason
    ageMs: number | null
  }
}
