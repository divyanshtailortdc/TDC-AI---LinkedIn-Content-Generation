import { z } from 'zod'
import { ALL_PERSPECTIVE_ANGLES } from '../ideation/schema'

/**
 * What the model returns for the files the user attached: whose each file
 * is, and ideas for posts built on facts quoted from them. Lenient on purpose
 * (defaults, no hard limits): the guard trims and checks every field, and
 * keeps a fact only when its quote is really in the file.
 */

const FileFactSchema = z.object({
  file: z
    .string()
    .default('F1')
    .describe('The label of the file the fact is from: F1, F2…'),
  claim: z
    .string()
    .default('')
    .describe(
      'The fact in your words, with every figure written exactly as the file writes it'
    ),
  quote: z
    .string()
    .default('')
    .describe(
      'The exact words in the file that state it, copied character for character. For an image: the words or figures shown in it, as shown.'
    ),
  page: z
    .number()
    .int()
    .nullable()
    .catch(null)
    .default(null)
    .describe('The PDF page it is on (1 is the first); null for an image')
})

const FileIdeaSchema = z.object({
  title: z.string().default('').describe('Short title for the post idea'),
  thesis: z.string().default('').describe('The one point the post makes'),
  angle: z
    .string()
    .default('')
    .describe('How the post makes that point the author’s own: their field, their reader, their offer'),
  perspectiveAngle: z.enum(ALL_PERSPECTIVE_ANGLES).catch('practitioner_lesson'),
  hookConcept: z
    .string()
    .default('')
    .describe('The kind of opening for the post: a direction, not finished copy'),
  coreArgument: z.string().default('').describe('How the post moves from its opening to its point'),
  audienceTakeaway: z.string().default('').describe('What the reader takes away'),
  whyNow: z
    .string()
    .default('')
    .describe('Why it is worth posting now, only from what the file or the profile says; empty when nothing does'),
  goal: z
    .string()
    .default('none')
    .describe('The label of the goal the post serves best (G1, G2…), or "none" when no goal fits'),
  postType: z
    .enum(['single', 'carousel'])
    .catch('single')
    .describe('carousel when the post walks through several steps or points that read best one per slide; otherwise single'),
  visualIdea: z
    .string()
    .default('')
    .describe('For the post’s picture (or its slides): what it shows. Empty for a text-only post.'),
  facts: z
    .array(FileFactSchema)
    .catch([])
    .default([])
    .describe('The facts from the files the post is built on, two to six, each quoted exactly')
})

export const FileIdeasSchema = z.object({
  files: z
    .array(
      z.object({
        file: z.string().describe('Its label: F1, F2…'),
        own: z
          .boolean()
          .catch(true)
          .default(true)
          .describe(
            'true when it is the author’s own (their price list, deck, results, photo, notes); false when someone else made or published it (a report, an article, another company’s material)'
          ),
        title: z
          .string()
          .default('')
          .describe(
            'For someone else’s file: its title and who published it, as the file states them ("State of Retail 2027, Acme Research"). Empty when it does not say, or for the author’s own.'
          )
      })
    )
    .catch([])
    .default([]),
  ideas: z.array(FileIdeaSchema).catch([]).default([])
})

export type FileIdeasOutput = z.infer<typeof FileIdeasSchema>
export type FileIdeaOutput = z.infer<typeof FileIdeaSchema>
