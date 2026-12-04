import {
  BlogVideoReferenceSchema,
  type BlogVideoReference
} from '@/lib/blogs/video'
import type { BlogVideoOutput } from './schema'

/**
 * The model's reading of a video, held to what the video gives: a quote is
 * kept only when the transcript says it (word for word, ignoring case,
 * spacing and punctuation), and a point said to come from speech only when
 * there is speech to come from. Then bounded as a stored reference. Pure.
 */

/** Words only, lower case, single-spaced: how quotes are matched. */
export const matchText = (text: string) =>
  text
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[^\p{L}\p{N}']+/gu, ' ')
    .trim()

/** The quotes the transcript really contains, without surrounding quote marks. */
export function heardQuotes(quotes: readonly string[], transcript: string): string[] {
  const said = ` ${matchText(transcript)} `
  if (!said.trim()) return []
  const kept: string[] = []
  for (const raw of quotes) {
    const quote = raw.trim().replace(/^["'“”]+|["'“”]+$/g, '').trim()
    const words = matchText(quote)
    // A few words match by chance; a quote worth keeping says something.
    if (words.split(' ').length < 4) continue
    if (said.includes(` ${words} `) && !kept.includes(quote)) kept.push(quote)
  }
  return kept
}

export function toVideoReference(
  output: BlogVideoOutput,
  facts: {
    fileName: string
    durationSeconds: number | null
    transcript: string
    transcriptNote: string
    notes: string
  }
): BlogVideoReference {
  const heard = Boolean(facts.transcript.trim())
  return BlogVideoReferenceSchema.parse({
    fileName: facts.fileName,
    durationSeconds: facts.durationSeconds,
    suggestedTopic: output.suggestedTopic.replace(/^["']|["']$/g, ''),
    suggestedStyle: output.suggestedStyle,
    summary: output.summary,
    speakers: output.speakers,
    points: output.points
      .filter(p => heard || p.basis !== 'speech')
      .map(p => ({ ...p, basis: heard ? p.basis : 'screen' })),
    quotes: heardQuotes(output.quotes, facts.transcript),
    screenText: output.screenText,
    transcript: facts.transcript,
    transcriptNote: facts.transcriptNote,
    notes: facts.notes
  })
}
