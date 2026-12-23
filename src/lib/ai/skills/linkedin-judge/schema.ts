import { z } from 'zod'

export const JUDGE_CRITERIA = [
  'human_like_writing',
  'hook_quality',
  'readability',
  'storytelling',
  'originality',
  'voice_consistency',
  'goal_relevance',
  'evidence_accuracy',
  'repetitiveness',
  'cta_quality'
] as const

export type JudgeCriterion = (typeof JUDGE_CRITERIA)[number]

/**
 * Note: The model reports rubric scores (1-5) and concrete issue notes ONLY.
 * Final severity (`severe` vs `mild`) and pass/fail are ALWAYS computed
 * deterministically in TypeScript (see ./severity.ts).
 */
export const LinkedInJudgeModelSchema = z.object({
  criteria: z.array(
    z.object({
      criterion: z.enum(JUDGE_CRITERIA),
      score: z.number().int().min(1).max(5),
      note: z.string().describe('Short concrete explanation tied to exact words in the draft.'),
      suggestedFix: z.string().optional().describe('Specific minimal fix if score < 4.')
    })
  ).length(10),
  overallSummary: z.string().describe('1-2 sentence editorial verdict.'),
  needsHumanPerspective: z
    .boolean()
    .describe('True if the post needs an authentic personal opinion or story the author has not supplied.'),
  humanReviewReason: z.string().optional()
})

export type LinkedInJudgeModelOutput = z.infer<typeof LinkedInJudgeModelSchema>
