/**
 * A post's results as numbers the app compares: Buffer's metric list read
 * into columns, and which of a post's rows (read from Buffer, or entered by
 * hand) speaks for it. Pure: no database, no network.
 *
 * A missing number stays null, never 0: "not reported" is not "nobody".
 */

/** The results a post_metrics row holds. */
export type MetricValues = {
  impressions: number | null
  reach: number | null
  views: number | null
  reactions: number | null
  comments: number | null
  shares: number | null
  saves: number | null
  reposts: number | null
  clicks: number | null
  /** The network's own engagement rate, in percent (0–100). */
  engagementRate: number | null
}

export const EMPTY_METRICS: MetricValues = {
  impressions: null,
  reach: null,
  views: null,
  reactions: null,
  comments: null,
  shares: null,
  saves: null,
  reposts: null,
  clicks: null,
  engagementRate: null
}

/** The fields a person can type in, in the order the form shows them. */
export const MANUAL_METRIC_FIELDS = [
  'impressions',
  'reach',
  'reactions',
  'comments',
  'shares',
  'saves'
] as const satisfies ReadonlyArray<keyof MetricValues>
export type ManualMetricField = (typeof MANUAL_METRIC_FIELDS)[number]

export const METRIC_LABELS: Record<keyof MetricValues, string> = {
  impressions: 'Impressions',
  reach: 'Reach',
  views: 'Views',
  reactions: 'Reactions',
  comments: 'Comments',
  shares: 'Shares',
  saves: 'Saves',
  reposts: 'Reposts',
  clicks: 'Clicks',
  engagementRate: 'Engagement rate'
}

/** Buffer's metric types (lower-cased), by the column they fill. */
const COLUMN_OF: Record<string, Exclude<keyof MetricValues, 'engagementRate'>> = {
  impressions: 'impressions',
  reach: 'reach',
  views: 'views',
  reactions: 'reactions',
  favorites: 'reactions',
  comments: 'comments',
  replies: 'comments',
  shares: 'shares',
  saves: 'saves',
  reposts: 'reposts',
  retweets: 'reposts',
  reblogs: 'reposts',
  clicks: 'clicks',
  link_clicks: 'clicks',
  linkclicks: 'clicks'
}

/**
 * Audience counts Buffer reports as 0 when the network left them out (TikTok
 * leaves out reach while reporting views): a post seen by nobody has no
 * reactions either, so a 0 here beside any interaction means "not reported".
 */
const AUDIENCE: ReadonlyArray<keyof MetricValues> = ['impressions', 'reach', 'views']

/**
 * Buffer's list for a post, as columns, plus everything else it reported by
 * type (`extra`). Facebook's `likes` is only part of `reactions`, so it fills
 * reactions only when reactions is missing.
 */
export function fromProviderMetrics(
  list: ReadonlyArray<{ type: string; value: number; unit?: string }>
): { values: MetricValues; extra: Record<string, number> } {
  const values: MetricValues = { ...EMPTY_METRICS }
  const extra: Record<string, number> = {}
  let likes: number | null = null
  for (const metric of list) {
    if (!Number.isFinite(metric.value) || metric.value < 0) continue
    const type = metric.type.trim().toLowerCase()
    if (type === 'engagementrate' || type === 'engagement_rate') {
      // Percent; a share (0–1) only from a source that reports one as a count.
      values.engagementRate =
        metric.unit === 'percentage' || metric.value > 1
          ? round(metric.value, 3)
          : round(metric.value * 100, 3)
      continue
    }
    if (type === 'likes') {
      likes = Math.round(metric.value)
      continue
    }
    const column = COLUMN_OF[type]
    if (column) {
      values[column] = (values[column] ?? 0) + Math.round(metric.value)
    } else {
      extra[metric.type] = metric.value
    }
  }
  if (values.reactions === null && likes !== null) values.reactions = likes
  else if (likes !== null) extra.likes = likes

  const interacted = (interactionsOf(values) ?? 0) > 0
  for (const field of AUDIENCE) {
    if (values[field] === 0 && interacted) values[field] = null
  }
  return { values, extra }
}

