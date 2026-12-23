import { getPlatform } from '@/lib/platforms'
import type { LessonKind, PerformanceContext, PlatformPerformance } from './types'

/**
 * What the identity's results taught, as prompt text: for ideas (what to
 * write about, on every platform with results) and for one platform's posts
 * (how to write it). Empty when nothing was learned, so prompts without
 * results stay exactly as they were. The author's own preferences outrank
 * these: results say what reached people, the author says what they want.
 */

/** What ideas are shaped by; the rest is how a post is written. */
const IDEA_KINDS: ReadonlySet<LessonKind> = new Set(['topic', 'angle', 'format', 'tone'])

/** Measured facts a writer can act on (timing is the schedule's business). */
const IDEA_FACTS = ['post type']
const POST_FACTS = ['post type', 'length', 'opening']

const factsFor = (p: PlatformPerformance, dims: string[]) =>
  p.facts.filter(f => dims.some(d => f.startsWith(`${d}:`)))

const lessonLine = (l: { direction: 'do' | 'avoid'; lesson: string }) =>
  `- ${l.direction === 'do' ? 'Do' : 'Avoid'}: ${l.lesson}`

/**
 * For ideation: per platform with results, the topic, angle, format and tone
 * lessons and how post types did. `platforms` narrows it (null: every one).
 */
export function renderPerformanceForIdeas(
  performance: PerformanceContext | undefined,
  platforms: readonly string[] | null = null
): string {
  if (!performance) return ''
  const sections = performance.platforms
    .filter(p => !platforms || platforms.includes(p.platform))
    .flatMap(p => {
      const lessons = p.lessons.filter(l => IDEA_KINDS.has(l.kind))
      const facts = factsFor(p, IDEA_FACTS)
      if (lessons.length === 0 && facts.length === 0) return []
      return [
        [
          `${getPlatform(p.platform).name} (${p.postsWithResults} posts with results):`,
          ...lessons.map(lessonLine),
          ...facts.map(f => `- Measured: ${f}`)
        ].join('\n')
      ]
    })
  if (sections.length === 0) return ''
  return `WHAT THIS AUDIENCE RESPONDED TO — learned from the results of this account's published posts, each compared with the account's own usual results. Lean towards what worked and away from what fell flat, with new subjects and examples, never the same posts again. The author's own preferences outrank these:\n${sections.join('\n\n')}`
}

/**
 * For writing one platform's post: every lesson for that platform, how post
 * types, lengths and openings did, and the openings of its best posts (for
 * their shape, never their words).
 */
export function renderPerformanceForPosts(
  performance: PerformanceContext | undefined,
  platform: string | null
): string {
  if (!performance || !platform) return ''
  const p = performance.platforms.find(x => x.platform === platform)
  if (!p) return ''
  const facts = factsFor(p, POST_FACTS)
  if (p.lessons.length === 0 && facts.length === 0 && p.bestOpenings.length === 0) return ''
  const label = getPlatform(platform).name
  const lines = [
    `WHAT PERFORMED ON ${label.toUpperCase()} — learned from the results of this account's published ${label} posts (${p.postsWithResults} with results), each compared with its own usual. Follow these where they fit this post; the author's own preferences outrank them:`,
    ...p.lessons.map(lessonLine),
    ...facts.map(f => `- Measured: ${f}`)
  ]
  if (p.bestOpenings.length > 0) {
    lines.push(
      `Openings of the best-performing posts here, for how they work only (never reuse their words, subject or figures):`,
      // As written, unquoted: an opening that starts with a quotation stays readable.
      ...p.bestOpenings.map(h => `- ${h.replace(/\s+/g, ' ').slice(0, 200)}`)
    )
  }
  return lines.join('\n')
}
