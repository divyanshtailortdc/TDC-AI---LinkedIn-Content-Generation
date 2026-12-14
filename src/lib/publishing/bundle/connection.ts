import {
  accountsTable,
  bundleAccountsTable,
  bundleTeamsTable,
  platformConnectionsTable,
  type BundleChannel,
  type BundleTeam
} from '@/db/schema'
import { getPlatform } from '@/lib/platforms'
import { and, eq, isNull, notInArray, sql } from 'drizzle-orm'
import { disconnect, type PublishingDb } from '../connection'
import { ConnectionError } from '../errors'
import { PUBLISHING_PLATFORM_IDS, type PublishingPlatformId } from '../platform'
import type { BundleConfig, FetchFn } from '../provider'
import { cancelPendingPublications } from '../publication-queries'
import {
  type BundleContext,
  type BundleSocialAccount,
  createConnectUrl,
  createTeam,
  disconnectAccount,
  findTeamByName,
  getAccountByType,
  getTeamAccounts,
  setChannel
} from './api'
import {
  BUNDLE_TYPE_OF,
  type BundleType,
  bundlePlatformOf,
  canSetChannel,
  connectErrorKind,
  connectExtrasFor,
  connectOptionOf,
  needsChannel,
  reconnectsInPlace
} from './networks'

/**
 * An identity's Bundle.social team and the social accounts in it
 * (docs/BUNDLE_SOCIAL.md):
 *
 *   ensureBundleTeam        create (once) or find the identity's team
 *   syncBundleTeam          read the team's accounts from Bundle; keep the
 *                           cache and the identity's network connections in line
 *   startBundleConnect      the platform's sign-in link for one type
 *   finishBundleConnect     after the sign-in: what Bundle now has, verified
 *   chooseBundleChannel     pick the page / channel / profile to publish as
 *   disconnectBundleAccount remove one account from the team
 *   getBundleSummary        what Settings shows
 *
 * Isolation: one team per identity; every query filters on the signed-in
 * user's id and the identity (checked to be theirs), never on an id from a
 * request alone; and every account Bundle returns is checked to belong to
 * the team asked about. Takes the database as an argument so tests can run
 * it on any connection.
 */

const BUNDLE = 'bundle' as const

/** Syncing again sooner than this answers with what was read last time. */
export const MIN_BUNDLE_SYNC_INTERVAL_MS = 30_000

export type BundleOwner = { userId: string; identityId: string }

/** The team already has an account of this type: Bundle allows one per type. */
export class BundleAlreadyConnectedError extends ConnectionError {
  constructor(message: string) {
    super(message, 'not_connected')
    this.name = 'BundleAlreadyConnectedError'
  }
}
export type BundleDeps = { config: BundleConfig; fetchFn?: FetchFn; now?: Date }

const apiOf = (deps: BundleDeps): BundleContext => ({
  baseUrl: deps.config.baseUrl,
  apiKey: deps.config.apiKey,
  fetchFn: deps.fetchFn
})

/**
 * The team's name in Bundle: the identity's id, never anything about the
 * customer. Also how a team whose creation answer was lost is found again.
 */
export const teamNameFor = (identityId: string) => `tdc-identity-${identityId}`

async function ownedIdentity(tx: PublishingDb, owner: BundleOwner) {
  const [row] = await tx
    .select({ id: accountsTable.id })
    .from(accountsTable)
    .where(and(eq(accountsTable.id, owner.identityId), eq(accountsTable.userId, owner.userId)))
    .limit(1)
  if (!row) throw new ConnectionError('Identity not found.', 'not_connected')
}

/** The identity's team row, or null before its first connect. */
export async function getBundleTeam(database: PublishingDb, owner: BundleOwner): Promise<BundleTeam | null> {
  const [row] = await database
    .select()
    .from(bundleTeamsTable)
    .where(and(eq(bundleTeamsTable.accountId, owner.identityId), eq(bundleTeamsTable.userId, owner.userId)))
    .limit(1)
  return row ?? null
}

