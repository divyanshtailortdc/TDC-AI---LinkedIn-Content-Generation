import { z } from 'zod'
import type { IdeaScorecard } from '@/lib/idea-scorecard'
import type { SignalKind, SourceRating } from '@/lib/research/source-credibility'

/**
 * Analytical lenses, deliberately domain-neutral.
 *
 * These were previously B2B-distribution specific ("pricing_commercial_rules",
 * "data_ownership"), which pushed every account's ideas toward that domain no
 * matter what the account actually did.
 */
export const PERSPECTIVE_ANGLES = [
  'contrarian_take',
  'common_misconception',
  'practitioner_lesson',
  'decision_framework',
  'tradeoff_analysis',
  'trend_interpretation',
  'failure_postmortem',
  'first_principles',
  'comparison',
  'prediction',
  'process_breakdown',
  'belief_shift'
] as const

export const PERSPECTIVE_ANGLE_GUIDE: Record<
  (typeof PERSPECTIVE_ANGLES)[number],
  string
> = {
  contrarian_take:
    'Challenge something the audience currently accepts, with evidence.',
  common_misconception:
    'Name a belief that is widespread in this field and wrong.',
  practitioner_lesson:
    'The non-obvious thing doing this work teaches, argued from how the work goes, not from an experience the author has not reported.',
  decision_framework:
    'How to decide between options the reader is weighing right now.',
  tradeoff_analysis:
    'Make an unavoidable tradeoff explicit instead of pretending it away.',
  trend_interpretation:
    'What a current, evidenced development actually means for the reader.',
  failure_postmortem:
    'Why a common approach breaks down, and the mechanism behind it.',
  first_principles:
    'Rebuild the reasoning from the ground up and land somewhere non-obvious.',
  comparison:
    'Compare two approaches on criteria the reader has not considered.',
  prediction:
    'A specific, falsifiable claim about where this is heading, and why.',
  process_breakdown:
    'The concrete steps behind a result people usually describe vaguely.',
  belief_shift: "Aim directly at the audience's stated belief and move it."
}

/**
 * Content formats, in place of the analytical lenses, for casual and fun
 * platforms: what a dance, comedy, food or lifestyle account actually posts.
 */
export const CASUAL_ANGLES = [
  'pov_skit',
  'storytime',
  'tutorial',
  'trend_or_challenge',
  'behind_the_scenes',
  'relatable_moment',
  'before_and_after',
  'reaction',
  'day_in_the_life',
  'myth_vs_reality',
  'hot_take',
  'series_episode'
] as const

export const CASUAL_ANGLE_GUIDE: Record<(typeof CASUAL_ANGLES)[number], string> = {
  pov_skit: 'A short scene or "POV:" the audience recognises from their own life, played for laughs or feels.',
  storytime: 'A real moment from the author\'s life, told well; the specifics are theirs to fill in.',
  tutorial: 'Teach one small thing step by step that a viewer can try today.',
  trend_or_challenge: 'The author\'s take on a trend, sound or challenge in their niche (only one the evidence shows).',
  behind_the_scenes: 'What happens off camera: the practice, the mess, the setup, the people.',
  relatable_moment: 'The tiny, specific thing everyone in this niche has felt but rarely says.',
  before_and_after: 'A visible change: first try versus now, before versus after.',
  reaction: 'React to something in the niche with the author\'s honest, funny or expert eye.',
  day_in_the_life: 'A slice of the author\'s real routine, made interesting by one detail.',
  myth_vs_reality: 'What people think the niche is like versus what it is really like.',
  hot_take: 'A light, defensible opinion the niche will argue about in the comments.',
  series_episode: 'An episode of a recurring series followers come back for.'
}

/** Every lens or format an idea may use, professional and casual. */
export const ALL_PERSPECTIVE_ANGLES = [...PERSPECTIVE_ANGLES, ...CASUAL_ANGLES] as const

export type PerspectiveAngle = (typeof ALL_PERSPECTIVE_ANGLES)[number]

