import {
  GAP_EDIT_FIELDS,
  GAP_SEVERITIES,
  POST_GAP_CATEGORIES
} from '@/lib/content-gaps/types'
import { z } from 'zod'

/**
 * What the model answers for the Content Gap Finder. Ids, the "covered
 * before" measure and every check on an edit are added in code
 * (src/lib/content-gaps/guard.ts), not asked of the model.
 */

export const PostGapModelSchema = z.object({
  verdict: z
    .enum(['no_significant_gaps', 'gaps_found'])
    .describe(
      'no_significant_gaps when the post already does its job for its reader, goal and platform. Do not look for gaps to have something to say.'
    ),
  score: z
    .number()
    .int()
    .min(0)
    .max(100)
    .describe('How complete and well-aimed the post is now.'),
  summary: z
    .string()
    .describe('One or two sentences on the post as it stands.'),
  gaps: z
    .array(
      z.object({
        category: z.enum(POST_GAP_CATEGORIES),
        severity: z
          .enum(GAP_SEVERITIES)
          .describe(
            'critical: the post fails its reader or goal without the fix. optional: it would be better, but works as it is.'
          ),
        title: z.string().describe('A few words.'),
        explanation: z
          .string()
          .describe('Why it matters for this reader, goal or platform.'),
        evidence: z
          .string()
          .describe(
            'The exact words of the post it concerns, quoted, or your reasoning when it is about something missing.'
          ),
        suggestion: z.string().describe('What to change, in plain words.'),
        needsAuthorInput: z
          .boolean()
          .describe(
            'True when the fix needs a fact, figure, example or experience only the author has. Then edit.op is "none".'
          ),
        edit: z
          .object({
            op: z.enum(['replace', 'insert_after', 'none']),
            field: z.enum(GAP_EDIT_FIELDS),
            target: z
              .string()
              .describe(
                'For replace: the exact passage to replace. For insert_after: the exact passage to add after. Copied character for character from that field. Empty for none.'
              ),
            text: z
              .string()
              .describe(
                'The new words. No placeholders, no invented facts or figures. Empty for none.'
              )
          })
          .describe(
            'A small, targeted change that can be applied as is; op "none" when it cannot.'
          )
      })
    )
    .max(8),
  competitorDifferentiation: z
    .array(z.string())
    .max(3)
    .describe(
      'Where the post could stand apart from competitors, from the competitor research only. Empty without it or when it already does.'
    ),
  recommendation: z
    .string()
    .describe('The final recommendation in one sentence.')
})
export type PostGapModelOutput = z.infer<typeof PostGapModelSchema>

export const IdeaGapModelSchema = z.object({
  score: z
    .number()
    .int()
    .min(0)
    .max(100)
    .describe('How strong, original and well-aimed the idea is.'),
  weaknesses: z
    .array(z.object({ title: z.string(), explanation: z.string() }))
    .max(5)
    .describe(
      'Real weaknesses only: generic, repetitive, off goal, off audience, already covered, unsupported. Empty when there are none.'
    ),
  missingPerspectives: z.array(z.string()).max(4),
  competitorOpportunities: z
    .array(z.string())
    .max(3)
    .describe(
      'From the competitor research only: how this idea could differ from what competitors post. Empty without it.'
    ),
  improvements: z
    .array(z.object({ suggestion: z.string(), why: z.string() }))
    .max(5),
  betterOpportunity: z
    .string()
    .nullable()
    .describe(
      'A clearly stronger idea for the same goal, only if one exists; null otherwise.'
    ),
  recommendation: z.enum(['proceed', 'strengthen', 'reconsider']),
  recommendationReason: z.string()
})
export type IdeaGapModelOutput = z.infer<typeof IdeaGapModelSchema>
