import {
  platformConnectionsTable,
  publicationsTable,
  publishingSettingsTable
} from '@/db/schema'
import { and, eq, sql, type AnyColumn, type SQL } from 'drizzle-orm'
import type { PublishingDb } from './connection'
import { postRequested } from './publication-queries'
import {
  DEFAULT_PUBLISHING_PROVIDER,
  type PublishingProviderId
} from './status'

/**
 * Which provider a user's posts go out through (publishing_settings): Buffer
 * or Postiz, never both. No row means Buffer. Both providers' connections
 * stay saved; only the active one's are used to publish, and the engine
 * checks it again when each post goes out, so nothing a browser sends can
 * publish through the inactive one. No `server-only` import, so tests can
 * run it.
 */

export const PROVIDER_NAMES: Record<PublishingProviderId, string> = {
  buffer: 'Buffer',
  postiz: 'Postiz'
}

/** The user's active provider. */
export async function getActiveProvider(
  database: PublishingDb,
  userId: string
): Promise<PublishingProviderId> {
  const [row] = await database
    .select({ activeProvider: publishingSettingsTable.activeProvider })
    .from(publishingSettingsTable)
    .where(eq(publishingSettingsTable.userId, userId))
    .limit(1)
  return row?.activeProvider ?? DEFAULT_PUBLISHING_PROVIDER
}

/**
 * SQL for "the active provider of the user in `userColumn`", for queries that
 * must only see the active provider's rows (a connection list, say).
 */
export const activeProviderSql = (userColumn: AnyColumn | SQL): SQL<string> =>
  sql<string>`coalesce((select ${publishingSettingsTable.activeProvider} from ${publishingSettingsTable} where ${publishingSettingsTable.userId} = ${userColumn}), ${DEFAULT_PUBLISHING_PROVIDER})`

export class ProviderSwitchError extends Error {
  constructor(
    message: string,
    readonly code: 'stale' | 'not_ready' | 'same'
  ) {
    super(message)
    this.name = 'ProviderSwitchError'
  }
}

/**
 * Makes `to` the user's active provider, if `from` still is (compare and set,
 * under the settings row's lock: of two switches at once, the second sees the
 * first's result and is refused as stale). In the same transaction:
 *
 *  - posts queued through the old provider that have not been sent yet are
 *    cancelled (they would otherwise go out through a provider the user just
 *    turned off); posts already handed to it are left to it to confirm;
 *  - auto-publishing is turned off on the old provider's connections.
 *
 * Nothing is deleted: both providers' connections and every publication stay.
 * `ready` is called inside the lock to check the new provider can publish
 * (configured, connected); it throws ProviderSwitchError to refuse.
 */
export async function switchPublishingProvider(
  database: PublishingDb,
  userId: string,
  input: {
    from: PublishingProviderId
    to: PublishingProviderId
    ready?: (tx: PublishingDb) => Promise<void>
  },
  now = new Date()
): Promise<{ cancelled: number; autoPublishOff: number }> {
  if (input.from === input.to) {
    throw new ProviderSwitchError(`${PROVIDER_NAMES[input.to]} is already active.`, 'same')
  }
  return database.transaction(async tx => {
    await tx
      .insert(publishingSettingsTable)
      .values({ userId })
      .onConflictDoNothing({ target: publishingSettingsTable.userId })
    const [settings] = await tx
      .select()
      .from(publishingSettingsTable)
      .where(eq(publishingSettingsTable.userId, userId))
      .for('update')
    if (!settings || settings.activeProvider !== input.from) {
      throw new ProviderSwitchError(
        'The publishing provider was changed meanwhile. Reload the page and try again.',
        'stale'
      )
    }
    await input.ready?.(tx)

    const name = PROVIDER_NAMES[input.from]
    const cancelled = await tx
      .update(publicationsTable)
      .set({
        status: 'cancelled',
        lockedAt: null,
        error: `Cancelled because publishing moved from ${name} to ${PROVIDER_NAMES[input.to]}. Publish or schedule it again.`,
        errorCode: 'not_connected',
        updatedAt: now
      })
      .where(
        and(
          eq(publicationsTable.userId, userId),
          eq(publicationsTable.publishingProvider, input.from),
          sql`(${publicationsTable.status} = 'scheduled' or (${publicationsTable.status} = 'publishing' and not (${postRequested})))`
        )
      )
      .returning({ id: publicationsTable.id })
    const autoPublishOff = await tx
      .update(platformConnectionsTable)
      .set({ autoPublish: false, autoPublishEnabledAt: null, updatedAt: now })
      .where(
        and(
          eq(platformConnectionsTable.userId, userId),
          eq(platformConnectionsTable.publishingProvider, input.from),
          eq(platformConnectionsTable.autoPublish, true)
        )
      )
      .returning({ id: platformConnectionsTable.id })
    await tx
      .update(publishingSettingsTable)
      .set({
        activeProvider: input.to,
        version: sql`${publishingSettingsTable.version} + 1`,
        switchedAt: now,
        updatedAt: now
      })
      .where(eq(publishingSettingsTable.userId, userId))
    return { cancelled: cancelled.length, autoPublishOff: autoPublishOff.length }
  })
}
