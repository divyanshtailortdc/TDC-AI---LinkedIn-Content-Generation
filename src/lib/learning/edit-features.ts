import { hookStyleOf } from '~/lib/diversity/hook-style'
import { phraseWords } from '~/lib/diversity/phrases'
import type { EditFeatures, EditHunk } from './types'

/**
 * What an author changed in a text the model wrote, measured in code: how
 * much, which passages, which phrases they cut, and the counts the patterns
 * (./patterns) compare across edits. Pure and cheap; the model only ever
 * reads the hunks (./distill).
 */

const MAX_WORDS = 4000
const MAX_HUNKS = 6
const HUNK_CHARS = 320
const MAX_PHRASES = 30
/** Cut runs kept per edit for matching across edits. */
const MAX_CUT = 80

const EMOJI = /\p{Extended_Pictographic}/gu
const HASHTAG = /(?:^|\s)#[\p{L}\p{N}_]+/gu
const LIST_LINE = /^\s*(?:[-*•–▪►✅✔☑→]|\d+[.)])\s*\S/gmu
const SINGULAR = /\b(?:i|me|my|mine|myself|i['’](?:m|ve|d|ll))\b/gi
const PLURAL = /\b(?:we|us|our|ours|ourselves|we['’](?:re|ve|d|ll))\b/gi

const count = (text: string, pattern: RegExp) => (text.match(pattern) ?? []).length

/** Words that make a two-word phrase too ordinary to be a habit on its own. */
const ORDINARY = new Set(
  `a an the of to and in on for with is it its that this at by as be or are was from so but if then than
  i me my we us our you your they them their he she his her who what which there here not no just very
  can will would could should do does did have has had more most some any all each every one two`.split(/\s+/)
)

/** Sentences, with list items and line breaks as their own sentences. */
export function sentencesOf(text: string): string[] {
  return text
    .split(/\n+/)
    .flatMap(line => line.split(/(?<=[.!?…])\s+/))
    .map(s => s.trim())
    .filter(Boolean)
}

const normSentence = (s: string) => phraseWords(s).join(' ')

/** The longest common subsequence's length, in two rows of memory. */
function lcsLength<T>(a: T[], b: T[]): number {
  if (a.length === 0 || b.length === 0) return 0
  let prev = new Int32Array(b.length + 1)
  let curr = new Int32Array(b.length + 1)
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      curr[j] = a[i - 1] === b[j - 1] ? prev[j - 1]! + 1 : Math.max(prev[j]!, curr[j - 1]!)
    }
    ;[prev, curr] = [curr, prev]
    curr.fill(0)
  }
  return prev[b.length]!
}

/** Share of words changed between two texts, 0 (same) to 1 (nothing kept). */
export function changeRatio(before: string, after: string): number {
  const a = phraseWords(before).slice(0, MAX_WORDS)
  const b = phraseWords(after).slice(0, MAX_WORDS)
  if (a.length + b.length === 0) return 0
  const kept = lcsLength(a, b)
  return Math.round((1 - (2 * kept) / (a.length + b.length)) * 1000) / 1000
}

/**
 * The passages that changed, sentence by sentence: each run of sentences the
 * author removed or rewrote, beside what replaced it. A sentence moved
 * elsewhere counts as removed and added.
 */
export function diffHunks(before: string, after: string): EditHunk[] {
  const a = sentencesOf(before)
  const b = sentencesOf(after)
  const na = a.map(normSentence)
  const nb = b.map(normSentence)
  // Full table: sentence counts are small (a long blog is a few hundred).
  const table: number[][] = Array.from({ length: a.length + 1 }, () =>
    new Array<number>(b.length + 1).fill(0)
  )
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i]![j] =
        na[i] === nb[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!)
    }
  }
  const hunks: EditHunk[] = []
  let removed: string[] = []
  let added: string[] = []
  const flush = () => {
    if (removed.length || added.length) {
      hunks.push({
        before: removed.join(' ').slice(0, HUNK_CHARS),
        after: added.join(' ').slice(0, HUNK_CHARS)
      })
    }
    removed = []
    added = []
  }
  let i = 0
  let j = 0
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && na[i] === nb[j]) {
      flush()
      i++
      j++
    } else if (j >= b.length || (i < a.length && table[i + 1]![j]! >= table[i]![j + 1]!)) {
      removed.push(a[i]!)
      i++
    } else {
      added.push(b[j]!)
      j++
    }
  }
  flush()
  return hunks
}