/**
 * Everyone who acted on the post: reactions, comments, shares, saves and
 * reposts. Null when none of them was reported.
 */
export function interactionsOf(m: MetricValues | null | undefined): number | null {
  if (!m) return null
  const parts = [m.reactions, m.comments, m.shares, m.saves, m.reposts]
  if (parts.every(v => v === null)) return null
  return parts.reduce<number>((sum, v) => sum + (v ?? 0), 0)
}

/** The post has at least one number to compare. */
export function hasResults(m: MetricValues | null | undefined): boolean {
  if (!m) return false
  return (
    interactionsOf(m) !== null ||
    m.impressions !== null ||
    m.reach !== null ||
    m.views !== null ||
    m.engagementRate !== null
  )
}

/** A post_metrics row, as far as choosing between them goes. */
export type MetricsRowLike = {
  source: 'manual' | 'automatic'
  values: MetricValues
  error?: string | null
  recordedAt: Date
}

/**
 * The row that speaks for a post: Buffer's when it has numbers (they are
 * read again daily), else what was entered by hand, else null.
 */
export function pickMetrics<T extends MetricsRowLike>(rows: readonly T[]): T | null {
  const automatic = rows.find(r => r.source === 'automatic' && !r.error && hasResults(r.values))
  if (automatic) return automatic
  return rows.find(r => r.source === 'manual' && hasResults(r.values)) ?? null
}

/**
 * Checks a number typed into the results form: a whole number from 0 up, or
 * blank (null). Commas and spaces as thousands separators are allowed, and
 * "1.2k" / "3m" shorthand.
 */
export function parseMetricInput(value: unknown): number | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0 || value > 1e10) throw new MetricInputError()
    return Math.round(value)
  }
  const text = String(value).trim().toLowerCase().replace(/[,\s_]/g, '')
  if (text === '') return null
  const match = /^(\d+(?:\.\d+)?)([km])?$/.exec(text)
  if (!match) throw new MetricInputError()
  const n = Number(match[1]) * (match[2] === 'k' ? 1e3 : match[2] === 'm' ? 1e6 : 1)
  if (!Number.isFinite(n) || n > 1e10) throw new MetricInputError()
  return Math.round(n)
}

export class MetricInputError extends Error {
  constructor() {
    super('Results must be whole numbers from 0 up (1,200 or 1.2k), or left blank.')
    this.name = 'MetricInputError'
  }
}

/** "1.2k", "34", "2.1M": for showing a count in little space. */
export function compactNumber(n: number): string {
  if (n < 1000) return String(Math.round(n))
  if (n < 10_000) return `${round(n / 1000, 1)}k`
  if (n < 1_000_000) return `${Math.round(n / 1000)}k`
  return `${round(n / 1_000_000, 1)}M`
}

export function round(n: number, decimals: number): number {
  const f = 10 ** decimals
  return Math.round(n * f) / f
}

/** The numbers worth a glance, in this order. */
const SUMMARY_FIELDS: Array<keyof MetricValues> = [
  'impressions',
  'reach',
  'views',
  'reactions',
  'comments',
  'shares',
  'saves',
  'reposts'
]

/** "1.2k impressions · 48 reactions · 6 comments": at most `max` numbers, an audience count once. */
export function summarizeMetrics(values: MetricValues, max = 4): string {
  const parts: string[] = []
  for (const field of SUMMARY_FIELDS) {
    const v = values[field]
    if (v === null) continue
    // An audience count once is enough: impressions, else reach, else views.
    if ((field === 'reach' && values.impressions !== null) || (field === 'views' && (values.impressions !== null || values.reach !== null))) continue
    const label = METRIC_LABELS[field].toLowerCase()
    // A non-breaking space keeps "21 comments" on one line.
    parts.push(`${compactNumber(v)}\u00a0${v === 1 ? label.replace(/s$/, '') : label}`)
    if (parts.length >= max) break
  }
  return parts.join(' · ')
}
