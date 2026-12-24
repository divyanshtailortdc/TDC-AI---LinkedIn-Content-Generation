import { HOOK_STYLE_LABELS, hookStyleOf } from '@/lib/diversity/hook-style'
import { interactionsOf, round, type MetricValues } from './numbers'
import type {
  BucketStat,
  PerformanceMeasure,
  PerformanceStats,
  PerformanceTier,
  RankedPost
} from './types'

/**
 * Which of an identity's posts did best on a platform, and what the better
 * ones have in common, measured in code: no model, no guesses. Each post is
 * compared with the platform's own median, never with other accounts, so
 * a small account's good post counts as good.
 */

/** Fewer settled posts with results than this teach nothing. */
export const MIN_POSTS_TO_LEARN = 5

/** A post's numbers still grow for this long after it goes out. */
export const SETTLE_HOURS = 48

/** A group needs this many posts to be compared at all. */
const MIN_BUCKET = 2

/** Above this share of the median a post can be "top"; below the other, "bottom". */
const TOP_RELATIVE = 1.15
const BOTTOM_RELATIVE = 0.87

/** A published post with the results that speak for it. */
export type PerformancePost = {
  id: string
  platform: string
  postType: 'text' | 'image' | 'carousel' | 'video'
  hook: string
  body: string
  /** The idea it was written from, when there was one. */
  topic: string | null
  goal: string | null
  postedAt: Date
  metrics: MetricValues
  source: 'manual' | 'automatic'
}

export type MeasureChoice = {
  measure: PerformanceMeasure
  /** What engagement is divided by; null for interactions. */
  denominator: 'impressions' | 'reach' | 'views' | 'reported' | null
}

/** Most posts must have a number for it to be what they are compared on. */
const MEASURE_COVERAGE = 0.6

/**
 * Engagement rate when most posts have impressions (or reach, or views, or
 * the network's own rate): fair between a post many saw and one few saw.
 * Else interactions alone.
 */
export function chooseMeasure(posts: ReadonlyArray<Pick<PerformancePost, 'metrics'>>): MeasureChoice {
  const n = posts.length
  if (n === 0) return { measure: 'interactions', denominator: null }
  for (const field of ['impressions', 'reach', 'views'] as const) {
    const covered = posts.filter(
      p => (p.metrics[field] ?? 0) > 0 && interactionsOf(p.metrics) !== null
    ).length
    if (covered / n >= MEASURE_COVERAGE) return { measure: 'engagement_rate', denominator: field }
  }
  const reported = posts.filter(p => p.metrics.engagementRate !== null).length
  if (reported / n >= MEASURE_COVERAGE) {
    return { measure: 'engagement_rate', denominator: 'reported' }
  }
  return { measure: 'interactions', denominator: null }
}

/** A post's score on the chosen measure; null when it cannot be scored on it. */
export function scoreOf(m: MetricValues, choice: MeasureChoice): number | null {
  const interactions = interactionsOf(m)
  if (choice.measure === 'interactions') return interactions
  if (choice.denominator && choice.denominator !== 'reported') {
    const seen = m[choice.denominator]
    if (seen !== null && seen > 0 && interactions !== null) {
      return (interactions / seen) * 100
    }
  }
  return m.engagementRate
}

export function median(values: readonly number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
}

export type Ranking = MeasureChoice & {
  /** Median score: percent for a rate, a count for interactions. */
  median: number
  /** Best first. */
  ranked: Array<RankedPost & { score: number }>
  /** Posts with results still settling (newer than SETTLE_HOURS): shown, not ranked. */
  settling: string[]
}

/**
 * The settled posts with a score, best first, each against the median
 * (`relative`) and in a tier. A tier is a third of the posts at most, and
 * only for a post clearly above or below the usual: even results put
 * everyone in the middle.
 */
