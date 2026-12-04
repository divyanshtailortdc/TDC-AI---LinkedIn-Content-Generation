import { z } from 'zod'
import { BLOG_STYLES } from '@/lib/blogs/types'
import { VIDEO_POINT_BASES } from '@/lib/blogs/video'

/**
 * What the model returns for a video a blog will be written from: first what
 * it shows and says, point by point, then what a piece written from it would
 * be about. No length or count constraints here (the structured-output mode
 * refuses some): ./guard enforces them.
 */
export const BlogVideoSchema = z.object({
  summary: z
    .string()
    .describe(
      'What the video is about and what it argues, teaches or shows, in 2-4 plain sentences. Only what the frames, the transcript or the notes give.'
    ),
  speakers: z
    .string()
    .describe(
      'Who speaks or appears, with their role or company, only as the video or the notes name them (a caption, an introduction). Empty when it does not say.'
    ),
  points: z
    .array(
      z.object({
        point: z
          .string()
          .describe('One point the video makes or shows, in one plain sentence.'),
        detail: z
          .string()
          .describe(
            'What the video gives for it: the reasons, steps, example, figures, names or result, as said or shown. One to three sentences. Figures and names exactly as given.'
          ),
        basis: z
          .enum(VIDEO_POINT_BASES)
          .describe(
            'speech: from what is said (the transcript). screen: from what the frames show. both.'
          )
      })
    )
    .describe(
      'The substance of the video in its order, 4-10 points: the ideas, steps, claims, examples and results a reader of a piece written from it would need. Not a scene-by-scene retelling.'
    ),
  quotes: z
    .array(z.string())
    .describe(
      'Up to 6 sentences from the transcript worth quoting, copied word for word (each a complete sentence or clause). Empty when there is no transcript.'
    ),
  screenText: z
    .array(z.string())
    .describe(
      'Captions, titles, slide headings and other on-screen text that carries meaning, as written. Not sample data in a demo (names, orders, prices on a product screen).'
    ),
  suggestedTopic: z
    .string()
    .describe(
      'What a blog or article written from this video would be about, as one topic line of at most 20 words, the way a writer would brief it (e.g. "How small online shops can cut cart abandonment with a branded tracking page"). Not the video\'s title, and not "a video about".'
    ),
  suggestedStyle: z
    .enum(BLOG_STYLES)
    .describe(
      'The writing style that fits the material: how_to for steps, listicle for distinct items, explainer for what something is and how it works, comparison for options side by side, industry_analysis for data and trends, thought_leadership or opinion for an argued position, news_analysis for something that just happened, case_study only for a real customer story told with its results.'
    )
})

export type BlogVideoOutput = z.infer<typeof BlogVideoSchema>
