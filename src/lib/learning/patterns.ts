import { HOOK_STYLE_GUIDE, hookStyleOf, isHookStyle, type HookStyle } from '~/lib/diversity/hook-style'
import { phraseWords } from '~/lib/diversity/phrases'
import { getPlatform, isPlatformId } from '~/lib/platforms'
import { phraseCores, surfaceOf } from './edit-features'
import type { EditFeatures, PreferenceCategory, PreferenceData } from './types'

/**
 * Habits counted in code across an author's edits, with no model: a phrase
 * they cut from several posts, posts they shorten again and again, emoji or
 * hashtags they keep taking out, an opening style they keep rewriting. Each
 * needs the same change on at least two different pieces, and none the
 * other way, so one edit never becomes a rule.
 */

/** An opening style, as a rule ruling it out names it. */
const AVOID_WORDS: Record<HookStyle, string> = {
  question: 'a question',
  statistic: 'a figure or statistic',
  contrarian: 'a contrarian claim',
  promise: 'a promise of what the post gives ("3 ways to…")',
  story: 'a story moment',
  personal: 'a personal confession ("I used to…")',
  dialogue: 'a quote',
  direct_address: 'a line addressing the reader as "you"',
  scene: 'a scene',
  pov: 'a "POV:" line',
  statement: 'a plain statement'
}

/** An edit, as the patterns read it. */
export interface PatternEdit {
  signalId: string
  /** The post, blog or idea edited; one piece counts once. */
  subjectId: string
  /** A platform id, or 'blog'. */
  platform: string
  features: EditFeatures
}

export interface PatternRule {
  /** Stable, so the same habit updates its preference rather than adding one. */
  key: string
  category: PreferenceCategory
  rule: string
  platforms: string[]
  data: PreferenceData
  signals: string[]
  subjects: string[]
}

const MIN_PIECES = 2
/** Length is noisy: one more piece, and three in four the same way. */
const MIN_LENGTH_PIECES = 3
const LENGTH_AGREEMENT = 0.75
const LENGTH_MIN_CHANGE = 0.1
const MAX_PHRASES = 10

const platformName = (platform: string) =>
  platform === 'blog' ? 'blog' : isPlatformId(platform) ? getPlatform(platform).name : platform

const subjectsOf = (edits: PatternEdit[]) => [...new Set(edits.map(e => e.subjectId))]

/** The platform when all the evidence is from one, else every platform. */
const scopeOf = (edits: PatternEdit[]) => {
  const platforms = [...new Set(edits.map(e => e.platform))]
  return platforms.length === 1 ? platforms : []
}

const onPlatform = (platforms: string[]) =>
  platforms.length === 1 && platforms[0] !== 'blog' ? ` on ${platformName(platforms[0]!)}` : ''

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
}

/** A change made on at least two pieces, and the opposite on none. */
function oneWay(
  edits: PatternEdit[],
  towards: (f: EditFeatures) => boolean,
  away: (f: EditFeatures) => boolean
): PatternEdit[] | null {
  const yes = edits.filter(e => towards(e.features))
  const no = edits.filter(e => away(e.features))
  return subjectsOf(yes).length >= MIN_PIECES && no.length === 0 ? yes : null
}

function rule(
  key: string,
  category: PreferenceCategory,
  text: string,
  evidence: PatternEdit[],
  platforms: string[],
  data: PreferenceData = {}
): PatternRule {
  return {
    key,
    category,
    rule: text,
    platforms,
    data,
    signals: evidence.map(e => e.signalId),
    subjects: subjectsOf(evidence)
  }
}

function perPlatform(edits: PatternEdit[]): Map<string, PatternEdit[]> {
  const by = new Map<string, PatternEdit[]>()
  for (const e of edits) by.set(e.platform, [...(by.get(e.platform) ?? []), e])
  return by
}

/**
 * Every habit the edits show. `exclude` is text whose words are the account's
 * subject (its name, products, goals): a phrase with one of them is never
 * flagged, however often it is cut. `confirmedHooks` are openings of posts
 * the author approved as the model wrote them: an opening style approved
 * that way on two posts is never learned as one to avoid.
 */
