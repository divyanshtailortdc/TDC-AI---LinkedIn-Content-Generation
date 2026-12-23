/**
 * Post performance: how the identity's published posts did with their
 * audience (post_metrics), and what that teaches the writer
 * (performance_insights, one row per identity and platform).
 *
 * Plain types and constants with no imports, so the schema, the pure
 * scoring and the prompts can all read them.
 */

/** What a performance_insights row says about a platform. */
export const PERFORMANCE_STATUSES = [
  // Lessons were drawn from enough posts with results.
  'ready',
  // Too few posts with results, or results too even, to say what works.
  'not_enough',
  // The last attempt failed; the previous lessons (if any) are kept.
  'failed'
] as const
export type PerformanceStatus = (typeof PERFORMANCE_STATUSES)[number]

/** What a lesson is about. Timing is measured in code, never by the model. */
export const LESSON_KINDS = [
  'topic',
  'angle',
  'opening',
  'format',
  'length',
  'structure',
  'cta',
  'tone'
] as const
export type LessonKind = (typeof LESSON_KINDS)[number]

export const LESSON_KIND_LABELS: Record<LessonKind, string> = {
  topic: 'Topics',
  angle: 'Angles',
  opening: 'Openings',
  format: 'Post type',
  length: 'Length',
  structure: 'Structure',
  cta: 'Calls to action',
  tone: 'Tone'
}

export type LessonDirection = 'do' | 'avoid'

/** One thing the identity's results showed, with the posts that show it. */
export type PerformanceLesson = {
  /** Stable for the same wording: what turning one off remembers. */
  id: string
  kind: LessonKind
  direction: LessonDirection
  /** The instruction, as the writer reads it. */
  lesson: string
  /** Why, in the posts' own numbers. */
  why: string
  /** The posts (post_drafts ids) it rests on. */
  evidence: string[]
}

/** A lesson the author turned off: never followed, never proposed again. */
export type DismissedLesson = Pick<PerformanceLesson, 'id' | 'kind' | 'direction' | 'lesson'>

/** How results are compared on a platform. */
export type PerformanceMeasure =
  // Interactions per impression (or reach): fair across posts seen by more or fewer people.
  | 'engagement_rate'
  // Interactions alone, when too few posts have impressions or reach.
  | 'interactions'

/** A group of posts (a post type, a length, a weekday) against the platform's usual. */
export type BucketStat = {
  key: string
  label: string
  posts: number
  /** The group's median score over the platform's median: 1.5 = half as good again. */
  lift: number
}

/** Code-measured comparisons for a platform (no model involved). */
export type PerformanceStats = {
  measure: PerformanceMeasure
  postsWithResults: number
  /** Median engagement rate in percent, when the measure is engagement_rate. */
  medianRate: number | null
  medianInteractions: number | null
  byType: BucketStat[]
  byLength: BucketStat[]
  byOpening: BucketStat[]
  byWeekday: BucketStat[]
  byTime: BucketStat[]
}

/** Where a post stands among the platform's posts with results. */
export type PerformanceTier = 'top' | 'middle' | 'bottom'

export type RankedPost = {
  postId: string
  /** Its score over the platform's median score. */
  relative: number
  tier: PerformanceTier
}

/** What one platform's results taught, as prompts read it (GenerationContext.performance). */
export type PlatformPerformance = {
  platform: string
  measure: PerformanceMeasure
  postsWithResults: number
  summary: string | null
  /** The lessons still on. */
  lessons: PerformanceLesson[]
  /** Code-measured comparisons clearly apart from the usual (statFacts). */
  facts: string[]
  /** The opening lines of the best posts, best first. */
  bestOpenings: string[]
}

export type PerformanceContext = { platforms: PlatformPerformance[] }