export const IdeaItemSchema = z.object({
  title: z.string().describe('Short punchy title for this idea'),
  thesis: z
    .string()
    .describe('The underlying root proposition or defensible claim'),
  perspectiveAngle: z.enum(ALL_PERSPECTIVE_ANGLES).default('practitioner_lesson'),
  angle: z.string().describe('The distinctive POV or contrarian thesis lens'),
  goalId: z
    .string()
    .optional()
    .describe('The id of the main goal, of those picked for the run, this idea serves'),
  goalIds: z
    .array(z.string())
    .optional()
    .describe('Every picked goal this idea serves, the main one first'),
  targetAudience: z
    .string()
    .optional()
    .describe('The one reader group from the profile this idea is written for'),
  format: z.string().default('thought_leadership'),
  whyNow: z
    .string()
    .describe(
      'Why this earns feed space today — only use current/trend language if backed by fresh evidence. Do NOT invent urgency.'
    ),
  whyNowSourceId: z
    .string()
    .optional()
    .describe('Source ID backing the Why Now assertion if applicable'),
  hookConcept: z
    .string()
    .describe('The fold-line idea concept (first 200 chars), not final copy'),
  coreArgument: z
    .string()
    .describe('The "so what" — core logic and thesis of the post'),
  audienceTakeaway: z
    .string()
    .describe('What the reader does or thinks differently after reading'),
  supportingEvidence: z
    .array(
      z.object({
        claim: z.string().describe('Specific factual claim or statistic'),
        factType: z
          .enum(['verified', 'sourced', 'inferred', 'unsupported'])
          .default('verified'),
        sourceId: z.string().optional(),
        sourceUrl: z
          .string()
          .optional()
          .describe('URL where this evidence comes from'),
        sourceTitle: z
          .string()
          .optional()
          .describe('Title of source document or website'),
        quote: z
          .string()
          .optional()
          .describe('Verbatim quote supporting the claim'),
        publishedAt: z
          .string()
          .optional()
          .describe('When the source was published, YYYY-MM-DD'),
        confidence: z.number().min(0).max(1).default(0.9),
        // Set by the validator from the corpus entry the claim matched: how
        // far its source can be trusted, what it was researched for, and
        // the outlet a news search named.
        credibility: z.custom<SourceRating>().optional(),
        kind: z.custom<SignalKind>().optional(),
        publisher: z.string().optional()
      })
    )
    .default([]),
  suggestedMedia: z
    .object({
      mode: z.enum(['ai_generated', 'stock', 'none']).default('none'),
      brief: z
        .string()
        .optional()
        .describe('Visual direction or search query for the image')
    })
    .default({ mode: 'none' }),
  noveltyNote: z
    .string()
    .describe(
      'The obvious take on this subject that you did not write, and what this idea does instead'
    ),
  estimatedStrength: z.number().int().min(1).max(100).default(85),
  groundingScore: z.number().int().min(0).max(100).default(85),
  originalityScore: z.number().int().min(0).max(100).default(85),
  // Set by the goal review (skills/goal-review), not by the model writing
  // the idea: how well it achieves its goal, and why.
  goalFitScore: z.number().int().min(0).max(100).optional(),
  goalFitNote: z.string().optional(),
  // Every other score with its reason (src/lib/idea-scorecard): source
  // quality from the validator, the rest from the idea review.
  scorecard: z.custom<IdeaScorecard>().optional(),
  unsupportedClaims: z.array(z.string()).default([]),
  sourceIds: z.array(z.string()).default([]),
  risks: z.array(z.string()).default([]),
  // The enabled formats (src/lib/formats) the idea suits, when the run offered
  // more than one; checked against that list before it is saved.
  formatFit: z.array(z.string()).optional()
})

export type GeneratedIdeaItem = z.infer<typeof IdeaItemSchema>