export function findPatterns(
  all: PatternEdit[],
  options: {
    exclude?: string
    confirmedHooks?: Array<{ subjectId: string; platform: string; hook: string }>
  } = {}
): PatternRule[] {
  const edits = all.filter(e => !e.features.trivial && !e.features.factual)
  const posts = edits.filter(e => e.platform !== 'blog')
  const out: PatternRule[] = []

  for (const [platform, group] of perPlatform(posts)) {
    const where = onPlatform([platform])
    // Length, from edits that changed it by a tenth or more.
    const sized = group.filter(
      e =>
        e.features.charsBefore > 0 &&
        Math.abs(e.features.charsAfter - e.features.charsBefore) / e.features.charsBefore >= LENGTH_MIN_CHANGE
    )
    if (subjectsOf(sized).length >= MIN_LENGTH_PIECES) {
      const changes = sized.map(e => (e.features.charsAfter - e.features.charsBefore) / e.features.charsBefore)
      const shorter = sized.filter((_, i) => changes[i]! < 0)
      const longer = sized.filter((_, i) => changes[i]! > 0)
      const change = median(changes)
      const pct = Math.round(Math.abs(change) * 20) * 5
      if (shorter.length / sized.length >= LENGTH_AGREEMENT && pct >= 10) {
        out.push(
          rule(`length:${platform}`, 'length', `Write posts${where} about ${pct}% shorter than the usual length: cut anything that does not move the point forward.`, shorter, [platform], { lengthChange: Math.round(change * 100) / 100 })
        )
      } else if (longer.length / sized.length >= LENGTH_AGREEMENT && pct >= 10) {
        out.push(
          rule(`length:${platform}`, 'length', `Write posts${where} about ${pct}% longer than the usual length, with more detail and examples.`, longer, [platform], { lengthChange: Math.round(change * 100) / 100 })
        )
      }
    }

    const emojiOut = oneWay(group, f => f.emojiAfter < f.emojiBefore, f => f.emojiAfter > f.emojiBefore)
    if (emojiOut) {
      const none = emojiOut.every(e => e.features.emojiAfter === 0)
      out.push(rule(`emoji:${platform}`, 'formatting', none ? `Use no emoji${where}.` : `Use fewer emoji${where}: one or two at most.`, emojiOut, [platform]))
    }
    const emojiIn = oneWay(group, f => f.emojiAfter > f.emojiBefore, f => f.emojiAfter < f.emojiBefore)
    if (emojiIn) {
      out.push(rule(`emoji:${platform}`, 'formatting', `Add an emoji or two${where} where they fit the line.`, emojiIn, [platform]))
    }

    const tagsOut = oneWay(group, f => f.hashtagsAfter < f.hashtagsBefore, f => f.hashtagsAfter > f.hashtagsBefore)
    if (tagsOut) {
      const none = tagsOut.every(e => e.features.hashtagsAfter === 0)
      out.push(rule(`hashtags:${platform}`, 'formatting', none ? `Use no hashtags${where}.` : `Use fewer hashtags${where}.`, tagsOut, [platform]))
    }
    const tagsIn = oneWay(group, f => f.hashtagsAfter > f.hashtagsBefore, f => f.hashtagsAfter < f.hashtagsBefore)
    if (tagsIn) {
      out.push(rule(`hashtags:${platform}`, 'formatting', `Add a few relevant hashtags${where}.`, tagsIn, [platform]))
    }
  }

  const exclaim = oneWay(edits, f => f.exclaimAfter < f.exclaimBefore, f => f.exclaimAfter > f.exclaimBefore)
  if (exclaim) {
    out.push(rule('exclaim', 'formatting', 'Use no exclamation marks.', exclaim, []))
  }

  const unlisted = oneWay(posts, f => f.bulletsBefore >= 3 && f.bulletsAfter === 0, f => f.bulletsBefore === 0 && f.bulletsAfter >= 3)
  if (unlisted) {
    out.push(rule('bullets', 'structure', 'Do not use bullet or numbered lists; write the points as short connected paragraphs.', unlisted, scopeOf(unlisted)))
  }
  const listed = oneWay(posts, f => f.bulletsBefore === 0 && f.bulletsAfter >= 3, f => f.bulletsBefore >= 3 && f.bulletsAfter === 0)
  if (listed) {
    out.push(rule('bullets', 'structure', 'When a post makes several separate points, set them out as a short list.', listed, scopeOf(listed)))
  }

  const toWe = oneWay(edits, f => f.singularAfter < f.singularBefore && f.pluralAfter > f.pluralBefore, f => f.singularAfter > f.singularBefore && f.pluralAfter < f.pluralBefore)
  if (toWe) out.push(rule('person', 'wording', 'Write as "we", the team, not as "I".', toWe, []))
  const toI = oneWay(edits, f => f.singularAfter > f.singularBefore && f.pluralAfter < f.pluralBefore, f => f.singularAfter < f.singularBefore && f.pluralAfter > f.pluralBefore)
  if (toI) out.push(rule('person', 'wording', 'Write as "I", in the first person, not as "we".', toI, []))

  // Openings the author keeps rewriting into another style.
  const restyled = posts.filter(
    e => e.features.hookChanged && e.features.hookStyleBefore !== e.features.hookStyleAfter
  )
  const styles = new Set(restyled.flatMap(e => [e.features.hookStyleBefore, e.features.hookStyleAfter]))
  for (const style of styles) {
    if (!isHookStyle(style) || style === 'statement') continue
    const away = restyled.filter(e => e.features.hookStyleBefore === style)
    const towards = restyled.filter(e => e.features.hookStyleAfter === style)
    const platformsAway = scopeOf(away)
    const approvedAsWritten = new Set(
      (options.confirmedHooks ?? [])
        .filter(h => platformsAway.length === 0 || platformsAway.includes(h.platform))
        .filter(h => hookStyleOf(h.hook) === style)
        .map(h => h.subjectId)
    ).size
    if (subjectsOf(away).length >= MIN_PIECES && towards.length === 0 && approvedAsWritten < MIN_PIECES) {
      const platforms = platformsAway
      out.push(rule(`hook-avoid:${style}`, 'hook', `Do not open${onPlatform(platforms)} with ${AVOID_WORDS[style]}.`, away, platforms, { avoidHookStyles: [style] }))
    }
    if (subjectsOf(towards).length >= MIN_PIECES && away.length === 0) {
      const platforms = scopeOf(towards)
      out.push(rule(`hook-prefer:${style}`, 'hook', `Favour openings${onPlatform(platforms)} with ${HOOK_STYLE_GUIDE[style]}.`, towards, platforms, { preferHookStyles: [style] }))
    }
  }

  // Phrases cut from at least two pieces and written back into none.
  // Edits keep phrases as written; they are compared normalised.
  // Each edit's distinctive cut runs (EditFeatures.cut), so "has been a
  // game-changer" and "is a game-changer" meet on "game changer"; feedback
  // read before those were kept has only its longest phrases.
  const keyOf = (p: string) => phraseWords(p).join(' ')
  const subject = new Set(phraseWords(options.exclude ?? '').filter(w => w.length > 3))
  const addedAnywhere = new Set(edits.flatMap(e => e.features.added.flatMap(phraseCores)))
  const cutBy = new Map<string, PatternEdit[]>()
  const written = new Map<string, string>()
  for (const e of edits) {
    const keys = e.features.cut ?? e.features.removed.map(keyOf)
    const surfaces = e.features.removed.join(' | ')
    for (const key of new Set(keys)) {
      if (!key) continue
      cutBy.set(key, [...(cutBy.get(key) ?? []), e])
      if (!written.has(key)) written.set(key, surfaceOf(key, surfaces))
    }
  }
  const phrases = [...cutBy.entries()]
    .filter(([p, by]) => subjectsOf(by).length >= MIN_PIECES && !addedAnywhere.has(p) && !p.split(' ').some(w => subject.has(w)))
    .sort((a, b) => subjectsOf(b[1]).length - subjectsOf(a[1]).length || b[0].length - a[0].length)
  const keptPhrases: string[] = []
  for (const [p, by] of phrases) {
    if (keptPhrases.length >= MAX_PHRASES) break
    // "the thing" goes when "here's the thing" is already kept.
    if (keptPhrases.some(k => ` ${k} `.includes(` ${p} `) || ` ${p} `.includes(` ${k} `))) continue
    keptPhrases.push(p)
    const phrase = written.get(p) ?? p
    out.push(rule(`phrase:${p}`, 'wording', `Never write "${phrase}" or anything close to it.`, by, [], { phrase }))
  }

  return out
}