/**
 * The identity's Bundle team, created the first time. The row is locked
 * while the team is created, so two clicks at once can never create two;
 * and a team created by a request whose answer was lost is found by its
 * name and reused, so a retry never makes a second either.
 */
export async function ensureBundleTeam(
  database: PublishingDb,
  deps: BundleDeps,
  owner: BundleOwner
): Promise<BundleTeam & { bundleTeamId: string }> {
  const now = deps.now ?? new Date()
  return database.transaction(async tx => {
    await ownedIdentity(tx, owner)
    await tx
      .insert(bundleTeamsTable)
      .values({ userId: owner.userId, accountId: owner.identityId })
      .onConflictDoNothing({ target: bundleTeamsTable.accountId })
    const [row] = await tx
      .select()
      .from(bundleTeamsTable)
      .where(and(eq(bundleTeamsTable.accountId, owner.identityId), eq(bundleTeamsTable.userId, owner.userId)))
      .for('update')
    if (!row) throw new ConnectionError('Identity not found.', 'not_connected')
    if (row.bundleTeamId) return row as BundleTeam & { bundleTeamId: string }
    const name = teamNameFor(owner.identityId)
    const team = (await findTeamByName(apiOf(deps), name)) ?? (await createTeam(apiOf(deps), name))
    const [saved] = await tx
      .update(bundleTeamsTable)
      .set({ bundleTeamId: team.id, lastError: null, updatedAt: now })
      .where(eq(bundleTeamsTable.id, row.id))
      .returning()
    return saved as BundleTeam & { bundleTeamId: string }
  })
}

const accountName = (a: Pick<BundleSocialAccount, 'displayName' | 'username'>) =>
  a.displayName ?? a.username ?? null

/** The selected channel's details, when the account publishes as one of its channels. */
const selectedChannel = (a: Pick<BundleSocialAccount, 'externalId' | 'channels'>) =>
  a.externalId ? (a.channels.find(c => c.id === a.externalId) ?? null) : null

/** Ready to publish: connected, a target chosen where one is needed, not about to be removed. */
const isReady = (a: Pick<BundleSocialAccount, 'type' | 'externalId' | 'deleteOn'>) =>
  !a.deleteOn && (!needsChannel(a.type) || Boolean(a.externalId))

/**
 * Brings the cache and the identity's network connections in line with the
 * accounts Bundle lists for its team (Bundle is the source of truth):
 *
 *  - each listed account is saved; one no longer listed gets removed_at;
 *  - a network the app publishes to whose account is ready is connected
 *    (a different account than before cancels what was queued for the old
 *    one); one that needs a page chosen or reconnecting, or is gone, stops
 *    publishing ('expired', with the reason) until it is fixed.
 */
