import {
  accountsTable,
  platformConnectionsTable,
  postizChannelExclusionsTable,
  postizChannelsTable,
  postizConnectionsTable,
  type PlatformConnection,
  type PostizChannelRow,
  type PostizConnection
} from '@/db/schema'
import { getPlatform } from '@/lib/platforms'
import { and, asc, eq, isNull, ne, notInArray, sql } from 'drizzle-orm'
import { matchChannel, type MatchCandidate, type MatchResult } from '../channel-matching'
import { changeAccount, disconnect, type PublishingDb } from '../connection'
import { ConnectionError, PlatformApiError } from '../errors'
import { PUBLISHING_PLATFORM_IDS, type PublishingPlatformId } from '../platform'
import type { FetchFn, PostizConfig } from '../provider'
import { cancelPendingPublications } from '../publication-queries'
import {
  deleteIntegration,
  listIntegrations,
  provisionOrganization,
  type PostizContext,
  type PostizIntegration
} from './api'
import { postizAccountKind, postizPlatformOf } from './networks'
import { encryptPostizKey, getPostizConnection, markPostizExpired, usablePostizKey } from './token'

/**
 * A user's Postiz connection (one per user: their own Postiz organization,
 * postiz_connections) and the channels in it (postiz_channels):
 *
 *   connectPostiz        create (once) or reopen the user's organization
 *   syncPostizChannels   list the channels again; restore and match identities
 *   linkPostizChannel    pick the channel a network publishes to, for an identity
 *   setChannelExcluded   mark a channel as not this identity's (remembered)
 *   removePostizChannel  remove a channel from the user's Postiz organization
 *   disconnectPostiz     stop publishing through Postiz; keep the organization
 *
 * Isolation: every user has their own organization and key, so Postiz itself
 * cannot list one user's channels to another. On top of that, every query
 * here filters on the signed-in user's id (never an id from a request alone),
 * and a channel can only be linked to an identity of the user whose
 * organization it is in. Takes the database as an argument so tests can run
 * it on any connection.
 */

const POSTIZ = 'postiz' as const

/** Syncing again sooner than this answers with what was read last time. */
export const MIN_POSTIZ_SYNC_INTERVAL_MS = 30_000

export type PostizOwner = { userId: string; identityId: string | null }

/** What talking to Postiz needs besides the key. */
type PostizDeps = { config: PostizConfig; fetchFn?: FetchFn; now?: Date }

const apiOf = (deps: PostizDeps, apiKey: string): PostizContext => ({
  baseUrl: deps.config.baseUrl,
  apiKey,
  fetchFn: deps.fetchFn
})

/**
 * Makes sure the user has their own Postiz organization and that it is
 * connected: created the first time (POST /enterprise/create-user, signed with
 * Postiz's JWT secret), reopened after a disconnect. The row is locked while
 * the organization is created, so two clicks can never create two.
 */
export async function connectPostiz(
  database: PublishingDb,
  deps: PostizDeps,
  userId: string
): Promise<PostizConnection> {
  const now = deps.now ?? new Date()
  return database.transaction(async tx => {
    await tx
      .insert(postizConnectionsTable)
      .values({ userId, status: 'disconnected' })
      .onConflictDoNothing({ target: postizConnectionsTable.userId })
    const [row] = await tx
      .select()
      .from(postizConnectionsTable)
      .where(eq(postizConnectionsTable.userId, userId))
      .for('update')
    if (!row) throw new Error('The Postiz connection row could not be created.')
    let columns: Partial<PostizConnection> = {}
    if (!row.apiKey || !row.postizOrgId) {
      const org = await provisionOrganization(
        { baseUrl: deps.config.baseUrl, jwtSecret: deps.config.jwtSecret, fetchFn: deps.fetchFn },
        userId,
        now.getTime()
      )
      columns = {
        postizOrgId: org.id,
        apiKey: encryptPostizKey(deps.config.encryptionKey, userId, org.apiKey)
      }
    }
    const [saved] = await tx
      .update(postizConnectionsTable)
      .set({
        ...columns,
        status: 'connected',
        lastError: null,
        ...(row.status !== 'connected' && { connectedAt: now }),
        updatedAt: now
      })
      .where(eq(postizConnectionsTable.id, row.id))
      .returning()
    return saved!
  })
}

