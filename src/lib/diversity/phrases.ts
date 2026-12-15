/**
 * Wording an account's posts keep reusing: the same opening words, the same
 * signature lines ("here's the thing", "let that sink in"). The motifs in
 * ~/lib/ai/recurring-motifs count what posts are about; this counts how they
 * are put. Pure word counting: cheap, testable and the same every time.
 */

/** Words too common to make a phrase anyone would notice. */
const TRIVIAL = new Set(
  'a an the of to and in on for with is it its that this at by as be or are was from so but if then than'.split(' ')
)

/** Lower case, no links, hashtags, mentions, emoji or punctuation; apostrophes folded. */
export function phraseWords(text: string): string[] {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[#@][\p{L}\p{N}_]+/gu, ' ')
    .replace(/[‘’']/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean)
}

/** The first `n` words of an opening, for spotting the same start twice. */
export function openingKey(hook: string, n = 4): string {
  const words = phraseWords(hook).slice(0, n)
  // Too short to call a repeat: "Here's why." twice is not a habit.
  return words.length === n && words.join(' ').length >= 12 ? words.join(' ') : ''
}

/** True when two openings start with the same words. */
export function sameOpening(a: string, b: string, n = 4): boolean {
  const key = openingKey(a, n)
  return key !== '' && key === openingKey(b, n)
}

function ngrams(words: string[], min: number, max: number): Set<string> {
  const out = new Set<string>()
  for (let n = min; n <= max; n++) {
    for (let i = 0; i + n <= words.length; i++) {
      const gram = words.slice(i, i + n)
      // A phrase needs two words beyond "the", "of" and "is" to be noticed.
      if (new Set(gram.filter(w => !TRIVIAL.has(w))).size < 2) continue
      if (gram.some(w => /^\d+$/.test(w))) continue
      out.add(gram.join(' '))
    }
  }
  return out
}

export interface RecurringPhrase {
  phrase: string
  /** How many distinct pieces (ideas, or posts without one) use it. */
  count: number
}

/**
 * Phrases of three to seven words that at least `minGroups` pieces use, and at
 * least `minShare` of them. Posts of one idea are one piece (`group`), so an
 * idea's LinkedIn and X versions sharing a line is no habit. A phrase with a
 * word of `exclude` (the account's own name, products, goals) is its subject,
 * never a habit. A shorter phrase inside a longer one used as often goes.
 */
export function recurringPhrases(
  pieces: Array<{ group: string; text: string }>,
  options: { exclude?: string; minGroups?: number; minShare?: number; max?: number } = {}
): RecurringPhrase[] {
  const groups = new Map<string, Set<string>>()
  for (const { group, text } of pieces) {
    const grams = groups.get(group) ?? new Set<string>()
    for (const g of ngrams(phraseWords(text), 3, 7)) grams.add(g)
    groups.set(group, grams)
  }
  const total = groups.size
  const minGroups = Math.max(options.minGroups ?? 3, Math.ceil(total * (options.minShare ?? 0.15)))
  if (total < minGroups) return []
  const subject = new Set(
    phraseWords(options.exclude ?? '').filter(w => w.length > 3 && !TRIVIAL.has(w))
  )

  const counts = new Map<string, number>()
  for (const grams of groups.values()) {
    for (const g of grams) counts.set(g, (counts.get(g) ?? 0) + 1)
  }
  const frequent = [...counts.entries()]
    .filter(([g, n]) => n >= minGroups && !g.split(' ').some(w => subject.has(w)))
    .sort((a, b) => b[0].split(' ').length - a[0].split(' ').length)
  // A longer phrase is cut into overlapping windows; one stands for the rest.
  const trigrams = (g: string) => {
    const w = g.split(' ')
    return new Set(w.slice(0, -2).map((_, i) => w.slice(i, i + 3).join(' ')))
  }
  /** One ends with two or more words the other starts with. */
  const chained = (a: string, b: string) => {
    const x = a.split(' ')
    const y = b.split(' ')
    for (let k = Math.min(x.length, y.length) - 1; k >= 2; k--) {
      if (x.slice(-k).join(' ') === y.slice(0, k).join(' ')) return true
    }
    return false
  }
  const kept: Array<[string, number]> = []
  for (const [g, n] of frequent) {
    const own = trigrams(g)
    const overlaps = (k: string) =>
      [...trigrams(k)].some(t => own.has(t)) || chained(k, g) || chained(g, k)
    if (kept.some(([k, m]) => m >= n && overlaps(k))) continue
    kept.push([g, n])
  }
  return kept
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
    .slice(0, options.max ?? 6)
    .map(([phrase, count]) => ({ phrase, count }))
}

/** True when the text uses the phrase (as phraseWords reads both). */
export function usesPhrase(text: string, phrase: string): boolean {
  const words = phraseWords(phrase)
  if (words.length === 0) return false
  return ` ${phraseWords(text).join(' ')} `.includes(` ${words.join(' ')} `)
}