async function reconcile(
  tx: PublishingDb,
  team: BundleTeam & { bundleTeamId: string },
  accounts: BundleSocialAccount[],
  now: Date
) {
  const listed = accounts.filter(a => a.teamId === team.bundleTeamId)
  for (const a of listed) {
    const channel = selectedChannel(a)
    const values = {
      socialAccountId: a.id,
      username: channel?.username ?? a.username,
      displayName: channel?.name ?? accountName(a),
      avatarUrl: channel?.avatarUrl ?? a.avatarUrl,
      externalId: a.externalId,
      channels: a.channels,
      deleteOn: a.deleteOn,
      removedAt: null,
      lastSyncedAt: now,
      updatedAt: now
    }
    await tx
      .insert(bundleAccountsTable)
      .values({ teamRef: team.id, userId: team.userId, accountId: team.accountId, type: a.type, ...values })
      .onConflictDoUpdate({ target: [bundleAccountsTable.teamRef, bundleAccountsTable.type], set: values })
  }
  await tx
    .update(bundleAccountsTable)
    .set({ removedAt: now, updatedAt: now })
    .where(
      and(
        eq(bundleAccountsTable.teamRef, team.id),
        isNull(bundleAccountsTable.removedAt),
        listed.length > 0 ? notInArray(bundleAccountsTable.type, listed.map(a => a.type)) : undefined
      )
    )

  for (const platform of PUBLISHING_PLATFORM_IDS) {
    const type = BUNDLE_TYPE_OF[platform]
    const account = listed.find(a => a.type === type)
    const name = getPlatform(platform).name
    const [existing] = await tx
      .select()
      .from(platformConnectionsTable)
      .where(
        and(
          eq(platformConnectionsTable.accountId, team.accountId),
          eq(platformConnectionsTable.platform, platform),
          eq(platformConnectionsTable.publishingProvider, BUNDLE)
        )
      )
      .for('update')
    if (account && isReady(account)) {
      const channel = selectedChannel(account)
      const switched = Boolean(existing && existing.status !== 'disconnected' && existing.memberId !== account.id)
      const fresh = !existing || existing.status === 'disconnected' || switched
      const columns = {
        bundleTeamRef: team.id,
        bufferConnectionId: null,
        postizConnectionId: null,
        memberId: account.id,
        name: channel?.name ?? accountName(account),
        pictureUrl: channel?.avatarUrl ?? account.avatarUrl,
        accessToken: null,
        accessTokenExpiresAt: null,
        refreshToken: null,
        refreshTokenExpiresAt: null,
        scopes: [] as string[],
        status: 'connected' as const,
        lastError: null,
        updatedAt: now,
        ...(fresh && { connectedAt: now, autoPublish: false, autoPublishEnabledAt: null })
      }
      await tx
        .insert(platformConnectionsTable)
        .values({ userId: team.userId, accountId: team.accountId, platform, publishingProvider: BUNDLE, ...columns })
        .onConflictDoUpdate({
          target: [
            platformConnectionsTable.accountId,
            platformConnectionsTable.platform,
            platformConnectionsTable.publishingProvider
          ],
          set: columns
        })
      if (switched) {
        await cancelPendingPublications(
          tx,
          { accountId: team.accountId, platform, publishingProvider: BUNDLE },
          { message: `Cancelled because a different ${name} account was connected.`, code: 'not_connected' },
          { includeUnsentInFlight: true, now }
        )
      }
      continue
    }
    if (!existing || existing.status !== 'connected') continue
    const lastError = !account
      ? `This ${name} account is no longer connected. Connect it again in Settings → Integrations.`
      : account.deleteOn
        ? `${name} stopped accepting this connection. Reconnect it in Settings → Integrations.`
        : `Choose the ${name} page or channel to publish to in Settings → Integrations.`
    await tx
      .update(platformConnectionsTable)
      .set({ status: 'expired', lastError, updatedAt: now })
      .where(eq(platformConnectionsTable.id, existing.id))
  }
}

/**
 * Reads the identity's team from Bundle and reconciles. Does nothing before
 * the identity's first connect (no team), or within
 * MIN_BUNDLE_SYNC_INTERVAL_MS of the last sync unless forced.
 */
export async function syncBundleTeam(
  database: PublishingDb,
  deps: BundleDeps,
  owner: BundleOwner,
  options: { force?: boolean } = {}
): Promise<{ synced: boolean }> {
  const now = deps.now ?? new Date()
  const team = await getBundleTeam(database, owner)
  if (!team?.bundleTeamId) return { synced: false }
  if (
    !options.force &&
    team.lastSyncedAt &&
    now.getTime() - team.lastSyncedAt.getTime() < MIN_BUNDLE_SYNC_INTERVAL_MS
  ) {
    return { synced: false }
  }
  let accounts: BundleSocialAccount[]
  try {
    accounts = await getTeamAccounts(apiOf(deps), team.bundleTeamId)
  } catch (err) {
    await database
      .update(bundleTeamsTable)
      .set({ lastError: err instanceof Error ? err.message.slice(0, 300) : 'Sync failed', updatedAt: now })
      .where(eq(bundleTeamsTable.id, team.id))
    throw err
  }
  await database.transaction(async tx => {
    const [locked] = await tx
      .select()
      .from(bundleTeamsTable)
      .where(and(eq(bundleTeamsTable.id, team.id), eq(bundleTeamsTable.userId, owner.userId)))
      .for('update')
    if (!locked?.bundleTeamId) return
    await reconcile(tx, locked as BundleTeam & { bundleTeamId: string }, accounts, now)
    await tx
      .update(bundleTeamsTable)
      .set({ lastSyncedAt: now, lastError: null, updatedAt: now })
      .where(eq(bundleTeamsTable.id, team.id))
  })
  return { synced: true }
}

