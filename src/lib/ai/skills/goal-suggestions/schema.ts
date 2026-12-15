import type { GoalPayload } from '@/app/(app)/identity/goals/actions'
import { z } from 'zod'
import { GOAL_OBJECTIVES } from '../profile-setup/schema'

export const MAX_SUGGESTIONS = 3

/**
 * A suggested goal with one call to action, as the model writes it; saving
 * turns it into the goal's first call to action (more can be added).
 */
export type GoalSuggestion = Omit<GoalPayload, 'linkStrategy' | 'ctas'> & {
  desiredAction?: string
  targetUrl?: string
  /** What in the profile the goal is built on, shown so the user can judge it. */
  basedOn: string
}

/** No optional properties: native structured output handles this shape. */
export const GoalSuggestionsModelSchema = z.object({
  goals: z.array(
    z.object({
      title: z.string(),
      objectiveType: z.enum(GOAL_OBJECTIVES),
      keyMessage: z
        .string()
        .describe('One sentence: the belief a reader should hold afterwards.'),
      desiredAction: z
        .string()
        .describe('One short action for readers, or an empty string.'),
      targetUrl: z
        .string()
        .describe('One of the allowed links exactly, or an empty string.'),
      basedOn: z
        .string()
        .describe(
          'The offering or audience from the profile it builds on.'
        )
    })
  )
})

export type GoalSuggestionsModelOutput = z.infer<
  typeof GoalSuggestionsModelSchema
>
