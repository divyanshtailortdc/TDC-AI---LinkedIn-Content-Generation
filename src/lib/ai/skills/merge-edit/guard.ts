import { FORMATS, type FormatId } from '@/lib/formats'
import { splitThread } from '@/lib/formats/text'

/** The fields of a post the edit may change. */
export type EditableText = { hook: string; body: string; cta: string }

/**
 * The edit only cuts and joins, so what it hands back is checked here for
 * anything a cut and a join cannot make: a figure, link, handle, hashtag or
 * name the post did not have, more words than it had, a different number
 * of thread posts or video shots, or a new opening. Any of these and the
 * post stays as it was written.
 */

const NUMBER = /\d+(?:[.,:/]\d+)*/g
const LINK = /\b(?:https?:\/\/|www\.)\S+/gi
const HANDLE_OR_TAG = /[@#][\p{L}\p{N}_]+/gu
const WORD = /[\p{L}\p{N}_][\p{L}\p{N}_'’-]*/gu
/**
 * The most the edited post may lose. Cutting only repeats takes out a fifth
 * or so; at half, the edit had dropped the problem the post explains.
 */
const MIN_KEPT = 0.7
/** How much of the hook's words stay: the hook is kept, a word changed at most. */
const MIN_HOOK_KEPT = 0.6

const whole = (t: EditableText) => `${t.hook}\n${t.body}\n${t.cta}`
const lower = (word: string) => word.toLowerCase().replace(/['’]s$/u, '')
const wordsOf = (text: string) => new Set((text.match(WORD) ?? []).map(lower))
const tokensOf = (text: string, pattern: RegExp) =>
  new Set((text.match(pattern) ?? []).map(t => t.toLowerCase()))

/** Words written as names: capitalised in the middle of a sentence. */
function namesIn(text: string): string[] {
  return text
    .split(/(?<=[.!?…:;])\s+|\n+/u)
    .flatMap(sentence => (sentence.match(WORD) ?? []).slice(1))
    .filter(word => /^\p{Lu}/u.test(word) && word !== 'I')
}

/** What the post is cut into that the edit must keep: thread posts or shots. */
function partsOf(formatId: FormatId, text: EditableText): number | null {
  switch (FORMATS[formatId].structure) {
    case 'thread':
      return splitThread(text.hook, text.body).length
    case 'script':
      return text.body.split(/\n\s*\n/).filter(p => p.trim()).length
    default:
      return null
  }
}

/** Why the edit cannot be used, or null when it can. */
export function rejectionOf(
  formatId: FormatId,
  before: EditableText,
  after: EditableText
): string | null {
  if (!after.hook.trim()) return 'it came back without a hook'
  if (before.body.trim() && !after.body.trim()) return 'it came back without a body'
  if (Boolean(before.cta.trim()) !== Boolean(after.cta.trim())) {
    return before.cta.trim() ? 'it dropped the call to action' : 'it added a call to action'
  }

  const was = whole(before)
  const now = whole(after)
  if (now.length > was.length + 10) return 'it made the post longer'
  if (now.length < was.length * MIN_KEPT) return 'it cut too much'

  const parts = partsOf(formatId, before)
  if (parts !== null && partsOf(formatId, after) !== parts) {
    return FORMATS[formatId].structure === 'thread'
      ? 'it changed the number of posts in the thread'
      : 'it changed the number of shots'
  }

  for (const pattern of [NUMBER, LINK, HANDLE_OR_TAG]) {
    const had = tokensOf(was, pattern)
    const added = [...tokensOf(now, pattern)].find(t => !had.has(t))
    if (added) return `it added "${added}"`
  }
  const words = wordsOf(was)
  const name = namesIn(now).find(n => !words.has(lower(n)))
  if (name) return `it added the name "${name}"`

  const hookWords = wordsOf(before.hook)
  const kept = [...wordsOf(after.hook)].filter(w => hookWords.has(w)).length
  if (kept < hookWords.size * MIN_HOOK_KEPT) return 'it rewrote the hook'

  return null
}