function wordSet(text: string): Set<string> {
  return new Set(phraseWords(text))
}

function overlap(a: string, b: string): number {
  const x = wordSet(a)
  const y = wordSet(b)
  if (x.size === 0 || y.size === 0) return 0
  let shared = 0
  for (const w of x) if (y.has(w)) shared++
  return shared / Math.min(x.size, y.size)
}

function phrases(text: string): Set<string> {
  const words = phraseWords(text)
  const out = new Set<string>()
  for (let n = 2; n <= 5; n++) {
    for (let i = 0; i + n <= words.length; i++) {
      const gram = words.slice(i, i + n)
      if (gram.some(w => /^\d+$/.test(w))) continue
      const notable = gram.filter(w => !ORDINARY.has(w))
      // Two words need both to be notable ("game changer"); longer ones one.
      if (n === 2 ? notable.length < 2 : notable.length < 1) continue
      out.add(gram.join(' '))
    }
  }
  return out
}

/**
 * A run of words without ordinary words at its ends ("a game changer for"
 * is "game changer"); '' when fewer than two words are left.
 */
function coreOf(words: string[]): string {
  let i = 0
  let j = words.length
  while (i < j && ORDINARY.has(words[i]!)) i++
  while (j > i && ORDINARY.has(words[j - 1]!)) j--
  return j - i >= 2 ? words.slice(i, j).join(' ') : ''
}

/** Every distinctive run of two to five words in a phrase, normalised. */
export function phraseCores(text: string): string[] {
  const words = phraseWords(text)
  const out = new Set<string>()
  for (let n = 2; n <= 5; n++) {
    for (let i = 0; i + n <= words.length; i++) {
      const gram = words.slice(i, i + n)
      if (gram.some(w => /^\d+$/.test(w))) continue
      const core = coreOf(gram)
      if (core) out.add(core)
    }
  }
  return [...out]
}

/** Distinctive runs of words cut from kept sentences, normalised (EditFeatures.cut). */
function cutCores(hunks: EditHunk[], after: string): string[] {
  const other = ` ${phraseWords(after).join(' ')} `
  const found = new Set<string>()
  for (const hunk of hunks) {
    if (!hunk.before || !hunk.after || overlap(hunk.before, hunk.after) < 0.4) continue
    for (const core of phraseCores(hunk.before)) {
      if (!other.includes(` ${core} `)) found.add(core)
    }
  }
  return [...found].slice(0, MAX_CUT)
}

/**
 * Phrases the author cut from sentences they otherwise kept, and never wrote
 * anywhere in the text after: a surgical cut is the clearest sign of a
 * phrase they do not want. Rewritten or deleted sentences say less, so
 * their wording is not counted. Shorter phrases inside a longer cut go.
 */
function cutPhrases(hunks: EditHunk[], before: string, after: string, direction: 'removed' | 'added'): string[] {
  const other = ` ${phraseWords(direction === 'removed' ? after : before).join(' ')} `
  const found = new Set<string>()
  for (const hunk of hunks) {
    if (!hunk.before || !hunk.after || overlap(hunk.before, hunk.after) < 0.4) continue
    const from = direction === 'removed' ? hunk.before : hunk.after
    for (const p of phrases(from)) {
      if (!other.includes(` ${p} `)) found.add(p)
    }
  }
  const sorted = [...found].sort((x, y) => y.split(' ').length - x.split(' ').length)
  const kept: string[] = []
  for (const p of sorted) {
    if (kept.some(longer => ` ${longer} `.includes(` ${p} `))) continue
    kept.push(p)
  }
  const source = direction === 'removed' ? before : after
  return kept.slice(0, MAX_PHRASES).map(p => surfaceOf(p, source))
}

/**
 * A phrase as the text wrote it ("here's the thing" for "heres the thing"),
 * so a rule quotes the author's words; the normalised form when not found.
 */
