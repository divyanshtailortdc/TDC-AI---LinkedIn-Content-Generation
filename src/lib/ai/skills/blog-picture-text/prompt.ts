import { frameEvidenceText } from '../shared/evidence'
import type { PictureText, PictureTextDraft, PictureTextInput } from './schema'

export const PICTURE_TEXT_INSTRUCTIONS =
  "You write the alt text and caption for a picture an author is publishing with their blog post or article. You describe only what is visible, plainly and specifically, and never invent names, places, figures or events the picture and the author's note do not show. A caption is one short sentence of at most 18 words that points at something in the picture; it never lectures, argues the article's case or stretches to connect the picture to the topic."

export function buildPictureTextPrompt(
  input: Pick<PictureTextInput, 'title' | 'role' | 'section' | 'note'>
): string {
  const note = input.note?.trim()
  const section = input.section?.trim()
  return [
    `The attached picture is the author's own, uploaded for ${
      input.role === 'featured' ? 'the top of the page of' : 'a section of'
    } this piece:`,
    `Title or topic: ${frameEvidenceText(input.title, 200)}`,
    input.role === 'section' && section ? `Section heading: ${frameEvidenceText(section, 200)}` : '',
    note
      ? `The author says it shows: ${frameEvidenceText(note, 200)}. Trust this for who and what it is: use its names and places in the alt text where they fit, and describe what is visible yourself.`
      : '',
    '',
    'Write its description, alt text and caption. Read any visible lettering exactly as written; never guess at text you cannot read.'
  ]
    .filter(line => line !== '')
    .join('\n')
}

const BOILERPLATE = /^(an?\s+)?(image|picture|photo|photograph|illustration|screenshot)\s+(of|showing)\s+/i

const clip = (value: unknown, max: number) => {
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
  if (text.length <= max) return text
  const cut = text.slice(0, max)
  const space = cut.lastIndexOf(' ')
  return (space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[,;:\s]+$/, '').trim()
}

/** The model's words made fit to save: trimmed, cut to size, no "Image of". */
export function cleanPictureText(raw: PictureTextDraft): PictureText {
  const alt = clip(raw.alt, 250).replace(BOILERPLATE, '')
  const caption = clip(raw.caption, 200)
  return {
    description: clip(raw.description, 400),
    alt: alt ? alt[0]!.toUpperCase() + alt.slice(1) : '',
    // A caption that only repeats the alt text adds nothing.
    caption: caption.toLowerCase() === alt.toLowerCase() ? '' : caption
  }
}
