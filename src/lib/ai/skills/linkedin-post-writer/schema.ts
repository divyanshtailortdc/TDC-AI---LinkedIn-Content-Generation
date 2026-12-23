import { z } from 'zod'
import { HOOK_FORMULA_IDS } from '@/lib/linkedin-hooks/formulas'

export const LinkedInPostWriterModelSchema = z.object({
  hook: z
    .string()
    .describe('Opening line(s) before the fold. Natural, specific, zero clickbait, no default question opener.'),
  body: z
    .string()
    .describe('Human-sounding LinkedIn post body with varied paragraph rhythm and grounded substance.'),
  cta: z
    .string()
    .describe('Natural, low-friction closing question or takeaway tied to the thesis (no engagement bait).'),
  hashtags: z.array(z.string()).max(3),
  firstComment: z
    .string()
    .describe('Optional source link or context note for the first comment, or empty string.'),
  hookFormulaUsed: z.enum(HOOK_FORMULA_IDS),
  alternateHooks: z
    .array(
      z.object({
        formulaId: z.enum(HOOK_FORMULA_IDS),
        angle: z.string(),
        text: z.string()
      })
    )
    .max(2)
    .describe('Up to 2 alternate hooks built on DIFFERENT angles/facts, not synonyms.'),
  needsHumanReview: z.boolean(),
  humanReviewFlags: z
    .array(z.string())
    .describe('Specific items requiring human confirmation (e.g. missing personal take or anecdote). NEVER put [MY TAKE] in the draft.')
})

export type LinkedInPostWriterOutput = z.infer<
  typeof LinkedInPostWriterModelSchema
>
