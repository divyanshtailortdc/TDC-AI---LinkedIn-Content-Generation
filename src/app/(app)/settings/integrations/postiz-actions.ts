'use server'

import { db } from '@/db'
import { getIdentity, requireIdentityId } from '@/lib/identity'
import { getPlatform } from '@/lib/platforms'
import { anyBufferConfig, bundleConfig, postizConfig } from '@/lib/publishing/config'
import { ConnectionError, disconnect } from '@/lib/publishing/connection'
import { PlatformApiError } from '@/lib/publishing/errors'
import { canPublishTo } from '@/lib/publishing/platform'
import {
  connectPostiz,
  disconnectPostiz,
  linkPostizChannel,
  removePostizChannel,
  setChannelExcluded,
  syncPostizChannels
} from '@/lib/publishing/postiz/connection'
import {
  PROVIDER_NAMES,
  ProviderSwitchError,
  switchPublishingProvider
} from '@/lib/publishing/provider-settings'
import { isPublishingProvider } from '@/lib/publishing/status'
import { requireUser } from '@/lib/session'
import { INTEGRATIONS_SETTINGS_PATH } from '@/lib/settings-path'
import { revalidatePath } from 'next/cache'

/**
 * Settings → Integrations for Postiz and for choosing the publishing
 * provider. Every action takes the owner from the session and the identity
 * from the active-identity cookie (checked to be the user's); ids from the
 * browser only ever pick among the user's own rows. Nothing returns a key.
 */

type Result<T = object> = ({ success: true } & T) | { success: false; error: string }

const NOT_SET_UP = 'Postiz is not set up on this server.'

const failureMessage = (err: unknown, fallback: string) =>
  err instanceof ConnectionError ||
  err instanceof PlatformApiError ||
  err instanceof ProviderSwitchError
    ? err.message
    : fallback

const logUnexpected = (what: string, userId: string, err: unknown) => {
  if (!(err instanceof ConnectionError || err instanceof ProviderSwitchError)) {
    console.error(
      `Could not ${what} for user ${userId}:`,
      err instanceof Error ? err.message : 'unknown error'
    )
  }
}

const isId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 200

/**
 * Connects Postiz for the user: their own Postiz organization is created the
 * first time (or reopened after a disconnect), then its accounts are synced
 * and matched to the active identity. Does not switch the provider.
 */
export async function connectPostizAccount(): Promise<Result> {
  const user = await requireUser()
  const config = postizConfig()
  if (!config) return { success: false, error: NOT_SET_UP }
  try {
    await connectPostiz(db, { config }, user.id)
    const identity = await getIdentity()
    await syncPostizChannels(
      db,
      { config },
      { userId: user.id, identityId: identity?.id ?? null },
      { force: true }
    ).catch(err => logUnexpected('sync Postiz after connecting', user.id, err))
    revalidatePath(INTEGRATIONS_SETTINGS_PATH)
    return { success: true }
  } catch (err) {
    logUnexpected('connect Postiz', user.id, err)
    return { success: false, error: failureMessage(err, 'Postiz could not be connected. Please try again.') }
  }
}

/** Lists the user's Postiz accounts again and matches the active identity's networks. */
export async function syncPostiz(): Promise<Result<{ synced: boolean }>> {
  const user = await requireUser()
  const config = postizConfig()
  if (!config) return { success: false, error: NOT_SET_UP }
  try {
    const identity = await getIdentity()
    const result = await syncPostizChannels(
      db,
      { config },
      { userId: user.id, identityId: identity?.id ?? null }
    )
    revalidatePath(INTEGRATIONS_SETTINGS_PATH)
    return { success: true, synced: result.synced }
  } catch (err) {
    logUnexpected('sync Postiz', user.id, err)
    return { success: false, error: failureMessage(err, 'Postiz could not be reached. Please try again.') }
  }
}

/** Publishes `platform` for the active identity to one of the user's Postiz accounts. */
export async function selectPostizChannel(
  platform: string,
  integrationId: string
): Promise<Result<{ name: string }>> {
  const user = await requireUser()
  if (!canPublishTo(platform)) return { success: false, error: 'Unknown platform.' }
  if (!isId(integrationId)) return { success: false, error: 'Pick an account.' }
  try {
    const row = await linkPostizChannel(
      db,
      { userId: user.id, identityId: await requireIdentityId() },
      platform,
      integrationId
    )
    revalidatePath(INTEGRATIONS_SETTINGS_PATH)
    return { success: true, name: row.name ?? getPlatform(platform).name }
  } catch (err) {
    logUnexpected('pick a Postiz account', user.id, err)
    return { success: false, error: failureMessage(err, 'The account could not be chosen. Please try again.') }
  }
}

