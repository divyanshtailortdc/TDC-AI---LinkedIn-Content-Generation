import 'server-only'

import { createHash } from 'node:crypto'
import { db } from '@/db'
import { accountsTable, performanceInsightsTable, type PerformanceInsightRow } from '@/db/schema'
import { drawPerformanceLessons, type PromptPost } from '@/lib/ai/skills/performance-lessons'
import { withAiSpend } from '@/lib/ai/spend'
import { getPlatform, type PlatformId } from '@/lib/platforms'
import { eq } from 'drizzle-orm'
import {
  buildStats,
  hasContrast,
  rankPosts,
  statFacts,
  type PerformancePost,
  type Ranking
} from './analyze'
import { acceptLessons, withoutLabels, type LabelledPost } from './lessons'
import { compactNumber, interactionsOf, METRIC_LABELS, type MetricValues } from './numbers'
import { identityTimeZone, listInsightRows, loadPerformancePosts } from './store'
import type { PerformanceLesson, PerformanceStatus } from './types'

/**
 * Learns from an identity's results, platform by platform: ranks the posts
 * with results against the platform's usual, measures post type, length,
 * opening, weekday and time of day in code, and, when some posts did clearly
 * better and some clearly worse, asks the model what sets them apart
 * (skill performance-lessons). The model is asked again only when which
 * posts are best or weakest changes, or a lesson is turned off: numbers
 * growing day by day re-rank posts for free.
 */

/** Bumped when the prompt or checks change, so lessons are drawn again. */
const LESSONS_VERSION = 1

/** Posts shown to the model from each end of the ranking. */
const PER_SIDE = 6

export type PlatformLearnResult = {
  platform: string
  status: PerformanceStatus
  postsWithResults: number
  lessons: number
  /** The model was asked (false: nothing changed, or too little to learn from). */
  asked: boolean
  error?: string
}

/** What the post's numbers say, for the model: "1.2k impressions, 48 reactions, 6 comments". */
function numbersLine(m: MetricValues): string {
  const parts: string[] = []
  for (const field of ['impressions', 'reach', 'views', 'reactions', 'comments', 'shares', 'saves', 'reposts'] as const) {
    const v = m[field]
    if (v !== null) parts.push(`${compactNumber(v)} ${METRIC_LABELS[field].toLowerCase()}`)
  }
  if (m.engagementRate !== null) parts.push(`${m.engagementRate}% engagement rate`)
  if (parts.length === 0) {
    const n = interactionsOf(m)
    if (n !== null) parts.push(`${n} interactions`)
  }
  return parts.join(', ')
}

const MEASURE_WORDS = {
  impressions: 'interactions (reactions, comments, shares, saves, reposts) per impression',
  reach: 'interactions (reactions, comments, shares, saves, reposts) per person reached',
  views: 'interactions (reactions, comments, shares, saves, reposts) per view',
  reported: "the network's own engagement rate",
  interactions: 'interactions (reactions, comments, shares, saves, reposts); too few posts have impressions to compare rates'
} as const

/** What decides whether the model is asked again: who is best and weakest, and what is off. */
function lessonsKey(platform: string, ranking: Ranking, row: PerformanceInsightRow | undefined): string {
  const ids = (tier: string) =>
    ranking.ranked
      .filter(r => r.tier === tier)
      .map(r => r.postId)
      .sort()
  return createHash('sha256')
    .update(
      JSON.stringify({
        v: LESSONS_VERSION,
        platform,
        top: ids('top'),
        bottom: ids('bottom'),
        off: (row?.dismissed ?? []).map(d => d.id).sort()
      })
    )
    .digest('hex')
}

/**
 * Learns again for every platform the identity has published on, or only
 * `options.platform`. `force` asks the model even when nothing changed.
 */
export async function learnFromPerformance(
  accountId: string,
  options: { platform?: string; force?: boolean; now?: Date; abortSignal?: AbortSignal } = {}
): Promise<PlatformLearnResult[]> {
  const now = options.now ?? new Date()
  const [account] = await db
    .select({ id: accountsTable.id, name: accountsTable.name, userId: accountsTable.userId })
    .from(accountsTable)
    .where(eq(accountsTable.id, accountId))
    .limit(1)
  if (!account) throw new Error(`Account ${accountId} not found`)

  const [{ posts }, rows, timeZone] = await Promise.all([
    loadPerformancePosts(db, accountId),
    listInsightRows(db, accountId),
    identityTimeZone(db, accountId)
  ])
  const rowOf = new Map(rows.map(r => [r.platform as string, r]))
  const platforms = [
    ...new Set([...posts.map(p => p.platform), ...rows.map(r => r.platform as string)])
  ].filter(p => !options.platform || p === options.platform)

  const results: PlatformLearnResult[] = []
  for (const platform of platforms) {
    const own = posts.filter(p => p.platform === platform)
    results.push(
      await learnPlatform({
        account,
        platform,
        posts: own,
        row: rowOf.get(platform),
        timeZone,
        force: options.force === true,
        now,
        abortSignal: options.abortSignal
      })
    )
  }
  return results
}

