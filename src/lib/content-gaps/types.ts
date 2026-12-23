/**
 * Content Gap Finder: types for idea-level and post-level analysis, and for
 * the opportunity an idea acts on. Pure, so the schema, UI and tests share
 * them. Results are stored on the idea (ideas.gap_analysis) and the post
 * (post_drafts.gap_analysis); nothing is changed until the user applies a
 * suggestion.
 */

export const POST_GAP_CATEGORIES = [
  'missing_information',
  'weak_argument',
  'unsupported_claim',
  'generic',
  'missing_example',
  'missing_audience_insight',
  'weak_hook',
  'missing_context',
  'competitor_overlap',
  'goal_alignment',
  'voice_alignment',
  'repetition',
  'platform_fit'
] as const
export type PostGapCategory = (typeof POST_GAP_CATEGORIES)[number]

export const POST_GAP_CATEGORY_LABELS: Record<PostGapCategory, string> = {
  missing_information: 'Missing information',
  weak_argument: 'Weak argument',
  unsupported_claim: 'Unsupported claim',
  generic: 'Generic or repetitive',
  missing_example: 'Missing example',
  missing_audience_insight: 'Missing audience insight',
  weak_hook: 'Weak opening',
  missing_context: 'Missing context',
  competitor_overlap: 'Same as competitors',
  goal_alignment: 'Off goal',
  voice_alignment: 'Off voice',
  repetition: 'Repeats earlier posts',
  platform_fit: 'Platform fit'
}

/** critical: worth fixing before publishing. optional: an improvement, not a problem. */
export const GAP_SEVERITIES = ['critical', 'optional'] as const
export type GapSeverity = (typeof GAP_SEVERITIES)[number]

/** The text fields a suggestion can change, as the post editor saves them. */
export const GAP_EDIT_FIELDS = ['hook', 'body', 'first_comment'] as const
export type GapEditField = (typeof GAP_EDIT_FIELDS)[number]

/**
 * One targeted change: replace an exact passage, or insert text after one.
 * Only edits whose target appears exactly once in the field are kept, so
 * applying one never touches anything else.
 */
export interface GapEdit {
  op: 'replace' | 'insert_after'
  field: GapEditField
  target: string
  text: string
}

export interface PostGap {
  /** g1, g2 ... stable within one analysis, for Apply. */
  id: string
  category: PostGapCategory
  severity: GapSeverity
  title: string
  /** Why it matters for this post's reader and goal. */
  explanation: string
  /** The passage it is about, quoted, or the reasoning when it is about something absent. */
  evidence: string
  suggestion: string
  /** A change that can be applied as it is; null when only the author can write it. */
  edit: GapEdit | null
  /** The fix needs facts or experience only the author has. */
  needsAuthorInput: boolean
}

export const NO_GAPS_MESSAGE =
  'No significant content gaps found. No changes recommended.'

export interface PostGapResult {
  status: 'no_significant_gaps' | 'gaps_found'
  /** 0-100: how complete and well-aimed the post already is. */
  score: number
  summary: string
  gaps: PostGap[]
  competitorDifferentiation: string[]
  recommendation: string
}

export interface PostGapAnalysis {
  version: 1
  analyzedAt: string
  /** Hash of the text analysed; a different text means the analysis is out of date. */
  contentHash: string
  platform: string
  formatId: string
  result: PostGapResult
  /** Gap ids applied since. */
  applied: string[]
  modelUsed: string
  /** Competitor research was available to the analysis, and from when. */
  competitorIntelAt: string | null
}

export type IdeaRecommendation = 'proceed' | 'strengthen' | 'reconsider'

export const IDEA_RECOMMENDATION_LABELS: Record<IdeaRecommendation, string> = {
  proceed: 'Ready to write',
  strengthen: 'Strengthen first',
  reconsider: 'Consider another idea'
}

export interface IdeaGapResult {
  /** 0-100. */
  score: number
  /** The closest earlier idea or post by meaning, measured with embeddings; null when nothing is close or it could not be measured. */
  closestEarlier: { title: string; similarity: number } | null
  /** Close enough to count as a repeat of earlier work. */
  coveredBefore: boolean
  weaknesses: Array<{ title: string; explanation: string }>
  missingPerspectives: string[]
  competitorOpportunities: string[]
  improvements: Array<{ suggestion: string; why: string }>
  betterOpportunity: string | null
  recommendation: IdeaRecommendation
  recommendationReason: string
}

export interface IdeaGapAnalysis {
  version: 1
  analyzedAt: string
  contentHash: string
  result: IdeaGapResult
  modelUsed: string
  competitorIntelAt: string | null
}

/**
 * The researched opportunity an idea acts on (ideas.opportunity), attached
 * when competitor intelligence was used for its run. Copied from the brief,
 * so it stays readable after the brief is refreshed.
 */
export interface IdeaOpportunity {
  opportunityId: string
  opportunity: string
  whyItMatters: string
  competitorDifferentiation: string
  uniqueAngle: string
  audienceRelevance: string
  sourceUrls: string[]
  /** How this idea itself differs from competitors, in its own terms. */
  ideaDifferentiation: string
  briefAt: string
}
