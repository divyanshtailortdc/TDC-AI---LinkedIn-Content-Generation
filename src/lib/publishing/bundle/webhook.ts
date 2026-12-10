import { createHash } from 'node:crypto'
import {
  bundleTeamsTable,
  bundleWebhookEventsTable,
  platformConnectionsTable,
  publicationsTable
} from '@/db/schema'
import { and, eq, isNull, sql } from 'drizzle-orm'
import type { PublishingDb } from '../connection'
import { confirmPendingPublications, type PublishDeps } from '../engine'
import { verifyWebhookSignature } from './api'
import { type BundleDeps, syncBundleTeamById } from './connection'

/**
 * Bundle.social's webhooks (docs/BUNDLE_SOCIAL.md), configured once for the
 * app's organization. A delivery is handled only when its x-signature checks
 * out against the signing secret, and even then its contents are only a hint
 * of what to look at: post states and connected accounts are read again
 * from Bundle's API (the source of truth) through the same paths as polling
 * and Sync. Each delivery is handled once, by a hash of its body. No
 * `server-only` import, so tests can run it.
 */

export type BundleWebhookOutcome =
  | { status: 'invalid_signature' }
  | { status: 'invalid_payload' }
  | { status: 'duplicate' }
  | { status: 'ignored'; type: string }
  | { status: 'processed'; type: string }

type Event = { type: string; data: Record<string, unknown> }

const str = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 && value.length <= 200 ? value : null

function parseEvent(rawBody: string): Event | null {
  try {
    const value = JSON.parse(rawBody) as unknown
    if (!value || typeof value !== 'object') return null
    const record = value as Record<string, unknown>
    if (typeof record.type !== 'string' || record.type.length > 60) return null
    if (!record.data || typeof record.data !== 'object' || Array.isArray(record.data)) return null
    return { type: record.type, data: record.data as Record<string, unknown> }
  } catch {
    return null
  }
}

/** The team an event concerns, and the post or account id in it. */
function idsOf(event: Event): { teamId: string | null; resourceId: string | null } {
  const { type, data } = event
  if (type.startsWith('team.')) return { teamId: str(data.id), resourceId: str(data.id) }
  if (type === 'post.externally-deleted') return { teamId: str(data.teamId), resourceId: str(data.postId) }
  return { teamId: str(data.teamId), resourceId: str(data.id) }
}

/** The app's publications of a Bundle post, in the team the event names. */
async function publicationsOf(database: PublishingDb, postId: string, bundleTeamId: string | null) {
  if (!bundleTeamId) return []
  return database
    .select({ id: publicationsTable.id, draftId: publicationsTable.draftId, status: publicationsTable.status })
    .from(publicationsTable)
    .innerJoin(platformConnectionsTable, eq(platformConnectionsTable.id, publicationsTable.connectionId))
    .innerJoin(bundleTeamsTable, eq(bundleTeamsTable.id, platformConnectionsTable.bundleTeamRef))
    .where(
      and(
        eq(publicationsTable.publishingProvider, 'bundle'),
        eq(publicationsTable.externalPostId, postId),
        // The same team as the event's, so an event can only touch its own customer's posts.
        eq(bundleTeamsTable.bundleTeamId, bundleTeamId)
      )
    )
}

