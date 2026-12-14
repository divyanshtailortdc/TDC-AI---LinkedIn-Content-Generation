import {
  accountsTable,
  identityPublishingSettingsTable,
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
 * Which provider an identity's posts go out through: Buffer, Postiz or
 * Bundle.social, never more than one. The identity's own setting
 * (identity_publishing_settings) wins; without one, its owner's
 * (publishing_settings, from when the choice was per user); without either,
 * Buffer. Every provider's connections stay saved; only the active one's are
 * used to publish, and the engine checks it again when each post goes out,
 * so nothing a browser sends can publish through an inactive one. No
 * `server-only` import, so tests can run it.
 */

/** As customers see them: Bundle.social is never named, it is the app's own "Direct connect". */
export const PROVIDER_NAMES: Record<PublishingProviderId, string> = {
  buffer: 'Buffer',
  postiz: 'Postiz',
  bundle: 'Direct connect'
}

/**
 * The active provider of the identity `accountId` (its owner's when it has
 * no setting of its own), or of the user alone when no identity is given.
 */
export async function getActiveProvider(
  database: PublishingDb,
  userId: string,
  accountId?: string | null
): Promise<PublishingProviderId> {
  if (accountId) {
    const [own] = await database
      .select({ activeProvider: identityPublishingSettingsTable.activeProvider })
      .from(identityPublishingSettingsTable)
      .where(
        and(
          eq(identityPublishingSettingsTable.accountId, accountId),
          eq(identityPublishingSettingsTable.userId, userId)
        )
      )
      .limit(1)
    if (own) return own.activeProvider
  }
  const [row] = await database
    .select({ activeProvider: publishingSettingsTable.activeProvider })
    .from(publishingSettingsTable)
    .where(eq(publishingSettingsTable.userId, userId))
    .limit(1)
  return row?.activeProvider ?? DEFAULT_PUBLISHING_PROVIDER
}

/**
 * SQL for "the active provider of the identity in `accountColumn`, owned by
 * the user in `userColumn`", for queries that must only see the active
 * provider's rows (a connection list, say). Without an identity column, the
 * user's own setting only.
 */
export const activeProviderSql = (
  userColumn: AnyColumn | SQL,
  accountColumn?: AnyColumn | SQL
): SQL<string> =>
  accountColumn
    ? sql<string>`coalesce((select ${identityPublishingSettingsTable.activeProvider} from ${identityPublishingSettingsTable} where ${identityPublishingSettingsTable.accountId} = ${accountColumn}), (select ${publishingSettingsTable.activeProvider} from ${publishingSettingsTable} where ${publishingSettingsTable.userId} = ${userColumn}), ${DEFAULT_PUBLISHING_PROVIDER})`
    : sql<string>`coalesce((select ${publishingSettingsTable.activeProvider} from ${publishingSettingsTable} where ${publishingSettingsTable.userId} = ${userColumn}), ${DEFAULT_PUBLISHING_PROVIDER})`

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
    /**
     * The identity to switch, which must be the user's. Without one, the
     * user's own setting, which every identity without its own follows.
     */
    accountId?: string
    ready?: (tx: PublishingDb) => Promise<void>
  },
  now = new Date()
): Promise<{ cancelled: number; autoPublishOff: number }> {
  if (input.from === input.to) {
    throw new ProviderSwitchError(`${PROVIDER_NAMES[input.to]} is already active.`, 'same')
  }
  if (input.accountId) return switchIdentityProvider(database, userId, { ...input, accountId: input.accountId }, now)
  // Identities with a setting of their own are not the user setting's.
  const ownSetting = sql`(${publicationsTable.accountId} is null or not exists (select 1 from ${identityPublishingSettingsTable} where ${identityPublishingSettingsTable.accountId} = ${publicationsTable.accountId}))`
  const ownConnectionSetting = sql`(${platformConnectionsTable.accountId} is null or not exists (select 1 from ${identityPublishingSettingsTable} where ${identityPublishingSettingsTable.accountId} = ${platformConnectionsTable.accountId}))`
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
          sql`(${publicationsTable.status} = 'scheduled' or (${publicationsTable.status} = 'publishing' and not (${postRequested})))`,
          ownSetting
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
          eq(platformConnectionsTable.autoPublish, true),
          ownConnectionSetting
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

/**
 * One identity's switch: the identity's row (in accounts, the user's own) is
 * locked, so of two switches at once the second sees the first's result and
 * is refused as stale; the compare is against the identity's effective
 * provider (its own setting, else its owner's). Only that identity's queued
 * posts and auto-publishing are touched.
 */
async function switchIdentityProvider(
  database: PublishingDb,
  userId: string,
  input: {
    from: PublishingProviderId
    to: PublishingProviderId
    accountId: string
    ready?: (tx: PublishingDb) => Promise<void>
  },
  now: Date
): Promise<{ cancelled: number; autoPublishOff: number }> {
  return database.transaction(async tx => {
    const [identity] = await tx
      .select({ id: accountsTable.id })
      .from(accountsTable)
      .where(and(eq(accountsTable.id, input.accountId), eq(accountsTable.userId, userId)))
      .for('update')
    if (!identity) {
      throw new ProviderSwitchError('Identity not found. Reload the page and try again.', 'stale')
    }
    const current = await getActiveProvider(tx, userId, input.accountId)
    if (current !== input.from) {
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
          eq(publicationsTable.accountId, input.accountId),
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
          eq(platformConnectionsTable.accountId, input.accountId),
          eq(platformConnectionsTable.publishingProvider, input.from),
          eq(platformConnectionsTable.autoPublish, true)
        )
      )
      .returning({ id: platformConnectionsTable.id })
    await tx
      .insert(identityPublishingSettingsTable)
      .values({ accountId: input.accountId, userId, activeProvider: input.to, version: 1, switchedAt: now })
      .onConflictDoUpdate({
        target: identityPublishingSettingsTable.accountId,
        set: {
          activeProvider: input.to,
          version: sql`${identityPublishingSettingsTable.version} + 1`,
          switchedAt: now,
          updatedAt: now
        }
      })
    return { cancelled: cancelled.length, autoPublishOff: autoPublishOff.length }
  })
}