export function surfaceOf(phrase: string, text: string): string {
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = phrase
    .split(' ')
    .map(word => word.split('').map(escape).join("['’]?"))
    .join('[^\\p{L}\\p{N}]+')
  const found = new RegExp(`(?<![\\p{L}\\p{N}])${pattern}(?![\\p{L}\\p{N}])`, 'iu').exec(text)
  return found ? found[0].replace(/\s+/g, ' ').toLowerCase() : phrase
}

/** The words that differ between two texts, as written (case kept). */
function changedTokens(before: string, after: string): string[] {
  const tokens = (t: string) => t.split(/\s+/).map(w => w.replace(/^[^\p{L}\p{N}#@]+|[^\p{L}\p{N}%]+$/gu, '')).filter(Boolean)
  const bag = new Map<string, number>()
  for (const w of tokens(before)) bag.set(w, (bag.get(w) ?? 0) + 1)
  const changed: string[] = []
  for (const w of tokens(after)) {
    const n = bag.get(w) ?? 0
    if (n > 0) bag.set(w, n - 1)
    else changed.push(w)
  }
  for (const [w, n] of bag) for (let k = 0; k < n; k++) changed.push(w)
  return changed
}

/** A figure, a link, a handle or a capitalised name. */
const FACT_TOKEN = /^(?:.*\d.*|https?:.*|www\..*|[@#].+|\p{Lu}[\p{L}'’-]*)$/u

/** The features of one edit. `hook`s are the openings; for a blog, its first sentence. */
export function editFeatures(
  before: { hook: string; body: string },
  after: { hook: string; body: string }
): EditFeatures {
  const textBefore = `${before.hook}\n\n${before.body}`.trim()
  const textAfter = `${after.hook}\n\n${after.body}`.trim()
  const ratio = changeRatio(textBefore, textAfter)
  const hunks = diffHunks(textBefore, textAfter)
  const changed = changedTokens(textBefore, textAfter)
  const changedWords = changed.filter(w => /[\p{L}\p{N}]/u.test(w))
  // Emoji, hashtags, "!" and list markers are not words, so an edit that
  // only takes out emoji changes no word, and is not trivial for that.
  const formatting =
    count(textBefore, EMOJI) !== count(textAfter, EMOJI) ||
    count(textBefore, HASHTAG) !== count(textAfter, HASHTAG) ||
    count(textBefore, /!/g) !== count(textAfter, /!/g) ||
    count(textBefore, LIST_LINE) !== count(textAfter, LIST_LINE)
  const trivial =
    !formatting &&
    (phraseWords(textBefore).join(' ') === phraseWords(textAfter).join(' ') ||
      changedWords.length <= 2 ||
      ratio < 0.02)
  const factual =
    !trivial &&
    changedWords.length > 0 &&
    changedWords.length <= 12 &&
    changedWords.every(w => FACT_TOKEN.test(w))
  return {
    changeRatio: ratio,
    hookChanged: phraseWords(before.hook).join(' ') !== phraseWords(after.hook).join(' '),
    charsBefore: textBefore.length,
    charsAfter: textAfter.length,
    emojiBefore: count(textBefore, EMOJI),
    emojiAfter: count(textAfter, EMOJI),
    hashtagsBefore: count(textBefore, HASHTAG),
    hashtagsAfter: count(textAfter, HASHTAG),
    exclaimBefore: count(textBefore, /!/g),
    exclaimAfter: count(textAfter, /!/g),
    bulletsBefore: count(textBefore, LIST_LINE),
    bulletsAfter: count(textAfter, LIST_LINE),
    singularBefore: count(textBefore, SINGULAR),
    singularAfter: count(textAfter, SINGULAR),
    pluralBefore: count(textBefore, PLURAL),
    pluralAfter: count(textAfter, PLURAL),
    hookStyleBefore: hookStyleOf(before.hook || before.body),
    hookStyleAfter: hookStyleOf(after.hook || after.body),
    removed: trivial ? [] : cutPhrases(hunks, textBefore, textAfter, 'removed'),
    added: trivial ? [] : cutPhrases(hunks, textBefore, textAfter, 'added'),
    cut: trivial ? [] : cutCores(hunks, textAfter),
    hunks: hunks.slice(0, MAX_HUNKS),
    trivial,
    factual
  }
}