async function learnPlatform(input: {
  account: { id: string; name: string; userId: string | null }
  platform: string
  posts: PerformancePost[]
  row: PerformanceInsightRow | undefined
  timeZone: string
  force: boolean
  now: Date
  abortSignal?: AbortSignal
}): Promise<PlatformLearnResult> {
  const { account, platform, posts, row, now } = input
  const ranking = rankPosts(posts, now)
  const stats = buildStats(posts, ranking, input.timeZone)
  const ranked = ranking.ranked.map(({ postId, relative, tier }) => ({ postId, relative, tier }))
  const key = lessonsKey(platform, ranking, row)
  const base = {
    accountId: account.id,
    platform: platform as PlatformId,
    postsWithResults: ranking.ranked.length,
    stats: ranking.ranked.length > 0 ? stats : null,
    ranking: ranked,
    updatedAt: now
  }
  const save = async (fields: Partial<typeof performanceInsightsTable.$inferInsert>) => {
    const values = { ...base, ...fields }
    await db
      .insert(performanceInsightsTable)
      .values(values)
      .onConflictDoUpdate({
        target: [performanceInsightsTable.accountId, performanceInsightsTable.platform],
        set: values
      })
  }
  const result = (status: PerformanceStatus, lessons: number, asked: boolean, error?: string): PlatformLearnResult => ({
    platform,
    status,
    postsWithResults: ranking.ranked.length,
    lessons,
    asked,
    ...(error ? { error } : {})
  })

  if (!hasContrast(ranking)) {
    await save({ status: 'not_enough', lessons: [], summary: null, inputHash: key, error: null, learnedAt: now })
    return result('not_enough', 0, false)
  }
  if (!input.force && row?.inputHash === key && row.status === 'ready') {
    // Same best and weakest posts: the numbers and stats are new, the lessons stand.
    await save({})
    return result('ready', row.lessons.length, false)
  }

  const byId = new Map(posts.map(p => [p.id, p]))
  const labels = new Map<string, LabelledPost>()
  const toPrompt = (side: 'top' | 'weak', prefix: string) => (r: Ranking['ranked'][number], i: number): PromptPost => {
    const post = byId.get(r.postId)!
    const label = `${prefix}${i + 1}`
    labels.set(label, { postId: r.postId, side })
    return {
      label,
      postType: post.postType,
      relative: r.relative,
      numbers: numbersLine(post.metrics),
      topic: post.topic,
      text: [post.hook, post.body].filter(s => s.trim()).join('\n\n')
    }
  }
  const top = ranking.ranked.filter(r => r.tier === 'top').slice(0, PER_SIDE).map(toPrompt('top', 'T'))
  // Weakest last, as the prompt says.
  const weak = ranking.ranked
    .filter(r => r.tier === 'bottom')
    .slice(-PER_SIDE)
    .map(toPrompt('weak', 'W'))

  try {
    const { output, modelId } = await withAiSpend(
      { source: 'identity', accountId: account.id, userId: account.userId },
      () =>
        drawPerformanceLessons(
          {
            account: account.name,
            platform,
            measure: MEASURE_WORDS[ranking.denominator ?? 'interactions'],
            top,
            weak,
            facts: statFacts(stats),
            off: (row?.dismissed ?? []).map(d => d.lesson)
          },
          { abortSignal: input.abortSignal }
        )
    )
    const lessons: PerformanceLesson[] = acceptLessons(output, labels, row?.dismissed ?? [])
    await save({
      status: 'ready',
      lessons,
      summary: withoutLabels(output.summary, labels).replace(/\s+/g, ' ').trim().slice(0, 400) || null,
      inputHash: key,
      modelUsed: modelId,
      error: null,
      learnedAt: now
    })
    return result('ready', lessons.length, true)
  } catch (err) {
    const message =
      err instanceof Error ? err.message : `Could not learn from the ${getPlatform(platform).name} results.`
    // The previous lessons stay; the hash does not, so it is tried again.
    await save({ status: 'failed', error: message.slice(0, 500), learnedAt: now })
    return result('failed', row?.lessons.length ?? 0, true, message)
  }
}
