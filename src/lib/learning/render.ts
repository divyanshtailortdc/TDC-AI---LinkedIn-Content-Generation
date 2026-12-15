import { surfacesOf } from './merge'
import {
  PREFERENCE_CATEGORIES,
  PREFERENCE_CATEGORY_LABELS,
  type LearnedRule,
  type LearningContext,
  type LearningSignalKind,
  type LearningSurface
} from './types'

/**
 * The author's learned preferences as prompt text, for one surface (ideas,
 * posts, blogs) and platform. Rules that apply are listed by category; what
 * the author asked for in words but only once is listed apart, softly, so it
 * shapes the next piece without being taken as a standing rule.
 */

/** At most this many said-once notes; the newest first. */
const MAX_SOFT = 4

/** Which kinds of recent feedback each surface reads. */
const RECENT_KINDS: Record<LearningSurface, LearningSignalKind[]> = {
  ideas: ['idea_rejected', 'post_rejected'],
  posts: ['post_instruction', 'post_rejected'],
  blogs: ['blog_instruction']
}

const appliesTo = (rule: LearnedRule, surface: LearningSurface, platform: string | null) =>
  surfacesOf(rule).includes(surface) &&
  (rule.platforms.length === 0 || (platform !== null && rule.platforms.includes(platform)))

/** The active rules for a surface and platform ('blog' for blogs; null: unscoped only). */
export function rulesFor(
  learning: LearningContext | undefined,
  surface: LearningSurface,
  platform: string | null
): LearnedRule[] {
  if (!learning?.enabled) return []
  return learning.rules.filter(r => r.status === 'active' && appliesTo(r, surface, platform))
}

/** Phrases the author's preferences say never to write, for the checks. */
export function phrasesToAvoid(
  learning: LearningContext | undefined,
  surface: LearningSurface,
  platform: string | null
): string[] {
  return rulesFor(learning, surface, platform)
    .map(r => r.data.phrase?.trim())
    .filter((p): p is string => !!p)
}

/** Opening styles the preferences rule out or favour (~/lib/diversity/brief). */
export function hookStylePreferences(
  learning: LearningContext | undefined,
  platform: string | null
): { avoid: string[]; prefer: string[] } {
  const rules = rulesFor(learning, 'posts', platform)
  return {
    avoid: [...new Set(rules.flatMap(r => r.data.avoidHookStyles ?? []))],
    prefer: [...new Set(rules.flatMap(r => r.data.preferHookStyles ?? []))]
  }
}

/** What the author said once, in words: candidates from words, and undistilled notes. */
function softNotes(
  learning: LearningContext,
  surface: LearningSurface,
  platform: string | null,
  firm: LearnedRule[]
): string[] {
  const candidates = learning.rules
    .filter(r => r.status === 'candidate' && r.fromWords && appliesTo(r, surface, platform))
    .map(r => r.rule)
  const recent = learning.recent
    .filter(n => RECENT_KINDS[surface].includes(n.kind))
    .filter(n => !n.platform || !platform || n.platform === platform || surface === 'ideas')
    .map(n => `"${n.note.replace(/\s+/g, ' ').trim().slice(0, 240)}"`)
  const firmText = firm.map(r => r.rule.toLowerCase())
  return [...new Set([...recent, ...candidates])]
    .filter(note => !firmText.includes(note.toLowerCase()))
    .slice(0, MAX_SOFT)
}

/**
 * The block, or '' when nothing was learned for this surface. `platform` is
 * a platform id, 'blog', or null for ideas meant for no one platform.
 */
export function renderLearnedBlock(
  learning: LearningContext | undefined,
  surface: LearningSurface,
  platform: string | null,
  /**
   * Only the rules for this platform alone, with no said-once notes: for a
   * prompt whose shared instructions already carry the rest.
   */
  options: { scopedOnly?: boolean } = {}
): string {
  if (!learning?.enabled) return ''
  const rules = rulesFor(learning, surface, platform).filter(
    r => !options.scopedOnly || r.platforms.length > 0
  )
  const soft = options.scopedOnly ? [] : softNotes(learning, surface, platform, rules)
  if (rules.length === 0 && soft.length === 0) return ''

  const what = surface === 'ideas' ? 'ideas' : surface === 'blogs' ? 'blogs and articles' : 'posts'
  const sections: string[] = []
  if (rules.length > 0) {
    const grouped = PREFERENCE_CATEGORIES.flatMap(category => {
      const own = rules.filter(r => r.category === category)
      return own.length > 0
        ? [`${PREFERENCE_CATEGORY_LABELS[category]}:\n${own.map(r => `- ${r.rule}`).join('\n')}`]
        : []
    })
    sections.push(
      `WHAT THIS AUTHOR HAS TAUGHT US — learned from their own edits, rewrite requests and verdicts on earlier ${what}. Follow every one: they outrank the general style guidance above, never the truth rules or guardrails.\n${grouped.join('\n')}`
    )
  }
  if (soft.length > 0) {
    sections.push(
      `SAID ONCE — the author asked for this on one earlier piece; follow it unless this ${surface === 'ideas' ? 'idea' : 'piece'} is clearly different:\n${soft.map(s => `- ${s}`).join('\n')}`
    )
  }
  return sections.join('\n\n')
}