/** A Postiz channel as the matcher sees it. */
const candidateOf = (c: Pick<PostizChannelRow, 'integrationId' | 'identifier' | 'name' | 'profile' | 'disabled' | 'removedAt'>): MatchCandidate | null => {
  const platform = postizPlatformOf(c.identifier)
  if (!platform) return null
  return {
    id: c.integrationId,
    platform,
    kind: postizAccountKind(c.identifier),
    name: c.name,
    handle: c.profile,
    usable: !c.disabled && !c.removedAt
  }
}

/**
 * Writes the channels Postiz just listed: new ones added, known ones
 * updated, ones it no longer lists kept with removed_at set. Returns the ids
 * that were not there (or were removed) before: what this connect added.
 */
async function writeChannels(
  tx: PublishingDb,
  connection: Pick<PostizConnection, 'id' | 'userId'>,
  channels: PostizIntegration[],
  now: Date
): Promise<Set<string>> {
  const before = await tx
    .select({ id: postizChannelsTable.integrationId })
    .from(postizChannelsTable)
    .where(
      and(
        eq(postizChannelsTable.connectionId, connection.id),
        isNull(postizChannelsTable.removedAt)
      )
    )
  const known = new Set(before.map(r => r.id))
  if (channels.length > 0) {
    const excluded = (column: string) => sql.raw(`excluded."${column}"`)
    await tx
      .insert(postizChannelsTable)
      .values(
        channels.map(c => ({
          connectionId: connection.id,
          userId: connection.userId,
          integrationId: c.id,
          identifier: c.identifier.slice(0, 40),
          name: c.name,
          avatarUrl: c.picture,
          profile: c.profile,
          disabled: c.disabled,
          removedAt: null,
          lastSyncedAt: now,
          updatedAt: now
        }))
      )
      .onConflictDoUpdate({
        target: [postizChannelsTable.connectionId, postizChannelsTable.integrationId],
        set: {
          identifier: excluded('identifier'),
          name: excluded('name'),
          avatarUrl: excluded('avatar_url'),
          profile: excluded('profile'),
          disabled: excluded('disabled'),
          removedAt: null,
          lastSyncedAt: now,
          updatedAt: now
        }
      })
  }
  await tx
    .update(postizChannelsTable)
    .set({ removedAt: now, updatedAt: now })
    .where(
      and(
        eq(postizChannelsTable.connectionId, connection.id),
        isNull(postizChannelsTable.removedAt),
        channels.length > 0
          ? notInArray(postizChannelsTable.integrationId, channels.map(c => c.id))
          : undefined
      )
    )
  return new Set(channels.map(c => c.id).filter(id => !known.has(id)))
}

/** The identity's profile links ({ linkedin: url, … }), only when it is the user's. */
async function profileLinksOf(
  tx: PublishingDb,
  owner: { userId: string; identityId: string }
): Promise<Partial<Record<string, string>> | null> {
  const [row] = await tx
    .select({ links: accountsTable.profileLinks })
    .from(accountsTable)
    .where(and(eq(accountsTable.id, owner.identityId), eq(accountsTable.userId, owner.userId)))
    .limit(1)
  return row ? ((row.links ?? {}) as Partial<Record<string, string>>) : null
}

