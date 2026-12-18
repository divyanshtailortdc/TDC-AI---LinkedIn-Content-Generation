/**
 * Hashtags as posts store them (a word each, no #) and as text holds them.
 * Shared by everything that writes a post (from an idea, from media, from
 * earlier versions) and by what shows one (./post-text formatHashtags), so a
 * tag is read the same way everywhere.
 */

/**
 * One hashtag from what was written for it: several words become one in
 * CamelCase ("order tracking" → OrderTracking), so screen readers and
 * readers see the words, and only letters and digits are kept.
 */
function hashtagWord(raw: string): string {
  const parts = raw.trim().split(/[\s_-]+/).filter(Boolean)
  const joined =
    parts.length > 1
      ? parts.map(p => p.charAt(0).toUpperCase() + p.slice(1)).join('')
      : (parts[0] ?? '')
  return joined.replace(/[^\p{L}\p{N}\p{M}_]/gu, '')
}

/** A word already written as a tag: CamelCase or mixed case inside it ("OrderTracking", "eCommerce", "SaaS"). */
const CASED_TAG = /\p{Ll}\p{Lu}/u

/**
 * One stored item as the tags it holds: split at #, commas and semicolons,
 * and at spaces when its words are already tags of their own
 * ("OrderTracking CustomerExperience" is two tags, where "order tracking"
 * is one, OrderTracking).
 */
export function splitTags(raw: string): string[] {
  return raw.split(/[#,;]+/).flatMap(part => {
    const words = part.trim().split(/\s+/).filter(Boolean)
    return words.length > 1 && words.some(word => CASED_TAG.test(word))
      ? words
      : [part]
  })
}

/**
 * Hashtags as stored: no #, letters and digits only, each once, at most
 * `max`. Several tags sent as one ("#AI #SaaS", "AI, SaaS",
 * "OrderTracking CustomerExperience") are split, and a tag with no letter
 * ("#1") is no hashtag.
 */
export function cleanHashtags(tags: readonly string[], max: number): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const part of tags.flatMap(splitTags)) {
    if (out.length >= max) break
    const word = hashtagWord(part)
    if (!word || !/\p{L}/u.test(word) || seen.has(word.toLowerCase())) continue
    seen.add(word.toLowerCase())
    out.push(word)
  }
  return out
}

/** A hashtag in text: # and a word with a letter in it. */
const TAG_IN_TEXT = /#(?=[\p{N}_]*\p{L})[\p{L}\p{N}\p{M}_]+/gu
/** A run of hashtags ending the text, on the last line or after the last sentence. */
const TRAILING_TAGS =
  /(?:^|\s)((?:#(?=[\p{N}_]*\p{L})[\p{L}\p{N}\p{M}_]+[\s,]*)+)$/u

/**
 * Hashtags written into the text instead of the hashtags field: a run of
 * them ending the text (on its own line, after a finished sentence, or two
 * tags or more) is taken out and returned, to join the others; tags glued
 * together ("#AI#SaaS") are spaced. A tag a sentence ends on ("proud of the
 * team at #TDC") and tags inside a sentence stay where they are.
 */
export function tagsOutOfText(text: string): { text: string; tags: string[] } {
  const spaced = text
    .replace(/(#[\p{L}\p{N}\p{M}_]+)(?=#)/gu, '$1 ')
    .replace(/([.?!:;,)])(?=#(?=[\p{N}_]*\p{L}))/gu, '$1 ')
  const trailing = TRAILING_TAGS.exec(spaced)
  if (!trailing) return { text: spaced, tags: [] }
  const tags = (trailing[1]!.match(TAG_IN_TEXT) ?? []).map(tag => tag.slice(1))
  const before = spaced.slice(0, trailing.index)
  const apart =
    tags.length >= 2 ||
    !before.trim() ||
    /\n\s*$/.test(before + trailing[0].match(/^\s*/)![0]) ||
    /[.?!…:)]$/.test(before.trimEnd())
  if (!apart) return { text: spaced, tags: [] }
  return { text: before.trimEnd(), tags }
}