/**
 * Re-syncs whichever identity owns the Bundle team `bundleTeamId` (a webhook
 * names only Bundle's ids). Unknown teams are ignored.
 */
export async function syncBundleTeamById(
  database: PublishingDb,
  deps: BundleDeps,
  bundleTeamId: string
): Promise<boolean> {
  const [team] = await database
    .select({ userId: bundleTeamsTable.userId, accountId: bundleTeamsTable.accountId })
    .from(bundleTeamsTable)
    .where(eq(bundleTeamsTable.bundleTeamId, bundleTeamId))
    .limit(1)
  if (!team) return false
  await syncBundleTeam(database, deps, { userId: team.userId, identityId: team.accountId }, { force: true })
  return true
}

/**
 * The platform's sign-in link for connecting `type` to the identity's team.
 * Bundle allows one account per type in a team, so a type the team already
 * has is refused here with a clear message, unless reconnecting: Instagram
 * then re-authorizes in place; any other type is removed first (the user
 * confirmed that) and connected anew.
 */
export async function startBundleConnect(
  database: PublishingDb,
  deps: BundleDeps,
  owner: BundleOwner,
  input: { type: BundleType; redirectUrl: string; reconnect?: boolean }
): Promise<string> {
  const option = connectOptionOf(input.type)
  if (!option) throw new ConnectionError('This network cannot be connected.', 'not_connected')
  const team = await ensureBundleTeam(database, deps, owner)
  const api = apiOf(deps)
  const existing = await getAccountByType(api, input.type, team.bundleTeamId)
  const inPlace = Boolean(input.reconnect && existing && reconnectsInPlace(input.type))
  if (existing && !input.reconnect) {
    throw new BundleAlreadyConnectedError(
      `${option.label} is already connected for this identity. Disconnect it first to connect another account.`
    )
  }
  if (existing && input.reconnect && !inPlace) {
    await disconnectBundleAccount(database, deps, owner, input.type)
  }
  return createConnectUrl(api, {
    type: input.type,
    teamId: team.bundleTeamId,
    redirectUrl: input.redirectUrl,
    extras: connectExtrasFor(input.type, inPlace)
  })
}

export type BundleConnectOutcome =
  | 'connected'
  | 'choose_channel'
  | 'cancelled'
  | 'missing_permission'
  | 'no_pages'
  | 'not_professional'
  | 'failed'

/**
 * After the platform's sign-in. Coming back to the app proves nothing, and
 * neither does anything in the callback's URL: the outcome is what Bundle
 * now lists for the team. The callback's `error` (Bundle's documented
 * codes) only picks the message when nothing was connected.
 */
export async function finishBundleConnect(
  database: PublishingDb,
  deps: BundleDeps,
  owner: BundleOwner,
  input: { type: BundleType; error: string | null }
): Promise<BundleConnectOutcome> {
  const team = await getBundleTeam(database, owner)
  if (!team?.bundleTeamId) return 'failed'
  const account = await getAccountByType(apiOf(deps), input.type, team.bundleTeamId)
  await syncBundleTeam(database, deps, owner, { force: true })
  if (!account) {
    if (!input.error) return 'cancelled'
    const kind = connectErrorKind(input.error)
    return kind
  }
  if (input.error === 'instagram-reconnect-different-account') return 'failed'
  if (needsChannel(input.type) && !account.externalId) {
    return account.channels.length > 0 ? 'choose_channel' : 'no_pages'
  }
  return 'connected'
}

/**
 * Publishes the identity's `type` account as one of its channels (a page,
 * channel or profile). Only a channel Bundle lists for that account now can
 * be picked.
 */