/** What the matcher needs to know about one identity: its links, exclusions, and what is taken. */
async function matchFactsOf(
  tx: PublishingDb,
  owner: { userId: string; identityId: string }
) {
  const links = await profileLinksOf(tx, owner)
  if (!links) return null
  const exclusions = await tx
    .select({ id: postizChannelExclusionsTable.integrationId })
    .from(postizChannelExclusionsTable)
    .where(
      and(
        eq(postizChannelExclusionsTable.accountId, owner.identityId),
        eq(postizChannelExclusionsTable.userId, owner.userId)
      )
    )
  const rows = await tx
    .select({
      accountId: platformConnectionsTable.accountId,
      platform: platformConnectionsTable.platform,
      memberId: platformConnectionsTable.memberId,
      status: platformConnectionsTable.status
    })
    .from(platformConnectionsTable)
    .where(
      and(
        eq(platformConnectionsTable.userId, owner.userId),
        eq(platformConnectionsTable.publishingProvider, POSTIZ)
      )
    )
  const takenByOther = new Set(
    rows
      .filter(r => r.accountId !== owner.identityId && r.status !== 'disconnected')
      .map(r => r.memberId)
  )
  const own = new Map(
    rows.filter(r => r.accountId === owner.identityId).map(r => [r.platform, r])
  )
  return { links, excluded: new Set(exclusions.map(e => e.id)), takenByOther, own }
}

/** The columns of an identity's network connection through Postiz to `channel`. */
const linkedColumns = (
  connection: Pick<PostizConnection, 'id'>,
  channel: Pick<PostizChannelRow, 'integrationId' | 'name' | 'avatarUrl'>,
  now: Date
) => ({
  postizConnectionId: connection.id,
  bufferConnectionId: null,
  memberId: channel.integrationId,
  name: channel.name,
  pictureUrl: channel.avatarUrl,
  // The credential is the Postiz connection's key.
  accessToken: null,
  accessTokenExpiresAt: null,
  refreshToken: null,
  refreshTokenExpiresAt: null,
  scopes: [] as string[],
  status: 'connected' as const,
  lastError: null,
  updatedAt: now
})

/** Writes (or rewrites) the identity's Postiz connection for one network. */
async function upsertLink(
  tx: PublishingDb,
  connection: Pick<PostizConnection, 'id' | 'userId'>,
  identityId: string,
  platform: PublishingPlatformId,
  channel: Pick<PostizChannelRow, 'integrationId' | 'name' | 'avatarUrl'>,
  options: { keepSchedule: boolean; now: Date }
): Promise<PlatformConnection> {
  const columns = {
    ...linkedColumns(connection, channel, options.now),
    ...(!options.keepSchedule && {
      connectedAt: options.now,
      autoPublish: false,
      autoPublishEnabledAt: null
    })
  }
  const [row] = await tx
    .insert(platformConnectionsTable)
    .values({
      userId: connection.userId,
      accountId: identityId,
      platform,
      publishingProvider: POSTIZ,
      ...columns
    })
    .onConflictDoUpdate({
      target: [
        platformConnectionsTable.accountId,
        platformConnectionsTable.platform,
        platformConnectionsTable.publishingProvider
      ],
      set: columns
    })
    .returning()
  return row!
}

export type PostizSyncResult = {
  synced: boolean
  /** Networks matched (or restored) for the identity, without asking. */
  linked: PublishingPlatformId[]
  /** Networks where several accounts fit: the user picks. */
  ambiguous: Array<{ platform: PublishingPlatformId; candidateIds: string[] }>
}

/**
 * Brings the user's Postiz network connections in line with the channel list:
 *
 *  1. Every identity's connection through Postiz whose channel is listed and
 *     usable is working again (one that expired because the channel went away,
 *     or because Postiz was disconnected, is restored); one whose channel is
 *     gone expires, keeping its channel id, so a reconnect restores it.
 *  2. For `identityId`, each network in `platforms` with no connection
 *     through Postiz yet (or `force` for the network just connected) is
 *     matched (../channel-matching): linked when unambiguous, reported when
 *     several accounts fit. A network the user stopped is not linked again
 *     by a sync.
 */
