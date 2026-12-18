import { z } from 'zod'

/**
 * The edited post, in the fields it came in. `repeats` comes first: asked
 * only to cut repeats, the model kept most of them; naming each sentence
 * and what it repeats, before writing, it finds them.
 */
export const MergeEditSchema = z.object({
  repeats: z
    .array(
      z.object({
        sentence: z.string().describe('The sentence, as the post has it'),
        repeats: z
          .string()
          .describe('What it says again: the hook, or the earlier sentence, as the post has it')
      })
    )
    .describe(
      'Every sentence of the body or the call to action that says again, in any words, what the hook or an earlier sentence already said: each body sentence checked against the hook first, then against the sentences before it. Empty when there are none.'
    ),
  hook: z.string().describe('The opening, edited only where the rules say'),
  body: z
    .string()
    .describe('The rest of the post, edited, in the same layout as it came'),
  cta: z
    .string()
    .describe('The call to action, edited; empty when the post came without one')
})

export type MergeEditOutput = z.infer<typeof MergeEditSchema>
