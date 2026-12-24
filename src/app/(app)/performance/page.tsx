import type { Metadata } from 'next'
import { NoIdentity } from '@/components/no-identity'
import { db } from '@/db'
import { loadChannels } from '@/lib/channels'
import { FORMATS, isCreatableFormat } from '@/lib/formats'
import { getIdentity } from '@/lib/identity'
import { getPlatform, PLATFORM_IDS } from '@/lib/platforms'
import {
  buildStats,
  MIN_POSTS_TO_LEARN,
  rankPosts,
  type PerformancePost
} from '@/lib/performance/analyze'
import {
  identityTimeZone,
  listInsightRows,
  loadPerformancePosts,
  loadResultsForPosts
} from '@/lib/performance/store'
import { bestPostingTime, describePostingTime, postingTimeBasis } from '@/lib/performance/timing'
import { isPublishingConfigured } from '@/lib/publishing/config'
import { PerformanceClient, type PlatformView, type PostView } from './performance-client'

export const metadata: Metadata = { title: 'Performance' }

export const dynamic = 'force-dynamic'

/**
 * How the active identity's published posts did, platform by platform: the
 * posts ranked against the platform's usual, comparisons measured in code,
 * and the lessons new ideas and posts follow. Rankings are worked out on
 * every visit, so they are always current; lessons are the last ones drawn.
 */
export default async function PerformancePage() {
  const identity = await getIdentity()
  if (!identity) return <NoIdentity title="Performance" />

  const [{ posts, unmeasured }, rows, timeZone, channels] = await Promise.all([
    loadPerformancePosts(db, identity.id),
    listInsightRows(db, identity.id),
    identityTimeZone(db, identity.id),
    loadChannels(identity.id)
  ])
  const results = await loadResultsForPosts(db, identity.id, [
    ...posts.map(p => p.id),
    ...unmeasured.map(p => p.id)
  ])
  const rowOf = new Map(rows.map(r => [r.platform as string, r]))
  const now = new Date()

  const platforms: PlatformView[] = PLATFORM_IDS.filter(
    id => posts.some(p => p.platform === id) || unmeasured.some(p => p.platform === id)
  ).map(platform => {
    const own = posts.filter(p => p.platform === platform)
    const ranking = rankPosts(own, now)
    const stats = buildStats(own, ranking, timeZone)
    const time = bestPostingTime(own, ranking, timeZone)
    const row = rowOf.get(platform)
    const byId = new Map(own.map(p => [p.id, p]))
    const hookOf = (id: string) => {
      const post = byId.get(id)
      return post ? firstLine(post) : null
    }
    const view = (post: PerformancePost, relative: number | null, tier: PostView['tier']): PostView => ({
      id: post.id,
      hook: firstLine(post),
      postType: post.postType,
      postedAt: post.postedAt.toISOString(),
      relative,
      tier,
      results: results.get(post.id) ?? null
    })
    const off = new Set(row?.dismissed.map(d => d.id) ?? [])
    const lessons = (row?.lessons ?? []).map(l => ({
      id: l.id,
      kind: l.kind,
      direction: l.direction,
      lesson: l.lesson,
      why: l.why,
      off: off.has(l.id),
      evidence: l.evidence.flatMap(id => {
        const hook = hookOf(id)
        return hook ? [{ id, hook }] : []
      })
    }))
    // Turned off and no longer among the lessons drawn: still listed, to turn back on.
    for (const d of row?.dismissed ?? []) {
      if (!lessons.some(l => l.id === d.id)) {
        lessons.push({ ...d, why: '', off: true, evidence: [] })
      }
    }
    return {
      platform,
      label: getPlatform(platform).name,
      status: row?.status ?? null,
      error: row?.status === 'failed' ? row.error : null,
      learnedAt: row?.learnedAt?.toISOString() ?? null,
      summary: row?.status === 'ready' ? row.summary : null,
      stats: ranking.ranked.length > 0 ? stats : null,
      lessons,
      ranked: ranking.ranked.map(r => view(byId.get(r.postId)!, r.relative, r.tier)),
      settling: own.filter(p => ranking.settling.includes(p.id)).map(p => view(p, null, null)),
      unmeasured: unmeasured
        .filter(p => p.platform === platform)
        .map(p => ({
          id: p.id,
          hook: p.hook.split('\n').find(l => l.trim())?.trim() ?? '',
          postedAt: p.postedAt.toISOString(),
          results: results.get(p.id) ?? null
        })),
      toLearn: Math.max(0, MIN_POSTS_TO_LEARN - ranking.ranked.length),
      bestTime: time
        ? { text: describePostingTime(time), basis: postingTimeBasis(time), timeZone: time.timeZone }
        : null
    }
  })

  // Why Buffer's results could not be read, once for the page.
  const automaticError =
    [...results.values()].map(r => r.automaticError).find((e): e is string => !!e) ?? null

  return (
    <PerformanceClient
      accountId={identity.id}
      identityName={identity.name}
      platforms={platforms}
      canFetch={isPublishingConfigured()}
      automaticError={automaticError}
      minPosts={MIN_POSTS_TO_LEARN}
      formats={channels.enabledFormats
        .filter(isCreatableFormat)
        .map(id => ({ id, label: FORMATS[id].label, platform: FORMATS[id].platform }))}
    />
  )
}

function firstLine(post: Pick<PerformancePost, 'hook' | 'body'>): string {
  const text = post.hook.trim() || post.body
  return (text.split('\n').find(l => l.trim())?.trim() ?? '').slice(0, 160)
}