async function reconcile(
  tx: PublishingDb,
  connection: PostizConnection,
  options: {
    identityId: string | null
    platforms: readonly PublishingPlatformId[]
    /** Networks to match even if the identity stopped them (the one just connected). */
    force: readonly PublishingPlatformId[]
    justAdded: ReadonlySet<string>
    now: Date
  }
): Promise<Omit<PostizSyncResult, 'synced'>> {
  const { now } = options
  const channels = await tx
    .select()
    .from(postizChannelsTable)
    .where(
      and(
        eq(postizChannelsTable.connectionId, connection.id),
        eq(postizChannelsTable.userId, connection.userId)
      )
    )
  const byId = new Map(channels.map(c => [c.integrationId, c]))

  // 1: every identity's Postiz connections, working or expired.
  const rows = await tx
    .select()
    .from(platformConnectionsTable)
    .where(
      and(
        eq(platformConnectionsTable.userId, connection.userId),
        eq(platformConnectionsTable.publishingProvider, POSTIZ),
        ne(platformConnectionsTable.status, 'disconnected')
      )
    )
    .for('update')
  for (const row of rows) {
    const channel = byId.get(row.memberId)
    const fits = channel && candidateOf(channel)?.usable && postizPlatformOf(channel.identifier) === row.platform
    if (fits) {
      await tx
        .update(platformConnectionsTable)
        .set(linkedColumns(connection, channel, now))
        .where(eq(platformConnectionsTable.id, row.id))
    } else if (row.status === 'connected') {
      await tx
        .update(platformConnectionsTable)
        .set({
          status: 'expired',
          lastError: `This ${getPlatform(row.platform).name} account is no longer connected in Postiz. Reconnect it in Settings.`,
          updatedAt: now
        })
        .where(eq(platformConnectionsTable.id, row.id))
    }
  }

  // 2: match the identity's networks.
  const linked: PublishingPlatformId[] = []
  const ambiguous: PostizSyncResult['ambiguous'] = []
  if (!options.identityId) return { linked, ambiguous }
  const owner = { userId: connection.userId, identityId: options.identityId }
  const facts = await matchFactsOf(tx, owner)
  if (!facts) return { linked, ambiguous }
  const candidates = channels.map(candidateOf).filter((c): c is MatchCandidate => c !== null)
  for (const platform of options.platforms) {
    const own = facts.own.get(platform)
    const forced = options.force.includes(platform)
    // A network the identity has (or had, and the user stopped) is left to
    // step 1 unless the user just connected it from this identity.
    if (own && !forced) continue
    if (own?.status === 'connected') {
      // Already publishing: an account just added is offered, never swapped in by itself.
      const added = candidates.filter(
        c => c.platform === platform && c.usable && options.justAdded.has(c.id) && c.id !== own.memberId
      )
      if (added.length > 0) {
        ambiguous.push({ platform, candidateIds: [own.memberId, ...added.map(c => c.id)] })
      }
      continue
    }
    const result: MatchResult = matchChannel(candidates, {
      platform,
      profileLink: facts.links[platform] ?? null,
      previousId: own?.memberId ?? null,
      excluded: facts.excluded,
      takenByOtherIdentity: facts.takenByOther,
      justAdded: options.justAdded
    })
    if (result.outcome === 'matched') {
      const channel = byId.get(result.id)!
      // Restoring an expired one to its own account keeps its schedule.
      const restored = own?.status === 'expired' && own.memberId === result.id
      if (own?.status === 'expired' && !restored) {
        await cancelPendingPublications(
          tx,
          { accountId: options.identityId, platform, publishingProvider: POSTIZ },
          {
            message: `Cancelled because a different ${getPlatform(platform).name} account was chosen.`,
            code: 'not_connected'
          },
          { includeUnsentInFlight: true, now }
        )
      }
      await upsertLink(tx, connection, options.identityId, platform, channel, {
        keepSchedule: restored,
        now
      })
      linked.push(platform)
    } else if (result.outcome === 'ambiguous') {
      ambiguous.push({ platform, candidateIds: result.candidateIds })
    }
  }
  return { linked, ambiguous }
}

