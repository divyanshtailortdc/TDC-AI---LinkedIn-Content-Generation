import { z } from 'zod'
import { LESSON_KINDS } from '@/lib/performance/types'

/**
 * What the model makes of a platform's best and weakest posts: a summary and
 * a few lessons, each citing the posts it rests on by label. Kept flat and
 * small: which lessons stand is checked in code (src/lib/performance/learn.ts),
 * so the model never decides alone what the writer follows.
 */
export const PerformanceLessonsSchema = z.object({
  summary: z
    .string()
    .describe('At most 45 words: what sets the better posts apart, in plain words'),
  lessons: z
    .array(
      z.object({
        kind: z.enum(LESSON_KINDS),
        direction: z
          .enum(['do', 'avoid'])
          .describe('do: what the better posts share; avoid: what the weaker posts share'),
        lesson: z
          .string()
          .describe('The instruction for future posts, at most 25 words, general to any future post'),
        why: z
          .string()
          .describe('At most 30 words, citing the labels and how they did (e.g. "T1 and T3, 2.4× and 1.9× the usual")'),
        evidence: z.array(z.string()).describe('The T and W labels it rests on')
      })
    )
    .describe('At most 6; empty when the posts show nothing that sets them apart')
})

export type PerformanceLessonsOutput = z.infer<typeof PerformanceLessonsSchema>