async function dispatch(
  database: PublishingDb,
  deps: { bundle: BundleDeps; publish: PublishDeps },
  event: Event,
  now: Date
): Promise<boolean> {
  const { teamId, resourceId } = idsOf(event)
  switch (event.type) {
    case 'post.published': {
      if (!resourceId) return false
      const rows = await publicationsOf(database, resourceId, teamId)
      const draftIds = rows
        .filter(r => r.status === 'publishing' && r.draftId)
        .map(r => r.draftId as string)
      // Confirmed from Bundle's API (GET /post/{id}), not from this payload.
      if (draftIds.length > 0) await confirmPendingPublications(deps.publish, { draftIds })
      return true
    }
    case 'post.externally-deleted': {
      if (!resourceId) return false
      const rows = await publicationsOf(database, resourceId, teamId)
      for (const row of rows.filter(r => r.status === 'published')) {
        // No longer on the platform: the record stays, the post can go out again.
        await database
          .update(publicationsTable)
          .set({ deletedAt: now, updatedAt: now })
          .where(and(eq(publicationsTable.id, row.id), isNull(publicationsTable.deletedAt)))
      }
      return true
    }
    case 'social-account.created':
    case 'social-account.updated':
    case 'social-account.deleted':
    case 'team.updated':
      // The accounts are read again from Bundle.
      if (teamId) await syncBundleTeamById(database, deps.bundle, teamId)
      return true
    case 'team.deleted': {
      if (!teamId) return false
      const [team] = await database
        .update(bundleTeamsTable)
        .set({ bundleTeamId: null, lastError: 'The team was removed.', updatedAt: now })
        .where(eq(bundleTeamsTable.bundleTeamId, teamId))
        .returning({ id: bundleTeamsTable.id })
      if (team) {
        await database
          .update(platformConnectionsTable)
          .set({
            status: 'expired',
            lastError: 'This account is no longer connected. Connect it again in Settings → Integrations.',
            updatedAt: now
          })
          .where(
            and(
              eq(platformConnectionsTable.bundleTeamRef, team.id),
              eq(platformConnectionsTable.status, 'connected')
            )
          )
      }
      return true
    }
    default:
      // Bundle may add event types; unknown ones are acknowledged and skipped.
      return false
  }
}

/**
 * Verifies and handles one delivery. Throws when handling failed (the route
 * then answers 500, so Bundle delivers it again); the event stays
 * unprocessed and a redelivery is handled, never skipped as a duplicate.
 */
export async function handleBundleWebhook(
  database: PublishingDb,
  deps: { bundle: BundleDeps; publish: PublishDeps; secret: string },
  input: { rawBody: string; signature: string | null },
  now = new Date()
): Promise<BundleWebhookOutcome> {
  if (!verifyWebhookSignature(input.rawBody, input.signature, deps.secret)) {
    return { status: 'invalid_signature' }
  }
  const event = parseEvent(input.rawBody)
  if (!event) return { status: 'invalid_payload' }
  const eventKey = createHash('sha256').update(input.rawBody).digest('hex')
  const { teamId, resourceId } = idsOf(event)
  await database
    .insert(bundleWebhookEventsTable)
    .values({ eventKey, type: event.type, bundleTeamId: teamId, resourceId, receivedAt: now })
    .onConflictDoNothing({ target: bundleWebhookEventsTable.eventKey })
  // One already handled is not handled again. Two deliveries of the same
  // event at once may both run: handling only re-reads Bundle and writes
  // under the engine's and the sync's own guards, so that is harmless.
  const [claimed] = await database
    .update(bundleWebhookEventsTable)
    .set({ attempts: sql`${bundleWebhookEventsTable.attempts} + 1` })
    .where(and(eq(bundleWebhookEventsTable.eventKey, eventKey), isNull(bundleWebhookEventsTable.processedAt)))
    .returning({ id: bundleWebhookEventsTable.id, attempts: bundleWebhookEventsTable.attempts })
  if (!claimed) return { status: 'duplicate' }
  try {
    const handled = await dispatch(database, deps, event, now)
    await database
      .update(bundleWebhookEventsTable)
      .set({ processedAt: new Date(), lastError: null })
      .where(eq(bundleWebhookEventsTable.id, claimed.id))
    return handled ? { status: 'processed', type: event.type } : { status: 'ignored', type: event.type }
  } catch (err) {
    await database
      .update(bundleWebhookEventsTable)
      .set({ lastError: err instanceof Error ? err.message.slice(0, 300) : 'Handling failed' })
      .where(eq(bundleWebhookEventsTable.id, claimed.id))
    throw err
  }
}