/**
 * Reads the user's Postiz channels again (Sync in Settings, and after a
 * connect), restores and matches the identity's networks (reconcile). Postiz
 * refusing the key marks the connection expired. Within
 * MIN_POSTIZ_SYNC_INTERVAL_MS of the last sync, unless forced, it does nothing.
 */
export async function syncPostizChannels(
  database: PublishingDb,
  deps: PostizDeps,
  owner: PostizOwner,
  options: {
    platforms?: readonly PublishingPlatformId[]
    /** The network the user just connected from this identity. */
    connected?: PublishingPlatformId
    force?: boolean
  } = {}
): Promise<PostizSyncResult> {
  const now = deps.now ?? new Date()
  const connection = await getPostizConnection(database, owner.userId)
  if (!connection || connection.status === 'disconnected' || !connection.apiKey) {
    throw new ConnectionError('Connect Postiz first.', 'not_connected')
  }
  if (
    !options.force &&
    connection.status === 'connected' &&
    connection.lastSyncedAt &&
    now.getTime() - connection.lastSyncedAt.getTime() < MIN_POSTIZ_SYNC_INTERVAL_MS
  ) {
    return { synced: false, linked: [], ambiguous: [] }
  }
  const { apiKey, stored } = await usablePostizKey(
    database,
    deps.config.encryptionKey,
    { connectionId: connection.id, userId: owner.userId },
    now
  )
  let channels: PostizIntegration[]
  try {
    channels = await listIntegrations(apiOf(deps, apiKey))
  } catch (err) {
    if (err instanceof PlatformApiError && err.code === 'reauth_required') {
      const message = 'Postiz no longer accepts this connection. Reconnect Postiz.'
      await markPostizExpired(database, connection.id, stored, message, now)
      throw new ConnectionError(message, 'reauth_required')
    }
    throw err
  }
  return database.transaction(async tx => {
    const [current] = await tx
      .update(postizConnectionsTable)
      .set({ lastSyncedAt: now, updatedAt: now })
      .where(
        and(
          eq(postizConnectionsTable.id, connection.id),
          eq(postizConnectionsTable.userId, owner.userId),
          eq(postizConnectionsTable.status, 'connected')
        )
      )
      .returning()
    // Disconnected while Postiz was being read: nothing to write.
    if (!current) return { synced: false, linked: [], ambiguous: [] }
    const justAdded = await writeChannels(tx, current, channels, now)
    const result = await reconcile(tx, current, {
      identityId: owner.identityId,
      platforms: options.platforms ?? PUBLISHING_PLATFORM_IDS,
      force: options.connected ? [options.connected] : [],
      justAdded: options.connected ? justAdded : new Set(),
      now
    })
    return { synced: true, ...result }
  })
}

/** The user's channel, as last synced, if it is still in their organization. */
async function ownedChannel(
  tx: PublishingDb,
  connection: Pick<PostizConnection, 'id'>,
  userId: string,
  integrationId: string
) {
  const [channel] = await tx
    .select()
    .from(postizChannelsTable)
    .where(
      and(
        eq(postizChannelsTable.connectionId, connection.id),
        eq(postizChannelsTable.userId, userId),
        eq(postizChannelsTable.integrationId, integrationId),
        isNull(postizChannelsTable.removedAt)
      )
    )
    .limit(1)
  return channel ?? null
}

async function connectedPostiz(database: PublishingDb, userId: string) {
  const connection = await getPostizConnection(database, userId)
  if (!connection || connection.status === 'disconnected') {
    throw new ConnectionError('Connect Postiz first.', 'not_connected')
  }
  if (connection.status === 'expired') {
    throw new ConnectionError('Your Postiz connection needs reconnecting. Reconnect Postiz first.', 'reauth_required')
  }
  return connection
}

