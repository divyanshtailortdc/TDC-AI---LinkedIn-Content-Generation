'use server'

import { db } from '@/db'
import { requireIdentityId } from '@/lib/identity'
import {
  chooseBundleChannel,
  disconnectBundleAccount,
  syncBundleTeam
} from '@/lib/publishing/bundle/connection'
import { connectOptionOf, isBundleType } from '@/lib/publishing/bundle/networks'
import { activeProviderOf, bundleConfig } from '@/lib/publishing/config'
import { ConnectionError } from '@/lib/publishing/errors'
import { PlatformApiError } from '@/lib/publishing/errors'
import { requireUser } from '@/lib/session'
import { INTEGRATIONS_SETTINGS_PATH } from '@/lib/settings-path'
import { revalidatePath } from 'next/cache'

/**
 * Settings → Integrations for Direct connect (Bundle.social). Every action
 * takes the owner from the session and the identity from the active-identity
 * cookie (checked to be the user's); the browser only names a platform type
 * or a channel the identity's own account lists. The app's API key never
 * leaves the server, and nothing here returns it. Connecting and
 * reconnecting are form posts to /api/integrations/bundle/connect.
 */

type Result<T = object> = ({ success: true } & T) | { success: false; error: string }

const NOT_SET_UP = 'Direct connect is not set up on this server.'
const INACTIVE = 'Switch this identity to Direct connect first.'

const failureMessage = (err: unknown, fallback: string) =>
  err instanceof ConnectionError || err instanceof PlatformApiError ? err.message : fallback

const logUnexpected = (what: string, userId: string, err: unknown) => {
  if (!(err instanceof ConnectionError)) {
    console.error(
      `Could not ${what} for user ${userId}:`,
      err instanceof Error ? err.message : 'unknown error'
    )
  }
}

/** The owner and identity, when Direct connect is set up and the identity publishes through it. */
async function context(user: { id: string }, options: { requireActive: boolean }) {
  const config = bundleConfig()
  if (!config) return { error: NOT_SET_UP } as const
  const identityId = await requireIdentityId()
  if (options.requireActive && (await activeProviderOf(user.id, identityId)) !== 'bundle') {
    return { error: INACTIVE } as const
  }
  return { user, config, owner: { userId: user.id, identityId } } as const
}

/** Reads the identity's connected accounts from Bundle again. Allowed while inactive (read only). */
export async function syncBundleAccounts(): Promise<Result<{ synced: boolean }>> {
  const user = await requireUser()
  const ctx = await context(user, { requireActive: false })
  if ('error' in ctx) return { success: false, error: ctx.error! }
  try {
    const result = await syncBundleTeam(db, { config: ctx.config }, ctx.owner, { force: true })
    revalidatePath(INTEGRATIONS_SETTINGS_PATH)
    return { success: true, synced: result.synced }
  } catch (err) {
    logUnexpected('sync Direct connect accounts', ctx.user.id, err)
    return { success: false, error: failureMessage(err, 'Your accounts could not be refreshed. Please try again.') }
  }
}

/** Picks the page, channel or profile the identity's `type` account publishes as. */
export async function chooseBundleAccountChannel(
  type: string,
  channelId: string
): Promise<Result> {
  const user = await requireUser()
  if (!isBundleType(type)) return { success: false, error: 'Unknown network.' }
  if (typeof channelId !== 'string' || channelId.length === 0 || channelId.length > 200) {
    return { success: false, error: 'Pick a page or channel.' }
  }
  const ctx = await context(user, { requireActive: true })
  if ('error' in ctx) return { success: false, error: ctx.error! }
  try {
    await chooseBundleChannel(db, { config: ctx.config }, ctx.owner, { type, channelId })
    revalidatePath(INTEGRATIONS_SETTINGS_PATH)
    revalidatePath('/', 'layout')
    return { success: true }
  } catch (err) {
    logUnexpected('choose a Direct connect channel', ctx.user.id, err)
    return { success: false, error: failureMessage(err, 'It could not be chosen. Please try again.') }
  }
}

/** Removes the identity's `type` account. Its history stays; waiting posts to it are cancelled. */
export async function disconnectBundleSocialAccount(
  type: string
): Promise<Result<{ cancelled: number }>> {
  const user = await requireUser()
  if (!isBundleType(type)) return { success: false, error: 'Unknown network.' }
  const ctx = await context(user, { requireActive: true })
  if ('error' in ctx) return { success: false, error: ctx.error! }
  try {
    const result = await disconnectBundleAccount(db, { config: ctx.config }, ctx.owner, type)
    revalidatePath(INTEGRATIONS_SETTINGS_PATH)
    revalidatePath('/', 'layout')
    return { success: true, cancelled: result.cancelled }
  } catch (err) {
    logUnexpected('disconnect a Direct connect account', ctx.user.id, err)
    return {
      success: false,
      error: failureMessage(err, `${connectOptionOf(type)?.label ?? 'The account'} could not be disconnected. Please try again.`)
    }
  }
}
