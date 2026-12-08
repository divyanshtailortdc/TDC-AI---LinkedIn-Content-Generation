import { db } from '@/db'
import { findOwnedAccount } from '@/lib/ownership'
import { getPlatform } from '@/lib/platforms'
import type { CallbackResult } from '@/lib/publishing/callback-results'
import { postizConfig } from '@/lib/publishing/config'
import { verifyOAuthState } from '@/lib/publishing/oauth-state'
import { syncPostizChannels } from '@/lib/publishing/postiz/connection'
import {
  isPostizConnectIdentifier,
  postizPlatformOf
} from '@/lib/publishing/postiz/networks'
import { connectReturnPath, RETURN_COOKIE } from '@/lib/publishing/return-path'
import {
  POSTIZ_FLOW,
  POSTIZ_STATE_COOKIE,
  postizFlowFor,
  settingsRedirect
} from '@/lib/publishing/routes'
import { loginPathFor } from '@/lib/safe-redirect'
import { getSessionUser } from '@/lib/session'
import { INTEGRATIONS_SETTINGS_PATH } from '@/lib/settings-path'
import { NextResponse, type NextRequest } from 'next/server'

/**
 * Where Postiz sends the browser back after an account was connected in the
 * user's Postiz organization. Postiz adds only ?added=<provider> (no channel
 * id), and anyone can load this URL, so nothing it carries is trusted: the
 * state must match the signed cookie /connect set, for this user and
 * network, within ten minutes. The channels are then listed again from the
 * user's own organization, and the one new account (if the match is
 * unambiguous) is linked to the identity the flow started from.
 */
export async function GET(request: NextRequest) {
  const user = await getSessionUser()
  if (!user) {
    return NextResponse.redirect(
      new URL(loginPathFor(INTEGRATIONS_SETTINGS_PATH), request.url)
    )
  }
  const returnTo =
    connectReturnPath(request.cookies.get(RETURN_COOKIE)?.value) ??
    INTEGRATIONS_SETTINGS_PATH
  const params = request.nextUrl.searchParams
  const network = params.get('network')
  // The card says which network the outcome is about.
  const withNetwork = (path: string) => {
    const url = new URL(path, 'http://app.invalid')
    if (isPostizConnectIdentifier(network)) url.searchParams.set('network', network)
    return `${url.pathname}${url.search}${url.hash}`
  }
  const config = postizConfig()
  const back = (result: CallbackResult) =>
    // The app's own address (BETTER_AUTH_URL), never the media one, which may be a tunnel.
    settingsRedirect(result, POSTIZ_FLOW, undefined, withNetwork(returnTo))
  if (!config) return back('not_configured')
  if (!isPostizConnectIdentifier(network)) return back('state_error')

  const check = verifyOAuthState(config.encryptionKey, {
    cookie: request.cookies.get(POSTIZ_STATE_COOKIE)?.value,
    state: params.get('state'),
    userId: user.id,
    flow: postizFlowFor(network)
  })
  if (!check.ok) {
    console.warn(`Postiz connect callback refused for user ${user.id}: state ${check.reason}.`)
    return back('state_error')
  }
  // The identity the flow started from, only if it is still the user's.
  const identity = check.accountId
    ? await findOwnedAccount(db, user.id, check.accountId)
    : null
  const platform = postizPlatformOf(network)!
  try {
    const result = await syncPostizChannels(
      db,
      { config },
      { userId: user.id, identityId: identity?.id ?? null },
      { force: true, connected: platform, platforms: [platform] }
    )
    if (result.linked.includes(platform)) return back('connected')
    if (result.ambiguous.some(a => a.platform === platform)) return back('choose_account')
    // Nothing new and nothing to match: Postiz showed an error, or the
    // person went back without connecting.
    console.warn(
      `Postiz connect for user ${user.id} ended with no ${getPlatform(platform).name} account to link.`
    )
    return back('failed')
  } catch (err) {
    console.error(
      `Could not finish the Postiz connect for user ${user.id}:`,
      err instanceof Error ? err.message : 'unknown error'
    )
    return back('failed')
  }
}