/**
 * Publishes `platform` for the identity as one of the channels in the user's
 * Postiz organization (as last synced). Picking a channel also lifts its
 * exclusion for this identity. Switching to another channel turns
 * auto-publishing off and cancels that network's posts waiting through Postiz.
 */
export async function linkPostizChannel(
  database: PublishingDb,
  owner: { userId: string; identityId: string },
  platform: PublishingPlatformId,
  integrationId: string,
  now = new Date()
): Promise<PlatformConnection> {
  const name = getPlatform(platform).name
  const connection = await connectedPostiz(database, owner.userId)
  return database.transaction(async tx => {
    if (!(await profileLinksOf(tx, owner))) {
      throw new ConnectionError('Identity not found.', 'not_connected')
    }
    const channel = await ownedChannel(tx, connection, owner.userId, integrationId)
    if (!channel || postizPlatformOf(channel.identifier) !== platform) {
      throw new ConnectionError(
        `That ${name} account is not in your Postiz accounts. Sync, then pick again.`,
        'not_connected'
      )
    }
    if (channel.disabled) {
      throw new ConnectionError(
        `This ${name} account is disabled in Postiz. Reconnect it, then sync.`,
        'missing_permission'
      )
    }
    await tx
      .delete(postizChannelExclusionsTable)
      .where(
        and(
          eq(postizChannelExclusionsTable.accountId, owner.identityId),
          eq(postizChannelExclusionsTable.userId, owner.userId),
          eq(postizChannelExclusionsTable.integrationId, integrationId)
        )
      )
    const [existing] = await tx
      .select()
      .from(platformConnectionsTable)
      .where(
        and(
          eq(platformConnectionsTable.accountId, owner.identityId),
          eq(platformConnectionsTable.platform, platform),
          eq(platformConnectionsTable.publishingProvider, POSTIZ)
        )
      )
      .for('update')
    if (existing?.status === 'connected' && existing.postizConnectionId === connection.id) {
      return (await changeAccount(
        tx,
        owner.identityId,
        platform,
        { memberId: channel.integrationId, name: channel.name, pictureUrl: channel.avatarUrl },
        now,
        POSTIZ
      ))!
    }
    const working = Boolean(existing && existing.status !== 'disconnected')
    const switched = working && existing!.memberId !== channel.integrationId
    const row = await upsertLink(tx, connection, owner.identityId, platform, channel, {
      keepSchedule: working && !switched,
      now
    })
    if (switched) {
      await cancelPendingPublications(
        tx,
        { accountId: owner.identityId, platform, publishingProvider: POSTIZ },
        { message: `Cancelled because a different ${name} account was chosen.`, code: 'not_connected' },
        { includeUnsentInFlight: true, now }
      )
    }
    return row
  })
}

/**
 * Marks a channel as not this identity's (`excluded`), or lifts that. An
 * excluded channel is never matched to the identity by itself, across syncs
 * and reconnects (Postiz keeps its id); if the identity publishes to it now,
 * that network stops (its waiting posts cancelled).
 */
