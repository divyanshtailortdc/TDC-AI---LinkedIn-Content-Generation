import { postMetricsTable, publicationsTable } from '@/db/schema'
import { fromProviderMetrics } from '@/lib/performance/numbers'
import { upsertAutomaticResults } from '@/lib/performance/store'
import { and, desc, eq, gt, isNotNull, isNull, lt } from 'drizzle-orm'
import { readerFor, type PublishDeps } from './engine'
import { PlatformApiError } from './errors'
import { PROVIDER_NAMES } from './provider-settings'

/**
 * Reads published posts' results back from the service that published them
 * (Buffer: src/lib/publishing/buffer/api.ts getPostMetrics) into
 * post_metrics, source 'automatic', for src/lib/performance to learn from.
 *
 * Buffer reads each network once a day and stops after a while (30 days
 * after sending, 20 for X, 90 for YouTube), so a post is read at most once
 * every READ_EVERY_HOURS, from a few hours after it went out until its
 * window closes. Buffer serves results to personal API keys only: a
 * connection made by signing in to Buffer is refused, which is remembered on
 * the row (and tried again after RETRY_REFUSED_HOURS), never held against
 * the connection, which still publishes.
 */

/** Hours between two reads of the same post. */
const READ_EVERY_HOURS = 20
/** Hours before a refused post is tried again. */
const RETRY_REFUSED_HOURS = 72
/** Buffer's first numbers for a post come about a day after it goes out. */
const FIRST_READ_AFTER_HOURS = 12
/** How long after going out a post's numbers still change (a margin past Buffer's). */
const WINDOW_DAYS: Record<string, number> = { x: 22, youtube: 92 }
const DEFAULT_WINDOW_DAYS = 32

const HOUR = 3_600_000

export const REFUSED_MESSAGE =
  'Buffer shares post results only with a personal API key, and this connection signed in to Buffer instead. Enter the results by hand, or connect Buffer with an API key.'

export type MetricsSyncResult = {
  /** Posts asked about. */
  checked: number
  /** Posts whose numbers were saved. */
  saved: number
  /** Posts Buffer would not give results for (no insights access). */
  refused: number
  failed: number
  /** Identities with new numbers, to learn from again. */
  accountIds: string[]
}

export async function collectPostMetrics(
  deps: PublishDeps,
  options: { limit?: number; accountId?: string; now?: Date } = {}
): Promise<MetricsSyncResult> {
  const { database } = deps
  const now = options.now ?? deps.now?.() ?? new Date()
  const limit = options.limit ?? 40
  const result: MetricsSyncResult = { checked: 0, saved: 0, refused: 0, failed: 0, accountIds: [] }

  const oldest = new Date(now.getTime() - Math.max(...Object.values(WINDOW_DAYS), DEFAULT_WINDOW_DAYS) * 24 * HOUR)
  const rows = await database
    .select({
      publication: publicationsTable,
      readAt: postMetricsTable.recordedAt,
      readError: postMetricsTable.error
    })
    .from(publicationsTable)
    .leftJoin(
      postMetricsTable,
      and(
        eq(postMetricsTable.draftId, publicationsTable.draftId),
        eq(postMetricsTable.source, 'automatic')
      )
    )
    .where(
      and(
        eq(publicationsTable.status, 'published'),
        isNull(publicationsTable.deletedAt),
        isNotNull(publicationsTable.externalPostId),
        isNotNull(publicationsTable.draftId),
        isNotNull(publicationsTable.accountId),
        gt(publicationsTable.publishedAt, oldest),
        lt(publicationsTable.publishedAt, new Date(now.getTime() - FIRST_READ_AFTER_HOURS * HOUR)),
        options.accountId ? eq(publicationsTable.accountId, options.accountId) : undefined
      )
    )
    .orderBy(desc(publicationsTable.publishedAt))
    .limit(limit * 5)

  // The newest publication of each post, inside its window and due a read;
  // never-read first, then the longest unread.
  const seen = new Set<string>()
  const due = rows
    .filter(({ publication: p, readAt, readError }) => {
      if (seen.has(p.draftId!)) return false
      seen.add(p.draftId!)
      const windowDays = WINDOW_DAYS[p.platform] ?? DEFAULT_WINDOW_DAYS
      if (p.publishedAt!.getTime() < now.getTime() - windowDays * 24 * HOUR) return false
      if (!readAt) return true
      const every = readError ? RETRY_REFUSED_HOURS : READ_EVERY_HOURS
      return readAt.getTime() < now.getTime() - every * HOUR
    })
    .sort((a, b) => (a.readAt?.getTime() ?? 0) - (b.readAt?.getTime() ?? 0))
    .slice(0, limit)

  const refusedConnections = new Set<string>()
  const changed = new Set<string>()
  for (const { publication } of due) {
    const accountId = publication.accountId!
    const draftId = publication.draftId!
    try {
      const reader = await readerFor(deps, publication)
      if (!reader?.provider.postMetrics) continue
      result.checked++
      const save = (fields: Parameters<typeof upsertAutomaticResults>[1]['fields']) =>
        upsertAutomaticResults(database, {
          accountId,
          postId: draftId,
          publicationId: publication.id,
          platform: publication.platform,
          fields,
          now
        })
      if (refusedConnections.has(reader.connection.id)) {
        await save({ error: REFUSED_MESSAGE })
        result.refused++
        continue
      }
      try {
        const read = await reader.provider.postMetrics(reader.ctx, publication.externalPostId!)
        if (!read.metrics || read.metrics.length === 0) {
          // Not read by Buffer yet: looked at again next time.
          await save({ platformUpdatedAt: read.updatedAt })
          continue
        }
        const { values, extra } = fromProviderMetrics(read.metrics)
        await save({ values, extra, platformUpdatedAt: read.updatedAt })
        result.saved++
        changed.add(accountId)
      } catch (err) {
        if (
          err instanceof PlatformApiError &&
          (err.code === 'missing_permission' || err.code === 'reauth_required')
        ) {
          refusedConnections.add(reader.connection.id)
          const via = PROVIDER_NAMES[publication.publishingProvider] ?? 'The service'
          await save({
            error: publication.publishingProvider === 'buffer' ? REFUSED_MESSAGE : `${via} did not share this post's results.`
          })
          result.refused++
          continue
        }
        // Buffer limiting requests: the rest wait for the next pass.
        if (err instanceof PlatformApiError && err.code === 'rate_limited') break
        throw err
      }
    } catch (err) {
      result.failed++
      console.error(`Could not read the results of publication ${publication.id}:`, err)
    }
  }
  result.accountIds = [...changed]
  return result
}

