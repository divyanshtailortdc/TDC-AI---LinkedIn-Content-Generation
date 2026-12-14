import { db } from '@/db'
import { findOwnedAccount } from '@/lib/ownership'
import { finishBundleConnect } from '@/lib/publishing/bundle/connection'
import { isBundleType } from '@/lib/publishing/bundle/networks'
import type { CallbackResult } from '@/lib/publishing/callback-results'
import { bundleConfig } from '@/lib/publishing/config'
import { verifyOAuthState } from '@/lib/publishing/oauth-state'
import { connectReturnPath, RETURN_COOKIE } from '@/lib/publishing/return-path'
import {
  BUNDLE_FLOW,
  BUNDLE_STATE_COOKIE,
  bundleFlowFor,
  settingsRedirect
} from '@/lib/publishing/routes'
import { loginPathFor } from '@/lib/safe-redirect'
import { getSessionUser } from '@/lib/session'
import { INTEGRATIONS_SETTINGS_PATH } from '@/lib/settings-path'
import { NextResponse, type NextRequest } from 'next/server'

/**
 * Where the platform's sign-in sends the browser back (through Bundle.social,
 * which appends its callback parameters, e.g. ?error=facebook-not-enough-pages).
 * Anyone can load this URL, and arriving here proves nothing: the state must
 * match the signed cookie /connect set, for this user and type, within ten
 * minutes; then the outcome is whatever Bundle's API now lists for the
 * identity's team (finishBundleConnect). Bundle's `error` only picks the
 * message when nothing was connected; nothing it sent is shown.
 */
export async function GET(request: NextRequest) {
  const user = await getSessionUser()
  if (!user) {
    return NextResponse.redirect(new URL(loginPathFor(INTEGRATIONS_SETTINGS_PATH), request.url))
  }
  const returnTo =
    connectReturnPath(request.cookies.get(RETURN_COOKIE)?.value) ?? INTEGRATIONS_SETTINGS_PATH
  const params = request.nextUrl.searchParams
  const type = params.get('type')
  const back = (result: CallbackResult) => {
    const url = new URL(returnTo, 'http://app.invalid')
    if (isBundleType(type)) url.searchParams.set('network', type)
    return settingsRedirect(result, BUNDLE_FLOW, undefined, `${url.pathname}${url.search}${url.hash}`)
  }
  const config = bundleConfig()
  if (!config) return back('not_configured')
  if (!isBundleType(type)) return back('state_error')

  const check = verifyOAuthState(config.encryptionKey, {
    cookie: request.cookies.get(BUNDLE_STATE_COOKIE)?.value,
    state: params.get('state'),
    userId: user.id,
    flow: bundleFlowFor(type)
  })
  if (!check.ok) {
    console.warn(`Direct connect callback refused for user ${user.id}: state ${check.reason}.`)
    return back('state_error')
  }
  // The identity the flow started from, only if it is still the user's.
  const identity = check.accountId ? await findOwnedAccount(db, user.id, check.accountId) : null
  if (!identity) return back('state_error')
  const error = params.get('error')
  try {
    const outcome = await finishBundleConnect(
      db,
      { config },
      { userId: user.id, identityId: identity.id },
      // Only Bundle's documented code shapes are read (letters and dashes).
      { type, error: error && /^[a-z-]{3,80}$/.test(error) ? error : error ? 'unknown' : null }
    )
    return back(outcome)
  } catch (err) {
    console.error(
      `Could not finish the Direct connect for user ${user.id}:`,
      err instanceof Error ? err.message : 'unknown error'
    )
    return back('failed')
  }
}