export async function setChannelExcluded(
  database: PublishingDb,
  owner: { userId: string; identityId: string },
  integrationId: string,
  excluded: boolean,
  now = new Date()
): Promise<void> {
  const connection = await getPostizConnection(database, owner.userId)
  if (!connection) throw new ConnectionError('Connect Postiz first.', 'not_connected')
  await database.transaction(async tx => {
    if (!(await profileLinksOf(tx, owner))) {
      throw new ConnectionError('Identity not found.', 'not_connected')
    }
    const [channel] = await tx
      .select({ id: postizChannelsTable.integrationId })
      .from(postizChannelsTable)
      .where(
        and(
          eq(postizChannelsTable.connectionId, connection.id),
          eq(postizChannelsTable.userId, owner.userId),
          eq(postizChannelsTable.integrationId, integrationId)
        )
      )
      .limit(1)
    if (!channel) throw new ConnectionError('That account is not in your Postiz accounts.', 'not_connected')
    if (!excluded) {
      await tx
        .delete(postizChannelExclusionsTable)
        .where(
          and(
            eq(postizChannelExclusionsTable.accountId, owner.identityId),
            eq(postizChannelExclusionsTable.userId, owner.userId),
            eq(postizChannelExclusionsTable.integrationId, integrationId)
          )
        )
      return
    }
    await tx
      .insert(postizChannelExclusionsTable)
      .values({ accountId: owner.identityId, userId: owner.userId, integrationId })
      .onConflictDoNothing()
    const using = await tx
      .select({ platform: platformConnectionsTable.platform })
      .from(platformConnectionsTable)
      .where(
        and(
          eq(platformConnectionsTable.accountId, owner.identityId),
          eq(platformConnectionsTable.userId, owner.userId),
          eq(platformConnectionsTable.publishingProvider, POSTIZ),
          eq(platformConnectionsTable.memberId, integrationId),
          ne(platformConnectionsTable.status, 'disconnected')
        )
      )
    for (const row of using) {
      await disconnect(tx, owner.identityId, row.platform, now, POSTIZ)
    }
  })
}

/**
 * Removes a channel from the user's Postiz organization (Postiz soft-deletes
 * it; reconnecting the same account later revives the same id, and with it
 * the identities' mappings and exclusions). Every identity publishing to it
 * stops, its waiting posts cancelled. Nothing is removed from the network.
 */
export async function removePostizChannel(
  database: PublishingDb,
  deps: PostizDeps,
  userId: string,
  integrationId: string
): Promise<{ cancelled: number }> {
  const now = deps.now ?? new Date()
  const connection = await connectedPostiz(database, userId)
  const channel = await ownedChannel(database, connection, userId, integrationId)
  if (!channel) throw new ConnectionError('That account is not in your Postiz accounts.', 'not_connected')
  const { apiKey } = await usablePostizKey(
    database,
    deps.config.encryptionKey,
    { connectionId: connection.id, userId },
    now
  )
  await deleteIntegration(apiOf(deps, apiKey), integrationId)
  return database.transaction(async tx => {
    await tx
      .update(postizChannelsTable)
      .set({ removedAt: now, updatedAt: now })
      .where(eq(postizChannelsTable.id, channel.id))
    const using = await tx
      .select({ accountId: platformConnectionsTable.accountId, platform: platformConnectionsTable.platform })
      .from(platformConnectionsTable)
      .where(
        and(
          eq(platformConnectionsTable.userId, userId),
          eq(platformConnectionsTable.publishingProvider, POSTIZ),
          eq(platformConnectionsTable.memberId, integrationId),
          ne(platformConnectionsTable.status, 'disconnected')
        )
      )
    let cancelled = 0
    for (const row of using) {
      if (!row.accountId) continue
      cancelled += (await disconnect(tx, row.accountId, row.platform, now, POSTIZ))?.cancelled ?? 0
    }
    return { cancelled }
  })
}

/**
 * Stops publishing through Postiz for every identity of the user: waiting
 * posts through Postiz are cancelled and auto-publishing turns off. The
 * organization, its key and its channels are kept, and each identity's
 * network connection waits ('expired') with its channel, so connecting
 * Postiz again restores them. Null when Postiz was not connected.
 */
