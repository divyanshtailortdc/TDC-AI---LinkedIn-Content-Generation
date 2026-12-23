import { createHash } from 'node:crypto'
import type { PerformanceLessonsOutput } from '@/lib/ai/skills/performance-lessons/schema'
import {
  LESSON_KINDS,
  type DismissedLesson,
  type LessonKind,
  type PerformanceLesson
} from './types'

/**
 * Which of the model's lessons stand. The model proposes; code checks each
 * against the ranking it was given: a "do" lesson must rest on at least two
 * better posts and more better posts than weaker ones, an "avoid" lesson the
 * other way round. A lesson the author turned off, or one saying nearly the
 * same, never comes back. Pure.
 */

/** Most lessons kept per platform. */
export const MAX_LESSONS = 6

const MIN_EVIDENCE = 2
const MAX_LESSON_CHARS = 220
const MAX_WHY_CHARS = 260
/** Word overlap at which two lessons say the same. */
const SAME_LESSON = 0.6

/** A post the model was shown: T labels are better posts, W labels weaker ones. */
export type LabelledPost = { postId: string; side: 'top' | 'weak' }

const words = (text: string) =>
  new Set(
    text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
      .split(/\s+/)
      .filter(w => w.length > 2)
  )

/** Word overlap (Jaccard) of two lessons. */
export function lessonOverlap(a: string, b: string): number {
  const x = words(a)
  const y = words(b)
  if (x.size === 0 || y.size === 0) return 0
  let shared = 0
  for (const w of x) if (y.has(w)) shared++
  return shared / (x.size + y.size - shared)
}

/** The same id for the same wording, so turning a lesson off sticks. */
export function lessonId(kind: LessonKind, direction: string, lesson: string): string {
  const key = `${kind}|${direction}|${lesson.toLowerCase().replace(/\s+/g, ' ').trim()}`
  return createHash('sha1').update(key).digest('hex').slice(0, 12)
}

const clip = (text: string, max: number) => {
  const t = text.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t
}

const COUNT_WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve']
const LABEL_LIST = /\b([TW])\d{1,2}\b(?:(?:,\s*|,?\s+(?:and|or|&|to)\s+|\s*[/–—-]\s*)\1\d{1,2}\b)*/g
/** One label or a range of them: T2, T1–T4. */
const LABEL_OR_RANGE = /([TW])(\d{1,2})(?:\s*(?:[–—-]|\bto\b)\s*\1(\d{1,2}))?/g

/**
 * The text with the model's post labels ("T1, T2 and T4", "T1–T4", "W3") written out
 * as "three of the better posts", "one of the weaker posts": the labels only
 * mean something inside the prompt. Only labels the model was shown change.
 */
export function withoutLabels(text: string, labels: ReadonlyMap<string, LabelledPost>): string {
  return text.replace(LABEL_LIST, (match, side: string, offset: number) => {
    const found: string[] = []
    for (const [, letter, from, to] of match.matchAll(LABEL_OR_RANGE)) {
      const last = to === undefined ? Number(from) : Number(to)
      for (let i = Number(from); i <= last && found.length < 30; i++) found.push(`${letter}${i}`)
    }
    if (found.length === 0 || !found.every(label => labels.has(label))) return match
    const n = new Set(found).size
    const phrase = `${COUNT_WORDS[n] ?? n} of the ${side === 'T' ? 'better' : 'weaker'} posts`
    const startsSentence = /(^|[.!?]\s*)$/.test(text.slice(0, offset).trimEnd())
    return startsSentence ? phrase.charAt(0).toUpperCase() + phrase.slice(1) : phrase
  })
}

export function acceptLessons(
  output: Pick<PerformanceLessonsOutput, 'lessons'>,
  labels: ReadonlyMap<string, LabelledPost>,
  dismissed: readonly DismissedLesson[]
): PerformanceLesson[] {
  const kept: PerformanceLesson[] = []
  for (const proposal of output.lessons) {
    if (!(LESSON_KINDS as readonly string[]).includes(proposal.kind)) continue
    const text = clip(withoutLabels(proposal.lesson, labels), MAX_LESSON_CHARS)
    if (text.length < 8) continue
    const cited = [
      ...new Map(
        proposal.evidence
          .map(label => labels.get(label.trim().toUpperCase()))
          .filter((p): p is LabelledPost => !!p)
          .map(p => [p.postId, p])
      ).values()
    ]
    const top = cited.filter(p => p.side === 'top').length
    const weak = cited.length - top
    const supported =
      proposal.direction === 'do'
        ? top >= MIN_EVIDENCE && top > weak
        : weak >= MIN_EVIDENCE && weak > top
    if (!supported) continue
    const id = lessonId(proposal.kind, proposal.direction, text)
    const turnedOff = dismissed.some(
      d => d.id === id || (d.direction === proposal.direction && lessonOverlap(d.lesson, text) >= SAME_LESSON)
    )
    if (turnedOff) continue
    if (kept.some(k => k.id === id || lessonOverlap(k.lesson, text) >= SAME_LESSON)) continue
    kept.push({
      id,
      kind: proposal.kind,
      direction: proposal.direction,
      lesson: text,
      why: clip(withoutLabels(proposal.why, labels), MAX_WHY_CHARS),
      evidence: cited.map(p => p.postId)
    })
    if (kept.length >= MAX_LESSONS) break
  }
  return kept
}