export function rankPosts(
  posts: readonly PerformancePost[],
  now: Date = new Date()
): Ranking {
  const settledBefore = now.getTime() - SETTLE_HOURS * 3_600_000
  const settled = posts.filter(p => p.postedAt.getTime() <= settledBefore)
  const settling = posts.filter(p => p.postedAt.getTime() > settledBefore).map(p => p.id)
  const choice = chooseMeasure(settled)
  const scored = settled
    .map(p => ({ post: p, score: scoreOf(p.metrics, choice) }))
    .filter((s): s is { post: PerformancePost; score: number } => s.score !== null)
    .sort((a, b) => b.score - a.score || b.post.postedAt.getTime() - a.post.postedAt.getTime())

  const mid = median(scored.map(s => s.score))
  // Smoothing, so a median of 0 (no one reacted to most posts) still divides.
  const k = choice.measure === 'engagement_rate' ? 0.05 : 1
  const third = Math.ceil(scored.length / 3)
  const ranked = scored.map((s, i) => {
    const relative = round((s.score + k) / (mid + k), 2)
    let tier: PerformanceTier = 'middle'
    if (scored.length >= 3) {
      if (i < third && relative >= TOP_RELATIVE) tier = 'top'
      else if (i >= scored.length - third && relative <= BOTTOM_RELATIVE) tier = 'bottom'
    }
    return { postId: s.post.id, score: round(s.score, 3), relative, tier }
  })
  return { ...choice, median: round(mid, 3), ranked, settling }
}

/** Enough clearly better and clearly weaker posts to tell what made the difference. */
export function hasContrast(ranking: Pick<Ranking, 'ranked'>): boolean {
  const top = ranking.ranked.filter(r => r.tier === 'top').length
  const bottom = ranking.ranked.filter(r => r.tier === 'bottom').length
  return ranking.ranked.length >= MIN_POSTS_TO_LEARN && top >= 2 && bottom >= 2
}

const POST_TYPE_LABELS: Record<PerformancePost['postType'], string> = {
  text: 'Text only',
  image: 'Image',
  carousel: 'Carousel',
  video: 'Video'
}

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

export type DayPart = { key: string; label: string; from: number; to: number }

/** Parts of the day, by the hour they start; night runs past midnight to 5. */
export const DAY_PARTS: DayPart[] = [
  { key: 'morning', label: 'Morning (5–11)', from: 5, to: 11 },
  { key: 'midday', label: 'Midday (11–14)', from: 11, to: 14 },
  { key: 'afternoon', label: 'Afternoon (14–17)', from: 14, to: 17 },
  { key: 'evening', label: 'Evening (17–21)', from: 17, to: 21 },
  { key: 'night', label: 'Night (21–5)', from: 21, to: 29 }
]

/** The part of the day an hour (0–23) falls in. */
export function dayPartOf(hour: number): DayPart {
  const h = hour < 5 ? hour + 24 : hour
  return DAY_PARTS.find(p => h >= p.from && h < p.to) ?? DAY_PARTS[4]!
}

/** The weekday (0 = Sunday) and hour a moment falls on in a time zone. */
export function localDayHour(at: Date, timeZone: string): { day: number; hour: number } {
  let zone = timeZone
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone })
  } catch {
    zone = 'UTC'
  }
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    weekday: 'short',
    hour: 'numeric',
    hourCycle: 'h23'
  }).formatToParts(at)
  const weekday = parts.find(p => p.type === 'weekday')?.value ?? 'Sun'
  const hour = Number(parts.find(p => p.type === 'hour')?.value ?? 0) % 24
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(weekday)
  return { day: day < 0 ? 0 : day, hour }
}

export const wordsIn = (post: Pick<PerformancePost, 'hook' | 'body'>) =>
  `${post.hook} ${post.body}`.split(/\s+/).filter(Boolean).length

/** A rounded cut point for length groups ("Under 80 words"). */
const roundCut = (n: number) => (n >= 100 ? Math.round(n / 10) * 10 : Math.max(5, Math.round(n / 5) * 5))

