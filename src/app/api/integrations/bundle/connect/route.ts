import { db } from '@/db'
import { getIdentity } from '@/lib/identity'
import { BundleAlreadyConnectedError, startBundleConnect } from '@/lib/publishing/bundle/connection'
import { isBundleType } from '@/lib/publishing/bundle/networks'
import { activeProviderOf, appUrl, bundleConfig } from '@/lib/publishing/config'
import { createOAuthState, STATE_TTL_MS } from '@/lib/publishing/oauth-state'
import { connectReturnPath, RETURN_COOKIE } from '@/lib/publishing/return-path'
import {
  BUNDLE_FLOW,
  BUNDLE_STATE_COOKIE,
  bundleFlowFor,
  callbackPath,
  settingsRedirect,
  STATE_COOKIE_PATH
} from '@/lib/publishing/routes'
import { loginPathFor } from '@/lib/safe-redirect'
import { getSessionUser } from '@/lib/session'
import { INTEGRATIONS_SETTINGS_PATH } from '@/lib/settings-path'
import { NextResponse } from 'next/server'

/**
 * Starts connecting one social account for the active identity through
 * Direct connect (Bundle.social, docs/BUNDLE_SOCIAL.md). A form POST from
 * Settings (never a link, so another site cannot start it), with `type`
 * (INSTAGRAM, LINKEDIN, …) and optionally `reconnect`. The server makes
 * sure the identity has its team, asks Bundle (with the app's key, which
 * never reaches the browser) for the platform's sign-in link, and sends the
 * browser there. The callback is checked against a signed, httpOnly cookie
 * bound to this user, the identity and the type.
 */
export async function POST(request: Request) {
  const form = await request.formData().catch(() => null)
  const back = connectReturnPath(typeof form?.get('next') === 'string' ? (form.get('next') as string) : null)
  const fail = (result: 'failed' | 'not_configured' | 'state_error' | 'already_connected', type?: string) =>
    settingsRedirect(result, BUNDLE_FLOW, undefined, withType(back ?? INTEGRATIONS_SETTINGS_PATH, type))
  const user = await getSessionUser()
  if (!user) {
    return NextResponse.redirect(new URL(loginPathFor(back ?? INTEGRATIONS_SETTINGS_PATH), request.url), 303)
  }
  // Same-origin form posts only.
  const origin = request.headers.get('origin')
  const allowed = new Set([new URL(request.url).origin, ...(appUrl() ? [new URL(appUrl()!).origin] : [])])
  if (origin && !allowed.has(origin)) return fail('state_error')

  const config = bundleConfig()
  if (!config) return fail('not_configured')
  const type = form?.get('type')
  if (!isBundleType(type)) return fail('failed')
  const identity = await getIdentity()
  if (!identity) return fail('failed', type)
  // Connecting is for the provider the identity publishes through.
  if ((await activeProviderOf(user.id, identity.id)) !== 'bundle') return fail('failed', type)

  const { state, cookie } = createOAuthState(
    config.encryptionKey,
    user.id,
    Date.now(),
    bundleFlowFor(type),
    identity.id
  )
  let url: string
  try {
    // Back to where the browser (and the state cookie) is, never the media
    // address (PUBLISHING_MEDIA_URL), which may be a tunnel.
    const redirectUrl = new URL(callbackPath(BUNDLE_FLOW), appUrl() ?? request.url)
    redirectUrl.searchParams.set('type', type)
    redirectUrl.searchParams.set('state', state)
    url = await startBundleConnect(
      db,
      { config },
      { userId: user.id, identityId: identity.id },
      { type, redirectUrl: redirectUrl.toString(), reconnect: form?.get('reconnect') === '1' }
    )
  } catch (err) {
    console.error(
      `Could not start a Direct connect for user ${user.id}:`,
      err instanceof Error ? err.message : 'unknown error'
    )
    return fail(err instanceof BundleAlreadyConnectedError ? 'already_connected' : 'failed', type)
  }

  const secure = (appUrl() ?? request.url).startsWith('https://')
  const response = NextResponse.redirect(url, 303)
  response.cookies.set(BUNDLE_STATE_COOKIE, cookie, {
    httpOnly: true,
    secure,
    // Lax: sent on the platform's top-level redirect back to the callback.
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

/** The page to return to, naming the network the outcome is about. */
function withType(path: string, type?: string) {
  const url = new URL(path, 'http://app.invalid')
  if (type) url.searchParams.set('network', type)
  return `${url.pathname}${url.search}${url.hash}`
}
