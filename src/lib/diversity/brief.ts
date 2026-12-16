import {
  HOOK_STYLE_GUIDE,
  HOOK_STYLE_LABELS,
  hookStyleCounts,
  hookStyleOf,
  isHookStyle,
  type HookStyle
} from './hook-style'
import { recurringPhrases, type RecurringPhrase } from './phrases'
import { dominantStructure, STRUCTURE_ALTERNATIVE, POST_STRUCTURE_LABELS, type PostStructure } from './structure'

/**
 * How the next post should differ from the account's recent ones, decided in
 * code before the model writes: which opening style to use (the one the
 * recent posts used least, never one the author's preferences rule out), a
 * shape to step away from when one has taken over, and wording the posts
 * keep reusing. Asking for a different opening by listing earlier ones was
 * not enough: the model varied the words and kept the style.
 */

/** A recent post, newest first, in any format. */
export interface RecentPost {
  hook: string
  body: string
  ideaId?: string | null
}

/** Styles a brief may ask for. Story and personal openings need a real moment, so they are only read, never asked for. */
const PROFESSIONAL_STYLES: HookStyle[] = [
  'question',
  'statistic',
  'contrarian',
  'promise',
  'direct_address',
  'scene',
  'statement'
]
const CASUAL_STYLES: HookStyle[] = [
  'question',
  'contrarian',
  'promise',
  'direct_address',
  'scene',
  'pov',
  'dialogue',
  'statement'
]

/** How many recent posts the brief weighs. */
const WINDOW = 12
/** Below this many earlier posts there is no habit to vary from. */
const MIN_HISTORY = 3

export interface VarietyBrief {
  hookStyle: HookStyle | null
  fallback: HookStyle | null
  recentStyles: Array<{ style: HookStyle; count: number }>
  avoidStructure: { structure: PostStructure; count: number; of: number } | null
  phrases: RecurringPhrase[]
}

/** A stable number from a string, so a draft's choice repeats on a rerun. */
function hash(text: string): number {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0) / 4294967296
}

export function varietyBrief(input: {
  recent: RecentPost[]
  /** This post's idea: its other formats are not "recent posts" to differ from. */
  ideaId?: string | null
  casual: boolean
  /** The evidence has a figure the opening could use. */
  hasFigure: boolean
  /** Ties are broken by this, e.g. the idea id and format. */
  seed: string
  avoidStyles?: string[]
  preferStyles?: string[]
  /** The account's own subject words, never flagged as reused wording. */
  exclude?: string
}): VarietyBrief {
  const others = input.recent
    .filter(p => p.hook.trim() && (!input.ideaId || p.ideaId !== input.ideaId))
    .slice(0, WINDOW)
  const recentStyles = hookStyleCounts(others.map(p => p.hook))
  const phrases = recurringPhrases(
    others.map((p, i) => ({ group: p.ideaId || `post-${i}`, text: `${p.hook}\n${p.body}` })),
    { exclude: input.exclude, minGroups: 3, minShare: 0.25, max: 5 }
  )
  const avoidStructure = dominantStructure(others.map(p => p.body))
  if (others.length < MIN_HISTORY) {
    return { hookStyle: null, fallback: null, recentStyles, avoidStructure, phrases }
  }

  const avoid = new Set((input.avoidStyles ?? []).filter(isHookStyle))
  const prefer = new Set((input.preferStyles ?? []).filter(isHookStyle))
  const allowed = (input.casual ? CASUAL_STYLES : PROFESSIONAL_STYLES).filter(
    s => !avoid.has(s) && (s !== 'statistic' || input.hasFigure)
  )
  const used = new Map(recentStyles.map(r => [r.style, r.count]))
  const lastTwo = new Set(others.slice(0, 2).map(p => hookStyleOf(p.hook)))
  const scored = allowed
    .map(style => ({
      style,
      score:
        (used.get(style) ?? 0) +
        (lastTwo.has(style) ? 2 : 0) -
        (prefer.has(style) ? 1.5 : 0) +
        hash(`${input.seed}:${style}`) * 0.9
    }))
    .sort((a, b) => a.score - b.score)
  return {
    hookStyle: scored[0]?.style ?? null,
    fallback: scored[1]?.style ?? null,
    recentStyles,
    avoidStructure,
    phrases
  }
}

/** The brief as prompt lines; '' when there is nothing to vary from. */
export function renderVarietyBrief(brief: VarietyBrief): string {
  const lines: string[] = []
  if (brief.hookStyle) {
    const recent = brief.recentStyles
      .slice(0, 4)
      .map(r => `${HOOK_STYLE_LABELS[r.style].toLowerCase()} ×${r.count}`)
      .join(', ')
    lines.push(
      `OPENING STYLE FOR THIS POST: open with ${HOOK_STYLE_GUIDE[brief.hookStyle]}. Keep the hook concept's point, but deliver it this way.${
        brief.fallback
          ? ` If this idea cannot honestly open that way without inventing something, open with ${HOOK_STYLE_GUIDE[brief.fallback]} instead.`
          : ''
      }${recent ? ` (The author's recent posts opened with: ${recent}.)` : ''}`
    )
  }
  if (brief.avoidStructure) {
    const { structure, count, of } = brief.avoidStructure
    lines.push(
      `SHAPE: ${count} of the author's last ${of} posts were written as ${POST_STRUCTURE_LABELS[structure].toLowerCase()}. Unless this idea truly needs that shape, write this one as ${STRUCTURE_ALTERNATIVE[structure]}.`
    )
  }
  if (brief.phrases.length > 0) {
    lines.push(
      `WORDING THE RECENT POSTS KEEP REUSING — do not use any of it here: ${brief.phrases.map(p => `"${p.phrase}"`).join(', ')}.`
    )
  }
  return lines.join('\n')
}