/** Marks a Postiz account as not the active identity's (or lifts that). */
export async function setPostizChannelExcluded(
  integrationId: string,
  excluded: boolean
): Promise<Result> {
  const user = await requireUser()
  if (!isId(integrationId) || typeof excluded !== 'boolean') {
    return { success: false, error: 'Pick an account.' }
  }
  try {
    await setChannelExcluded(
      db,
      { userId: user.id, identityId: await requireIdentityId() },
      integrationId,
      excluded
    )
    revalidatePath(INTEGRATIONS_SETTINGS_PATH)
    return { success: true }
  } catch (err) {
    logUnexpected('exclude a Postiz account', user.id, err)
    return { success: false, error: failureMessage(err, 'The account could not be updated. Please try again.') }
  }
}

/** Stops the active identity publishing to `platform` through Postiz. */
export async function stopPostizNetwork(platform: string): Promise<Result<{ cancelled: number }>> {
  const user = await requireUser()
  if (!canPublishTo(platform)) return { success: false, error: 'Unknown platform.' }
  try {
    const result = await disconnect(db, await requireIdentityId(), platform, new Date(), 'postiz')
    if (!result) return { success: false, error: `${getPlatform(platform).name} is not connected through Postiz.` }
    revalidatePath(INTEGRATIONS_SETTINGS_PATH)
    return { success: true, cancelled: result.cancelled }
  } catch (err) {
    logUnexpected('stop a Postiz network', user.id, err)
    return { success: false, error: 'It could not be stopped. Please try again.' }
  }
}

/** Removes an account from the user's Postiz organization; identities publishing to it stop. */
export async function removePostizAccount(integrationId: string): Promise<Result<{ cancelled: number }>> {
  const user = await requireUser()
  const config = postizConfig()
  if (!config) return { success: false, error: NOT_SET_UP }
  if (!isId(integrationId)) return { success: false, error: 'Pick an account.' }
  try {
    const result = await removePostizChannel(db, { config }, user.id, integrationId)
    revalidatePath(INTEGRATIONS_SETTINGS_PATH)
    return { success: true, cancelled: result.cancelled }
  } catch (err) {
    logUnexpected('remove a Postiz account', user.id, err)
    return { success: false, error: failureMessage(err, 'The account could not be removed. Please try again.') }
  }
}

/** Stops publishing through Postiz for all the user's identities; the organization is kept. */
export async function disconnectPostizAccount(): Promise<Result<{ cancelled: number }>> {
  const user = await requireUser()
  try {
    const result = await disconnectPostiz(db, user.id)
    if (!result) return { success: false, error: 'Postiz is not connected.' }
    revalidatePath(INTEGRATIONS_SETTINGS_PATH)
    return { success: true, cancelled: result.cancelled }
  } catch (err) {
    logUnexpected('disconnect Postiz', user.id, err)
    return { success: false, error: 'Postiz could not be disconnected. Please try again.' }
  }
}

/**
 * Makes `to` the provider the active identity's posts go out through, if
 * `from` still is (the page's view; a stale one is refused). Only that
 * identity changes; the user's other identities keep theirs. Switching to
 * Postiz needs a working Postiz connection; to Direct connect, Direct
 * connect set up on this server (accounts are connected after switching);
 * to Buffer, Buffer set up. Posts waiting to go out through the old provider
 * are cancelled, so nothing goes out twice; nothing is deleted or
 * disconnected.
 */
export async function switchProvider(
  from: string,
  to: string
): Promise<Result<{ cancelled: number }>> {
  const user = await requireUser()
  if (!isPublishingProvider(from) || !isPublishingProvider(to)) {
    return { success: false, error: 'Unknown provider.' }
  }
  try {
    const result = await switchPublishingProvider(db, user.id, {
      from,
      to,
      accountId: await requireIdentityId(),
      ready: async () => {
        if (to === 'bundle') {
          if (!bundleConfig()) {
            throw new ProviderSwitchError('Direct connect is not set up on this server.', 'not_ready')
          }
        } else if (to === 'postiz') {
          // Not connected yet is fine: only the active provider's card is
          // shown, so Postiz is connected after switching to it.
          if (!postizConfig()) throw new ProviderSwitchError(NOT_SET_UP, 'not_ready')
        } else if (!anyBufferConfig()) {
          throw new ProviderSwitchError('Buffer is not set up on this server.', 'not_ready')
        }
      }
    })
    revalidatePath(INTEGRATIONS_SETTINGS_PATH)
    revalidatePath('/', 'layout')
    return { success: true, cancelled: result.cancelled }
  } catch (err) {
    logUnexpected(`switch to ${PROVIDER_NAMES[to]}`, user.id, err)
    return { success: false, error: failureMessage(err, 'The provider could not be changed. Please try again.') }
  }
}
