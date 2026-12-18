import { FORMATS, type FormatId } from '@/lib/formats'
import { cleanHashtags, tagsOutOfText } from '@/lib/hashtags'

/** Most hashtags a format's post takes; LinkedIn's follow the author's policy. */
export function maxHashtagsOf(formatId: FormatId, voiceMax: number): number {
  const rule = FORMATS[formatId].hashtags
  return rule === 'voice' ? voiceMax : rule.max
}

/** A paragraph as compared for repeats: case, spacing and closing punctuation ignored. */
const wordsOf = (text: string) =>
  text
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[\s.!?…]+$/u, '')
    .trim()

/** Shorter paragraphs (a list mark, an emoji, a one-word line) may repeat on purpose. */
const MIN_REPEAT_WORDS = 4

/**
 * A single post's body with each paragraph said once (the first time is
 * kept) and without a closing paragraph that is its call to action, which
 * the post shows after the body. Left as it was when nothing repeats, or
 * when nothing would be left.
 */
function withoutRepeats(body: string, cta: string): string {
  const paragraphs = body.split(/\n[ \t]*\n/)
  const seen = new Set<string>()
  const kept = paragraphs.filter(paragraph => {
    const words = wordsOf(paragraph)
    if (words.split(' ').length < MIN_REPEAT_WORDS) return true
    if (seen.has(words)) return false
    seen.add(words)
    return true
  })
  const ask = wordsOf(cta)
  if (ask && kept.length > 1 && wordsOf(kept[kept.length - 1]!) === ask) kept.pop()
  if (kept.length === paragraphs.length) return body
  const text = kept.join('\n\n').trim()
  return text ? text : body
}

/**
 * A post's text put in its fields, where that needs no rewriting: hashtags
 * written at the end of the body or the call to action join the hashtags,
 * several tags sent as one are split (each once, at most `maxHashtags`),
 * and in a single post a paragraph said twice is said once and a body
 * ending on its own call to action leaves it to the call to action.
 *
 * Every post the model writes goes through this, whatever its format, and
 * so does each earlier version a new one is written from: a version edited
 * by hand often has its call to action and hashtags typed into the body.
 */
export function tidyPostText<
  T extends { body: string; cta?: string | null; hashtags?: readonly string[] | null }
>(post: T, formatId: FormatId, maxHashtags: number): T & { hashtags: string[] } {
  const body = tagsOutOfText(post.body)
  const cta = post.cta ? tagsOutOfText(post.cta) : null
  const ctaText = cta ? cta.text : post.cta
  return {
    ...post,
    body:
      FORMATS[formatId].structure === 'single'
        ? withoutRepeats(body.text, ctaText ?? '')
        : body.text,
    cta: ctaText,
    hashtags: cleanHashtags(
      [...(post.hashtags ?? []), ...body.tags, ...(cta?.tags ?? [])],
      maxHashtags
    )
  }
}
