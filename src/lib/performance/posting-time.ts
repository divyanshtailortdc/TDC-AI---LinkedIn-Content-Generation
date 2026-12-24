import 'server-only'

import type { PlatformId } from '@/lib/platforms'
import { rankPosts } from './analyze'
import { identityTimeZone, loadPerformancePosts, type PerformanceDb } from './store'
import {
  bestPostingTime,
  describePostingTime,
  nextPostingSlot,
  postingTimeBasis,
  timeOfDayValue,
  type PostingTime
} from './timing'

/** A suggested time to post, as the Schedule dialog and auto-publishing show it. */
export type PostingTimeSuggestion = {
  /** The next such moment, at least an hour away (ISO). */
  at: string
  /** "21:00" in the identity's zone, for a daily time field. */
  timeOfDay: string
  timeZone: string
  /** "Tuesdays or Thursdays around 9 PM". */
  text: string
  /** "Evening posts did 1.8× the usual (4 posts)." */
  basis: string
}

/** When one platform's posts do best for an identity; null until its results say. */
export async function loadPostingTime(
  database: PerformanceDb,
  accountId: string,
  platform: PlatformId,
  now = new Date()
): Promise<PostingTime | null> {
  const [{ posts }, timeZone] = await Promise.all([
    loadPerformancePosts(database, accountId),
    identityTimeZone(database, accountId)
  ])
  const own = posts.filter(p => p.platform === platform)
  return bestPostingTime(own, rankPosts(own, now), timeZone)
}

export function postingTimeSuggestion(time: PostingTime | null, now = new Date()): PostingTimeSuggestion | null {
  if (!time) return null
  const at = nextPostingSlot(time, now)
  if (!at) return null
  return {
    at: at.toISOString(),
    timeOfDay: timeOfDayValue(time),
    timeZone: time.timeZone,
    text: describePostingTime(time),
    basis: postingTimeBasis(time)
  }
}
