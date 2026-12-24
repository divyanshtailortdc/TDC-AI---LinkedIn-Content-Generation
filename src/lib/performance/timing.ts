import { isValidTimeZone, nextSlot, zonedParts } from '@/lib/schedule-time'
import { dayPartOf, median, WEEKDAYS, type PerformancePost, type Ranking } from './analyze'
import { round } from './numbers'

/**
 * When a platform's posts do best, read from the identity's own ranked
 * posts: the part of the day whose posts clearly beat the usual, the hour
 * those posts actually went out, and the weekdays that did too. Timing
 * mixes with what each post said, so the bar is higher than for the
 * comparisons on the Performance page: more posts in all, at least three in
 * the winning part of the day, and a clear lead. Below that, no suggestion.
 * Pure.
 */

/** Ranked posts a platform needs before a time is suggested. */
export const TIMING_MIN_POSTS = 8
/** Posts the best part of the day needs. */
export const TIMING_MIN_GROUP = 3
/** How far above the usual a part of the day, or a weekday, must be. */
export const TIMING_MIN_LIFT = 1.2
/** Posts a weekday needs to be named. */
const DAY_MIN_POSTS = 2
const MAX_DAYS = 3

export type PostingTime = {
  /** Local hour and minute to post at, in `timeZone`. */
  hour: number
  minute: number
  timeZone: string
  /** The part of the day it falls in, as the comparisons name it. */
  part: { key: string; label: string; lift: number; posts: number }
  /** Weekdays (0 = Sunday) that did clearly better, best first; empty means any day. */
  days: Array<{ day: number; lift: number; posts: number }>
  /** Ranked posts it was read from. */
  postsCompared: number
}

/** Minutes after midnight, counted from 05:00 so a night's hours stay together. */
const fromFive = (minutes: number) => (minutes < 300 ? minutes + 1440 : minutes)

export function bestPostingTime(
  posts: readonly PerformancePost[],
  ranking: Pick<Ranking, 'ranked'>,
  zone: string
): PostingTime | null {
  if (ranking.ranked.length < TIMING_MIN_POSTS) return null
  const timeZone = isValidTimeZone(zone) ? zone : 'UTC'
  const byId = new Map(posts.map(p => [p.id, p]))
  const rows = ranking.ranked.flatMap(r => {
    const post = byId.get(r.postId)
    if (!post) return []
    const local = zonedParts(post.postedAt, timeZone)
    return [{ relative: r.relative, weekday: local.weekday, minutes: local.hour * 60 + local.minute, part: dayPartOf(local.hour) }]
  })

  const parts = new Map<string, { label: string; rows: typeof rows }>()
  for (const row of rows) {
    const group = parts.get(row.part.key) ?? { label: row.part.label, rows: [] }
    group.rows.push(row)
    parts.set(row.part.key, group)
  }
  // A single part of the day compares with nothing.
  if (parts.size < 2) return null
  const best = [...parts.entries()]
    .map(([key, g]) => ({ key, label: g.label, rows: g.rows, lift: round(median(g.rows.map(r => r.relative)), 2) }))
    .filter(g => g.rows.length >= TIMING_MIN_GROUP && g.lift >= TIMING_MIN_LIFT)
    .sort((a, b) => b.lift - a.lift || b.rows.length - a.rows.length)[0]
  if (!best) return null

  // When those posts went out, to the half hour.
  const at = Math.round(median(best.rows.map(r => fromFive(r.minutes))) / 30) * 30 % 1440

  const weekdays = new Map<number, number[]>()
  for (const row of rows) weekdays.set(row.weekday, [...(weekdays.get(row.weekday) ?? []), row.relative])
  const days = [...weekdays.entries()]
    .map(([day, values]) => ({ day, lift: round(median(values), 2), posts: values.length }))
    .filter(d => d.posts >= DAY_MIN_POSTS && d.lift >= TIMING_MIN_LIFT)
    .sort((a, b) => b.lift - a.lift || b.posts - a.posts || a.day - b.day)
    .slice(0, MAX_DAYS)

  return {
    hour: Math.floor(at / 60),
    minute: at % 60,
    timeZone,
    part: { key: best.key, label: best.label, lift: best.lift, posts: best.rows.length },
    days,
    postsCompared: rows.length
  }
}

/** "9 PM", "9:30 AM". */
export function formatClock(hour: number, minute: number): string {
  const suffix = hour < 12 ? 'AM' : 'PM'
  const h = hour % 12 === 0 ? 12 : hour % 12
  return minute === 0 ? `${h} ${suffix}` : `${h}:${String(minute).padStart(2, '0')} ${suffix}`
}

/** "21:00", as a time field holds it. */
export const timeOfDayValue = (t: Pick<PostingTime, 'hour' | 'minute'>) =>
  `${String(t.hour).padStart(2, '0')}:${String(t.minute).padStart(2, '0')}`

const list = (words: string[]) =>
  words.length <= 1 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} or ${words.at(-1)}`

/** "Tuesdays or Thursdays around 9 PM", "Any day around 9 PM". */
export function describePostingTime(t: PostingTime): string {
  const when = t.days.length > 0 ? list(t.days.map(d => `${WEEKDAYS[d.day]}s`)) : 'Any day'
  return `${when} around ${formatClock(t.hour, t.minute)}`
}

/** "Evening posts did 1.8× the usual (4 posts); Tuesdays 1.6× (2)." */
export function postingTimeBasis(t: PostingTime): string {
  const part = t.part.label.replace(/\s*\(.*\)$/, '').toLowerCase()
  const days = t.days.map(d => `${WEEKDAYS[d.day]}s ${d.lift}× (${d.posts})`)
  return `${part.charAt(0).toUpperCase()}${part.slice(1)} posts did ${t.part.lift}× the usual (${t.part.posts} posts)${
    days.length > 0 ? `; ${days.join(', ')}` : ''
  }.`
}

/**
 * The next time to post at: the first suggested day, today included, at
 * the suggested time, at least `leadMinutes` from now.
 */
export function nextPostingSlot(t: PostingTime, now: Date, leadMinutes = 60): Date | null {
  const found = nextSlot(
    {
      daysOfWeek: t.days.length > 0 ? t.days.map(d => d.day) : [0, 1, 2, 3, 4, 5, 6],
      timeOfDay: timeOfDayValue(t),
      timezone: t.timeZone,
      lastRunAt: null
    },
    new Date(now.getTime() + leadMinutes * 60_000)
  )
  return found?.slot ?? null
}