function buckets(
  rows: Array<{ key: string; label: string; relative: number }>
): BucketStat[] {
  const groups = new Map<string, { label: string; values: number[] }>()
  for (const row of rows) {
    const group = groups.get(row.key) ?? { label: row.label, values: [] }
    group.values.push(row.relative)
    groups.set(row.key, group)
  }
  const stats = [...groups.entries()]
    .filter(([, g]) => g.values.length >= MIN_BUCKET)
    .map(([key, g]) => ({
      key,
      label: g.label,
      posts: g.values.length,
      lift: round(median(g.values), 2)
    }))
    .sort((a, b) => b.lift - a.lift)
  // One group alone compares with nothing.
  return stats.length >= 2 ? stats : []
}

/**
 * The ranked posts grouped by post type, length, opening, weekday and time
 * of day, each group's median against the platform's usual. Groups of one
 * post, and a dimension with only one group, are left out.
 */
export function buildStats(
  posts: readonly PerformancePost[],
  ranking: Ranking,
  timeZone: string
): PerformanceStats {
  const byId = new Map(posts.map(p => [p.id, p]))
  const rows = ranking.ranked.flatMap(r => {
    const post = byId.get(r.postId)
    return post ? [{ post, relative: r.relative }] : []
  })

  const lengths = rows.map(r => wordsIn(r.post)).sort((a, b) => a - b)
  const lowCut = roundCut(lengths[Math.floor(lengths.length / 3)] ?? 0)
  const highCut = roundCut(lengths[Math.floor((lengths.length * 2) / 3)] ?? 0)
  const lengthOf = (words: number) =>
    words < lowCut
      ? { key: 'short', label: `Under ${lowCut} words` }
      : words <= highCut
        ? { key: 'medium', label: `${lowCut}–${highCut} words` }
        : { key: 'long', label: `Over ${highCut} words` }

  return {
    measure: ranking.measure,
    postsWithResults: ranking.ranked.length,
    medianRate: ranking.measure === 'engagement_rate' ? ranking.median : null,
    medianInteractions:
      ranking.measure === 'interactions'
        ? ranking.median
        : (() => {
            const counts = rows
              .map(r => interactionsOf(r.post.metrics))
              .filter((n): n is number => n !== null)
            return counts.length > 0 ? round(median(counts), 1) : null
          })(),
    byType: buckets(
      rows.map(r => ({
        key: r.post.postType,
        label: POST_TYPE_LABELS[r.post.postType],
        relative: r.relative
      }))
    ),
    byLength:
      lowCut < highCut
        ? buckets(rows.map(r => ({ ...lengthOf(wordsIn(r.post)), relative: r.relative })))
        : [],
    byOpening: buckets(
      rows.map(r => {
        const style = hookStyleOf(r.post.hook || r.post.body)
        return { key: style, label: HOOK_STYLE_LABELS[style], relative: r.relative }
      })
    ),
    byWeekday: buckets(
      rows.map(r => {
        const { day } = localDayHour(r.post.postedAt, timeZone)
        return { key: String(day), label: WEEKDAYS[day]!, relative: r.relative }
      })
    ),
    byTime: buckets(
      rows.map(r => {
        const part = dayPartOf(localDayHour(r.post.postedAt, timeZone).hour)
        return { key: part.key, label: part.label, relative: r.relative }
      })
    )
  }
}

/**
 * What the code measured, as short facts for prompts and the model: only
 * groups clearly apart from the usual (a fifth better or worse).
 */
export function statFacts(stats: PerformanceStats | null | undefined): string[] {
  if (!stats) return []
  const facts: string[] = []
  const dims: Array<[string, BucketStat[]]> = [
    ['post type', stats.byType],
    ['length', stats.byLength],
    ['opening', stats.byOpening],
    ['weekday', stats.byWeekday],
    ['time of day', stats.byTime]
  ]
  for (const [dim, groups] of dims) {
    const best = groups[0]
    const worst = groups[groups.length - 1]
    if (best && best.lift >= 1.2) {
      facts.push(`${dim}: "${best.label}" posts did ${best.lift}× the usual (${best.posts} posts)`)
    }
    if (worst && worst !== best && worst.lift <= 0.8) {
      facts.push(`${dim}: "${worst.label}" posts did ${worst.lift}× the usual (${worst.posts} posts)`)
    }
  }
  return facts
}
