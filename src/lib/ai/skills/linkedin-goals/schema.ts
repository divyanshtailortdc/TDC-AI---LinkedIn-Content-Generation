import { z } from 'zod'
import { GOAL_OBJECTIVES } from '../profile-setup/schema'

export const MAX_LINKEDIN_GOAL_SUGGESTIONS = 4

export const LinkedInGoalsModelSchema = z.object({
  goals: z.array(
    z.object({
      title: z
        .string()
        .describe('Concise, specific LinkedIn goal title (no generic slogans).'),
      objectiveType: z.enum(GOAL_OBJECTIVES),
      keyMessage: z
        .string()
        .describe('One plain sentence stating the specific belief or shift to create in readers.'),
      desiredAction: z
        .string()
        .describe('One low-effort, concrete LinkedIn reader action, or empty string.'),
      targetUrl: z
        .string()
        .describe('One of the allowed URLs exactly, or empty string.'),
      measurementHint: z
        .string()
        .describe('How progress should be measured (e.g. saves, qualified comments, DMs, demo requests).'),
      basedOn: z
        .string()
        .describe('Which offering, audience problem, research finding, or analytics insight this builds on.'),
      evidenceSource: z.enum(['profile', 'research', 'analytics', 'knowledge', 'combined'])
    })
  ).max(MAX_LINKEDIN_GOAL_SUGGESTIONS)
})

export type LinkedInGoalSuggestion = z.infer<typeof LinkedInGoalsModelSchema>['goals'][number]