export async function chooseBundleChannel(
  database: PublishingDb,
  deps: BundleDeps,
  owner: BundleOwner,
  input: { type: BundleType; channelId: string }
): Promise<void> {
  const label = connectOptionOf(input.type)?.label ?? 'The account'
  if (!canSetChannel(input.type)) {
    throw new ConnectionError(`${label} has no page or channel to choose.`, 'not_connected')
  }
  const team = await getBundleTeam(database, owner)
  if (!team?.bundleTeamId) throw new ConnectionError(`Connect ${label} first.`, 'not_connected')
  const api = apiOf(deps)
  const account = await getAccountByType(api, input.type, team.bundleTeamId)
  if (!account) throw new ConnectionError(`Connect ${label} first.`, 'not_connected')
  if (!account.channels.some(c => c.id === input.channelId)) {
    throw new ConnectionError('That page or channel is not available. Refresh and pick again.', 'not_connected')
  }
  await setChannel(api, { type: input.type, teamId: team.bundleTeamId, channelId: input.channelId })
  await syncBundleTeam(database, deps, owner, { force: true })
}

/**
 * Removes the identity's `type` account from its team in Bundle. A network
 * the app publishes to stops (its waiting posts cancelled); its history
 * stays. Returns how many waiting posts were cancelled.
 */
export async function disconnectBundleAccount(
  database: PublishingDb,
  deps: BundleDeps,
  owner: BundleOwner,
  type: BundleType
): Promise<{ cancelled: number }> {
  const now = deps.now ?? new Date()
  const team = await getBundleTeam(database, owner)
  if (!team?.bundleTeamId) return { cancelled: 0 }
  await disconnectAccount(apiOf(deps), type, team.bundleTeamId)
  await database
    .update(bundleAccountsTable)
    .set({ removedAt: now, updatedAt: now })
    .where(and(eq(bundleAccountsTable.teamRef, team.id), eq(bundleAccountsTable.type, type)))
  const platform = bundlePlatformOf(type)
  if (!platform) return { cancelled: 0 }
  const result = await disconnect(database, owner.identityId, platform, now, BUNDLE)
  return { cancelled: result?.cancelled ?? 0 }
}

/** What Settings shows of one connected account. Nothing secret. */
export type BundleAccountSummary = {
  type: string
  /** The network the app publishes it to; null for one only connected. */
  platform: PublishingPlatformId | null
  displayName: string | null
  username: string | null
  avatarUrl: string | null
  status: 'ready' | 'choose_channel' | 'needs_reconnect'
  /** When Bundle will remove it unless reconnected. */
  deleteOn: string | null
  channels: BundleChannel[]
  selectedChannelId: string | null
  lastSyncedAt: string
}

export type BundleSummary = {
  hasTeam: boolean
  lastSyncedAt: string | null
  lastError: string | null
  accounts: BundleAccountSummary[]
}

/** The identity's connected accounts, as last synced. */
export async function getBundleSummary(database: PublishingDb, owner: BundleOwner): Promise<BundleSummary> {
  const team = await getBundleTeam(database, owner)
  if (!team) return { hasTeam: false, lastSyncedAt: null, lastError: null, accounts: [] }
  const rows = await database
    .select()
    .from(bundleAccountsTable)
    .where(
      and(
        eq(bundleAccountsTable.teamRef, team.id),
        eq(bundleAccountsTable.userId, owner.userId),
        isNull(bundleAccountsTable.removedAt)
      )
    )
    .orderBy(sql`${bundleAccountsTable.type}`)
  return {
    hasTeam: Boolean(team.bundleTeamId),
    lastSyncedAt: team.lastSyncedAt?.toISOString() ?? null,
    lastError: team.lastError,
    accounts: rows.map(r => ({
      type: r.type,
      platform: bundlePlatformOf(r.type),
      displayName: r.displayName,
      username: r.username,
      avatarUrl: r.avatarUrl,
      status: r.deleteOn
        ? 'needs_reconnect'
        : needsChannel(r.type) && !r.externalId
          ? 'choose_channel'
          : 'ready',
      deleteOn: r.deleteOn?.toISOString() ?? null,
      channels: r.channels,
      selectedChannelId: r.externalId,
      lastSyncedAt: r.lastSyncedAt.toISOString()
    }))
  }
}
