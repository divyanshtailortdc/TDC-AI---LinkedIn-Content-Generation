import { z } from 'zod'

/** The running notes on a long Robin chat. */
export const ChatSummarySchema = z.object({
  notes: z
    .string()
    .describe('The updated notes, as short bullet lines, at most 250 words')
})

export type ChatSummaryOutput = z.infer<typeof ChatSummarySchema>