/**
 * What the model is actually asked to write during ideation.
 *
 * Narrower than IdeaItemSchema on purpose. Output tokens are most of the cost
 * of a run, and the full schema had the model write fields the pipeline then
 * threw away: grounding and originality scores, unsupported claims and source
 * IDs are all recomputed by the validator, and the media mode is replaced by
 * the account's policy. Evidence is cited by its [E#] label instead of the
 * model retyping each URL, title and quote — cheaper, and it removes the chance
 * of a mistyped link. `resolveGeneratedIdea` maps this back onto the full type.
 */
// Its free-text fields carry no description: the prompt's "For each idea
// provide" list defines them, by the run's style. The full schema's
// descriptions were written for LinkedIn ("defensible claim", "contrarian
// thesis lens", "first 200 chars") and reached the model on casual runs too.
export const IdeaGenerationItemSchema = z.object({
  title: z.string(),
  thesis: z.string(),
  perspectiveAngle: IdeaItemSchema.shape.perspectiveAngle,
  angle: z.string(),
  goalRefs: z
    .array(z.string())
    .describe(
      'Labels of the goals this idea serves, its assigned (main) goal first, e.g. ["G1"] or ["G1", "G3"].'
    ),
  readers: z
    .string()
    .describe(
      'Who exactly this idea is written for, in a few plain words, e.g. "D2C founders who still wait weeks for their numbers": the people its goal is meant to reach.'
    ),
  audienceRef: z
    .string()
    .describe(
      'The label of the reader group those readers belong to, e.g. "A2", or "none" when no group listed is them.'
    ),
  format: IdeaItemSchema.shape.format,
  whyNow: z.string(),
  hookConcept: z.string(),
  coreArgument: z.string(),
  audienceTakeaway: IdeaItemSchema.shape.audienceTakeaway,
  supportingEvidence: z
    .array(
      z.object({
        evidenceRef: z
          .string()
          .describe(
            'The label of the evidence item this claim comes from, e.g. "E3".'
          ),
        claim: z
          .string()
          .describe(
            'The specific claim this idea relies on, as it applies here.'
          )
      })
    )
    .default([])
    .describe(
      'Claims cited by evidence label. Leave empty rather than inventing.'
    ),
  mediaBrief: z
    .string()
    .optional()
    .describe(
      'One sentence of visual direction for the accompanying image. For an idea best told as slides, start with "Carousel:" and say what the slides show.'
    ),
  noveltyNote: IdeaItemSchema.shape.noveltyNote,
  estimatedStrength: IdeaItemSchema.shape.estimatedStrength,
  risks: IdeaItemSchema.shape.risks
})

export type IdeaGenerationItem = z.infer<typeof IdeaGenerationItemSchema>

export const IdeaGenerationBatchSchema = z.object({
  ideas: z
    .array(IdeaGenerationItemSchema)
    .min(1)
    .describe('List of generated post ideas')
})

/**
 * The same, for a run that offers several formats: each idea also names the
 * ones it suits. A run with one format uses the schema above, unchanged.
 */
export const IdeaGenerationWithFormatsItemSchema = IdeaGenerationItemSchema.extend({
  formats: z
    .array(z.string())
    .describe(
      'The format ids from the list given that this idea would make a strong post in, best first.'
    )
})

export const IdeaGenerationWithFormatsBatchSchema = z.object({
  ideas: z
    .array(IdeaGenerationWithFormatsItemSchema)
    .min(1)
    .describe('List of generated post ideas')
})

/**
 * Where a piece of evidence came from: the account's own offerings, its
 * knowledge base, a web page, or a story in a newsletter it receives.
 */
export type EvidenceOrigin = 'own' | 'knowledge' | 'web' | 'newsletter'

/** Evidence as the validator expects it, resolved from the run's corpus. */
export interface CorpusEvidenceSource {
  claim: string
  quote?: string
  sourceUrl?: string
  sourceTitle?: string
  sourceId?: string
  publishedAt?: string
  origin?: EvidenceOrigin
}