export async function disconnectPostiz(
  database: PublishingDb,
  userId: string,
  now = new Date()
): Promise<{ cancelled: number } | null> {
  return database.transaction(async tx => {
    const [row] = await tx
      .update(postizConnectionsTable)
      .set({ status: 'disconnected', lastError: null, updatedAt: now })
      .where(
        and(
          eq(postizConnectionsTable.userId, userId),
          ne(postizConnectionsTable.status, 'disconnected')
        )
      )
      .returning({ id: postizConnectionsTable.id })
    if (!row) return null
    const networks = await tx
      .update(platformConnectionsTable)
      .set({
        status: 'expired',
        lastError: 'Postiz was disconnected. Connect Postiz again to publish here.',
        autoPublish: false,
        autoPublishEnabledAt: null,
        updatedAt: now
      })
      .where(
        and(
          eq(platformConnectionsTable.userId, userId),
          eq(platformConnectionsTable.publishingProvider, POSTIZ),
          eq(platformConnectionsTable.status, 'connected')
        )
      )
      .returning({ accountId: platformConnectionsTable.accountId })
    let cancelled = 0
    for (const accountId of new Set(networks.map(n => n.accountId))) {
      if (!accountId) continue
      cancelled += await cancelPendingPublications(
        tx,
        { accountId, publishingProvider: POSTIZ },
        { message: 'Cancelled because Postiz was disconnected.', code: 'not_connected' },
        { includeUnsentInFlight: true, now }
      )
    }
    return { cancelled }
  })
}

// ---------------------------------------------------------------------------
// What the browser may see: never a key
// ---------------------------------------------------------------------------

export type PostizChannelSummary = {
  integrationId: string
  identifier: string
  platform: PublishingPlatformId | null
  kind: 'personal' | 'page' | null
  name: string
  handle: string | null
  avatarUrl: string | null
  disabled: boolean
  /** The user marked it as not the active identity's. */
  excluded: boolean
  /** Another identity of the user publishes to it. */
  usedByOtherIdentity: boolean
}

export type PostizSummary = {
  status: PostizConnection['status']
  connectedAt: string
  lastSyncedAt: string | null
  lastError: string | null
  channels: PostizChannelSummary[]
  /** Per network the identity has no working connection for: what the matcher says. */
  suggestions: Partial<Record<PublishingPlatformId, MatchResult>>
}

/** The user's Postiz connection and channels, for the active identity; null when never connected. */
export async function getPostizSummary(
  database: PublishingDb,
  owner: PostizOwner
): Promise<PostizSummary | null> {
  const connection = await getPostizConnection(database, owner.userId)
  if (!connection) return null
  const channels = await database
    .select()
    .from(postizChannelsTable)
    .where(
      and(
        eq(postizChannelsTable.connectionId, connection.id),
        eq(postizChannelsTable.userId, owner.userId),
        isNull(postizChannelsTable.removedAt)
      )
    )
    .orderBy(asc(postizChannelsTable.identifier), asc(postizChannelsTable.name))
  const facts = owner.identityId
    ? await matchFactsOf(database, { userId: owner.userId, identityId: owner.identityId })
    : null
  const suggestions: PostizSummary['suggestions'] = {}
  if (facts && connection.status === 'connected') {
    const candidates = channels.map(candidateOf).filter((c): c is MatchCandidate => c !== null)
    for (const platform of PUBLISHING_PLATFORM_IDS) {
      const own = facts.own.get(platform)
      if (own && own.status === 'connected') continue
      suggestions[platform] = matchChannel(candidates, {
        platform,
        profileLink: facts.links[platform] ?? null,
        previousId: own?.memberId ?? null,
        excluded: facts.excluded,
        takenByOtherIdentity: facts.takenByOther
      })
    }
  }
  return {
    status: connection.status,
    connectedAt: connection.connectedAt.toISOString(),
    lastSyncedAt: connection.lastSyncedAt?.toISOString() ?? null,
    lastError: connection.lastError,
    channels: channels.map(c => ({
      integrationId: c.integrationId,
      identifier: c.identifier,
      platform: postizPlatformOf(c.identifier),
      kind: postizAccountKind(c.identifier),
      name: c.name,
      handle: c.profile,
      avatarUrl: c.avatarUrl,
      disabled: c.disabled,
      excluded: facts?.excluded.has(c.integrationId) ?? false,
      usedByOtherIdentity: facts?.takenByOther.has(c.integrationId) ?? false
    })),
    suggestions
  }
}

