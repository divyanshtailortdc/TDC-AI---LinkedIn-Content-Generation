import { db } from '@/db'
import { getIdentity } from '@/lib/identity'
import { createOAuthState, STATE_TTL_MS } from '@/lib/publishing/oauth-state'
import { createConnectLink } from '@/lib/publishing/postiz/api'
import { syncPostizChannels } from '@/lib/publishing/postiz/connection'
import { isPostizConnectIdentifier } from '@/lib/publishing/postiz/networks'
import { usablePostizKey, getPostizConnection } from '@/lib/publishing/postiz/token'
import { appUrl, postizConfig } from '@/lib/publishing/config'
import { connectReturnPath, RETURN_COOKIE } from '@/lib/publishing/return-path'
import {
  callbackPath,
  POSTIZ_FLOW,
  POSTIZ_STATE_COOKIE,
  postizFlowFor,
  settingsRedirect,
  STATE_COOKIE_PATH
} from '@/lib/publishing/routes'
import { loginPathFor } from '@/lib/safe-redirect'
import { getSessionUser } from '@/lib/session'
import { INTEGRATIONS_SETTINGS_PATH } from '@/lib/settings-path'
import { NextResponse } from 'next/server'

/**
 * Starts connecting one network's account through the signed-in user's own
 * Postiz organization (docs/POSTIZ.md): `?network=` is Postiz's identifier
 * (linkedin, linkedin-page, x, …). Asks Postiz, server-side with the user's
 * key, for a one-hour connect link that returns to our callback, and sends
 * the browser there. The callback is checked against a signed, httpOnly
 * cookie bound to this user, the active identity and the network. The
 * channels are synced first, so the callback can tell which one is new.
 */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams
  const back = connectReturnPath(params.get('next'))
  const user = await getSessionUser()
  if (!user) {
    return NextResponse.redirect(
      new URL(loginPathFor(back ?? INTEGRATIONS_SETTINGS_PATH), request.url)
    )
  }
  const config = postizConfig()
  if (!config) {
    return settingsRedirect('not_configured', POSTIZ_FLOW, undefined, back ?? undefined)
  }
  const network = params.get('network')
  if (!isPostizConnectIdentifier(network)) {
    return settingsRedirect('failed', POSTIZ_FLOW, undefined, back ?? undefined)
  }
  const identity = await getIdentity()
  const connection = await getPostizConnection(db, user.id)
  if (!identity || !connection || connection.status !== 'connected') {
    return settingsRedirect('failed', POSTIZ_FLOW, undefined, back ?? undefined)
  }

  let url: string
  const { state, cookie } = createOAuthState(
    config.encryptionKey,
    user.id,
    Date.now(),
    postizFlowFor(network),
    identity.id
  )
  try {
    // What is there now, so the callback can tell the new account apart.
    await syncPostizChannels(
      db,
      { config },
      { userId: user.id, identityId: null },
      { force: true }
    )
    const { apiKey } = await usablePostizKey(db, config.encryptionKey, {
      connectionId: connection.id,
      userId: user.id
    })
    // Back to where the browser (and the state cookie) is, never the media
    // address (PUBLISHING_MEDIA_URL), which may be a tunnel.
    const redirectUrl = new URL(callbackPath(POSTIZ_FLOW), appUrl() ?? request.url)
    redirectUrl.searchParams.set('network', network)
    redirectUrl.searchParams.set('state', state)
    url = await createConnectLink(
      { baseUrl: config.baseUrl, apiKey },
      { integration: network, redirectUrl: redirectUrl.toString() }
    )
  } catch (err) {
    console.error(
      `Could not start a Postiz connect for user ${user.id}:`,
      err instanceof Error ? err.message : 'unknown error'
    )
    return settingsRedirect('failed', POSTIZ_FLOW, undefined, back ?? undefined)
  }

  const secure = (appUrl() ?? request.url).startsWith('https://')
  const response = NextResponse.redirect(url, 302)
  response.cookies.set(POSTIZ_STATE_COOKIE, cookie, {
    httpOnly: true,
    secure,
    // Lax: sent on Postiz's top-level redirect back to the callback.
    sameSite: 'lax',
    path: STATE_COOKIE_PATH,
    maxAge: STATE_TTL_MS / 1000
  })
  if (back) {
    response.cookies.set(RETURN_COOKIE, back, {
      httpOnly: true,
      secure,
      sameSite: 'lax',
      path: STATE_COOKIE_PATH,
      maxAge: STATE_TTL_MS / 1000
    })
  } else {
    response.cookies.delete({ name: RETURN_COOKIE, path: STATE_COOKIE_PATH })
  }
  return response
}
