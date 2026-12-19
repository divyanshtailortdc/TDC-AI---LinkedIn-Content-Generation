import type { PostMetricEntry } from './types'

/**
 * Pure engagement metric calculations.
 * Missing metrics remain `null` — never coerced to 0 or fabricated.
 */

export function hasAnyEngagementMetric(
  metric: Pick<PostMetricEntry, 'impressions' | 'reactions' | 'comments' | 'shares'> | null | undefined
): boolean {
  if (!metric) return false
  return (
    metric.impressions !== null ||
    metric.reactions !== null ||
    metric.comments !== null ||
    metric.shares !== null
  )
}

/**
 * Total recorded interactions (reactions + comments + shares), or `null` when
 * none of those three metrics were entered.
 */
export function totalEngagement(
  metric: Pick<PostMetricEntry, 'reactions' | 'comments' | 'shares'> | null | undefined
): number | null {
  if (!metric) return null
  if (
    metric.reactions === null &&
    metric.comments === null &&
    metric.shares === null
  ) {
    return null
  }
  return (metric.reactions ?? 0) + (metric.comments ?? 0) + (metric.shares ?? 0)
}

/**
 * Engagement rate = (reactions + comments + shares) / impressions.
 * Returns `null` when impressions is missing/<=0 or no interaction metrics exist.
 */
export function engagementRate(
  metric: Pick<PostMetricEntry, 'impressions' | 'reactions' | 'comments' | 'shares'> | null | undefined
): number | null {
  if (!metric || metric.impressions === null || metric.impressions <= 0) {
    return null
  }
  const total = totalEngagement(metric)
  if (total === null) return null
  return Number((total / metric.impressions).toFixed(4))
}

/** Mean of non-null numbers, or `null` when empty. */
export function nullableAverage(
  values: Array<number | null | undefined>,
  decimals = 4
): number | null {
  const nums = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
  if (nums.length === 0) return null
  const avg = nums.reduce((sum, n) => sum + n, 0) / nums.length
  return Number(avg.toFixed(decimals))
}

/** Sum of non-null integers, or `null` when every entry is null. */
export function nullableSum(
  values: Array<number | null | undefined>
): number | null {
  const nums = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
  if (nums.length === 0) return null
  return nums.reduce((sum, n) => sum + n, 0)
}

/** Labels metric provenance explicitly for UI and downstream AI context. */
export function formatMetricSourceLabel(source: PostMetricEntry['source']): string {
  return source === 'manual' ? 'Manually entered metrics' : 'Automatically collected metrics'
}

/**
 * Validates user-submitted manual metric values. Negative numbers and
 * non-integers are rejected; omitted/null values stay null.
 */
export function sanitizeMetricValue(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const num = Number(value)
  if (!Number.isInteger(num) || num < 0 || num > 1_000_000_000) {
    throw new Error('Metric values must be non-negative whole numbers or blank.')
  }
  return num
}
