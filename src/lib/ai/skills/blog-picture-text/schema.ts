import { z } from 'zod'

/** What a vision model says about a picture the author uploaded for a blog. */
export const PictureTextSchema = z.object({
  description: z
    .string()
    .describe(
      "What the picture shows, in one or two plain sentences: the subject, the setting and anything a reader would notice. Used to choose the section it belongs in."
    ),
  alt: z
    .string()
    .describe(
      'Alt text for screen readers and search engines: what the picture shows, in one sentence under 125 characters. Never starts with "Image of", "Picture of" or "Photo of".'
    ),
  caption: z
    .string()
    .describe(
      'One short sentence under 120 characters that says what to notice in the picture, tied to the piece only where the picture shows it; never the alt text again, never a claim the picture does not show. Empty when the picture says nothing about the topic.'
    )
})

export type PictureTextDraft = z.infer<typeof PictureTextSchema>

/** The words a picture gets: each trimmed and cut to its size. */
export type PictureText = {
  description: string
  alt: string
  caption: string
}

export type PictureTextInput = {
  image: Uint8Array
  mediaType: string
  /** The piece's title, or its topic before it has one. */
  title: string
  /** Where it goes: the top of the page, or inside a section. */
  role: 'featured' | 'section'
  /** The section's heading, when it goes in one. */
  section?: string
  /** What the author says it shows, e.g. "our Pune warehouse". */
  note?: string
  abortSignal?: AbortSignal
}
