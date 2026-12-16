import { GOAL_OBJECTIVES } from '@/lib/goal-objectives'
import { MAX_GOAL_CTAS } from '@/lib/goal-ctas'
import { CONTENT_STYLES, EMOJI_LEVELS } from '@/lib/formats/styles'
import { z } from 'zod'
import { idSchema } from './ids'
import { optionalUrlError, tooLong } from './identity-profile'

/**
 * What the setup server actions accept. A server action is a public endpoint:
 * its arguments come from the browser and are checked here, not trusted from
 * the TypeScript types. Limits are generous; they exist to stop malformed or
 * oversized input, not to second-guess what a person typed.
 */

const URL_MESSAGE = 'URLs must start with http:// or https://'
/** A string capped at `max`, with the field named in the message people see. */
const text = (max: number, label: string) =>
  z.string().max(max, tooLong(label, max))

/** An empty string is allowed: the forms send "" for no link. */
const optionalUrl = z
  .string()
  .max(2000)
  .optional()
  .refine(value => !optionalUrlError(value ?? ''), URL_MESSAGE)

export const AccountIdSchema = idSchema('Invalid account identifier')

export const GoalPayloadSchema = z.object({
  title: text(200, 'Goal title'),
  objectiveType: z.enum(GOAL_OBJECTIVES),
  keyMessage: text(2000, 'Key message'),
  // What readers are asked to do, each with its link; empty rows are dropped.
  ctas: z
    .array(
      z.object({
        action: text(500, 'Call to action'),
        url: optionalUrl.nullable()
      })
    )
    .max(MAX_GOAL_CTAS, `Use at most ${MAX_GOAL_CTAS} calls to action.`)
    .default([]),
  linkStrategy: z.enum(['body', 'first_comment']),
  // The platforms its posts go on; empty is every platform. Absent keeps them.
  platforms: z.array(z.string().max(20)).max(20).optional(),
  // The skills picked for it, on top of the always-on ones. Absent keeps them.
  skillIds: z.array(z.string().max(64)).max(50).optional()
})

export const PreferencesPayloadSchema = z.object({
  ideasPerRun: z.number(),
  post_constraints: z.object({ cta_required: z.boolean() }),
  guardrails: z.object({
    banned_topics: z
      .array(text(300, 'Banned topic'))
      .max(100, 'Use at most 100 banned topics.'),
    compliance_notes: text(5000, 'Compliance notes')
  }),
  // Older forms (and AI setup) send no channels; saving then keeps them.
  channels: z
    .object({
      enabledFormats: z.array(z.string().max(40)).max(20),
      settings: z.record(
        z.string().max(20),
        z.object({
          audience: text(2000, 'Who follows you there').optional(),
          tone: text(2000, 'How you sound there').optional(),
          style: z.enum(CONTENT_STYLES).optional(),
          emoji: z.enum(EMOJI_LEVELS).optional()
        })
      )
    })
    .optional()
})

export const KnowledgeDocumentSchema = z.object({
  accountId: AccountIdSchema,
  title: text(300, 'Title'),
  sourceType: z.enum(['url', 'artifact']),
  sourceUrl: optionalUrl,
  content: text(200_000, 'Content')
})

/**
 * A problem with what was sent, in words to show the person. Setup actions
 * return it as `{ success: false, error }` (see setupAction): production React
 * hides the message of an error an action throws.
 */
export class SetupInputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SetupInputError'
  }
}

/** Returns the parsed value, or throws the first problem in plain words. */
export function parseSetupPayload<S extends z.ZodType>(
  schema: S,
  value: unknown
): z.infer<S> {
  const parsed = schema.safeParse(value)
  if (!parsed.success) {
    throw new SetupInputError(
      parsed.error.issues[0]?.message || 'Invalid request.'
    )
  }
  return parsed.data
}
