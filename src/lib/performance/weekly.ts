import { getPlatform, type PlatformId } from '@/lib/platforms'
import { isValidTimeZone, zonedParts } from '@/lib/schedule-time'
import { compactNumber } from './numbers'

/**
 * The weekly results email: per identity, what went out in the last seven
 * days, the best recent post against the usual, lessons learned this week,
 * when posts do best, and how blogs did in Google search. Gathered by
 * ./weekly-digest.ts; this file is the shape and the words, pure, so it is
 * tested as text.
 */

export type WeeklyIdentity = {
  accountId: string
  name: string
  /** Posts that went out in the last seven days, by platform. */
  published: Array<{ platform: PlatformId; count: number }>
  /** The best post of the last two weeks, when one clearly beat the usual. */
  best: { hook: string; platform: PlatformId; relative: number; numbers: string } | null
  /** Posts out two days or more (and under a month) with no results yet. */
  needResults: number
  /** Lessons learned this week and followed. */
  lessons: Array<{ platform: PlatformId; direction: 'do' | 'avoid'; lesson: string }>
  /** When posts do best, per platform, once clear (src/lib/performance/timing.ts). */
  bestTimes: Array<{ platform: PlatformId; text: string }>
  /** Google search over the last seven days (Search Console); null when not connected. */
  search: {
    clicks: number
    impressions: number
    top: { title: string; clicks: number; impressions: number } | null
  } | null
}

/** Worth an email: something went out, did well, was learned, or was found in search. */
export function identityHasNews(identity: WeeklyIdentity): boolean {
  return (
    identity.published.length > 0 ||
    identity.best !== null ||
    identity.lessons.length > 0 ||
    (identity.search !== null && identity.search.impressions > 0)
  )
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** "3 LinkedIn posts and 1 Instagram post". */
export function publishedLine(published: WeeklyIdentity['published']): string {
  const parts = published.map(p => plural(p.count, `${getPlatform(p.platform).name} post`))
  return parts.length <= 1 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`
}

export type WeeklyLine = { label: string; text: string }

/** One identity's lines, in the order the email shows them. */
export function weeklyLines(identity: WeeklyIdentity): WeeklyLine[] {
  const lines: WeeklyLine[] = []
  if (identity.published.length > 0) {
    lines.push({ label: 'Published', text: `${publishedLine(identity.published)} in the last seven days.` })
  }
  if (identity.best) {
    const b = identity.best
    lines.push({
      label: 'Best recent post',
      text: `“${b.hook}” did ${b.relative}× the usual on ${getPlatform(b.platform).name}${b.numbers ? ` (${b.numbers.replace(/\u00a0/g, ' ')})` : ''}.`
    })
  }
  for (const l of identity.lessons) {
    lines.push({
      label: l.direction === 'do' ? `Do more on ${getPlatform(l.platform).name}` : `Do less on ${getPlatform(l.platform).name}`,
      text: l.lesson
    })
  }
  for (const t of identity.bestTimes) {
    lines.push({ label: `Best time on ${getPlatform(t.platform).name}`, text: `${t.text}.` })
  }
  if (identity.search && identity.search.impressions > 0) {
    const s = identity.search
    const top = s.top && s.top.impressions > 0 ? ` Top blog: “${s.top.title}” (${plural(s.top.clicks, 'click')}).` : ''
    lines.push({
      label: 'Google search',
      text: `${compactNumber(s.impressions)} impressions and ${plural(s.clicks, 'click')} in the last seven days.${top}`
    })
  }
  if (identity.needResults > 0) {
    lines.push({
      label: 'Waiting',
      text: `${plural(identity.needResults, 'post')} out for two days or more ${identity.needResults === 1 ? 'has' : 'have'} no results yet. Add them so the lessons can use them.`
    })
  }
  return lines
}

/** The subject line: the best news first. */
export function weeklySubject(identities: WeeklyIdentity[]): string {
  const best = identities
    .map(i => i.best)
    .filter((b): b is NonNullable<WeeklyIdentity['best']> => b !== null)
    .sort((a, b) => b.relative - a.relative)[0]
  if (best) return `Your week: one post did ${best.relative}× the usual`
  const published = identities.reduce((n, i) => n + i.published.reduce((m, p) => m + p.count, 0), 0)
  if (published > 0) return `Your week: ${plural(published, 'post')} published`
  return 'Your week in results'
}

/** The local hours on Monday it may go out in. */
const SEND_FROM_HOUR = 8
const SEND_UNTIL_HOUR = 20

/** Monday, from 8 in the morning to 8 in the evening, in `zone`. */
export function isWeeklySendTime(now: Date, zone: string): boolean {
  const local = zonedParts(now, isValidTimeZone(zone) ? zone : 'UTC')
  return local.weekday === 1 && local.hour >= SEND_FROM_HOUR && local.hour < SEND_UNTIL_HOUR
}
