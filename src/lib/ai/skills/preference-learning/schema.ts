import { z } from 'zod'
import { LEARNING_SURFACES, PREFERENCE_CATEGORIES } from '@/lib/learning/types'

/**
 * What the model makes of a batch of feedback: a judgment per piece, and the
 * preferences it shows. Kept flat and small: merging and promotion happen in
 * code (src/lib/learning/merge.ts), so the model never decides what is
 * followed.
 */
export const PreferenceLearningSchema = z.object({
  judgments: z
    .array(
      z.object({
        signal: z.string().describe('The S label of the feedback'),
        kind: z
          .enum(['preference', 'one_off', 'unclear'])
          .describe('preference: how they want content in general; one_off: about that piece only; unclear'),
        why: z.string().describe('At most 15 words')
      })
    )
    .describe('One judgment per piece of feedback, in order'),
  preferences: z
    .array(
      z.object({
        existing: z
          .string()
          .describe('The P label of the known preference this confirms or refines, or an empty string'),
        category: z.enum(PREFERENCE_CATEGORIES),
        rule: z.string().describe('The instruction, at most 30 words, general to any future piece'),
        evidence: z.array(z.string()).describe('The S labels it rests on'),
        explicit: z
          .boolean()
          .describe("True only when the author's own words state it as a general rule"),
        surfaces: z.array(z.enum(LEARNING_SURFACES)),
        platforms: z.array(z.string()),
        contradicts: z.array(z.string()).describe('P labels of known preferences this feedback goes against')
      })
    )
    .describe('The preferences the feedback shows; empty when it shows none')
})

export type PreferenceLearningOutput = z.infer<typeof PreferenceLearningSchema>
