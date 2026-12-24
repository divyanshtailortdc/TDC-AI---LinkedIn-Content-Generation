import { getIdentity } from '@/lib/identity'
import { createOAuthState, pkceChallenge, pkceVerifier, STATE_TTL_MS } from '@/lib/publishing/oauth-state'
import { STATE_COOKIE_PATH } from '@/lib/publishing/routes'
import { loginPathFor } from '@/lib/safe-redirect'
import { authorizationUrl } from '@/lib/search-console/google'
import {
  SEARCH_CONSOLE_FLOW,
  SEARCH_CONSOLE_STATE_COOKIE,
  searchConsoleConfig
} from '@/lib/search-console/store'
import { getSessionUser } from '@/lib/session'
import { INTEGRATIONS_SETTINGS_PATH } from '@/lib/settings-path'
import { NextResponse } from 'next/server'

/**
 * Starts connecting Google Search Console for the active identity: Google's
 * consent screen (read-only search data) with a fresh state in a signed,
 * httpOnly cookie and a PKCE challenge, as the publishing connections do.
 * Separate from signing in with Google: any Google account that can read
 * the site's property will do, and the session is never touched.
 */
export async function GET(request: Request) {
  const user = await getSessionUser()
  if (!user) return NextResponse.redirect(new URL(loginPathFor(INTEGRATIONS_SETTINGS_PATH), request.url))
  const back = (result: string) =>
    NextResponse.redirect(new URL(`${INTEGRATIONS_SETTINGS_PATH}?searchConsole=${result}`, request.url))
  const config = searchConsoleConfig()
  if (!config) return back('not_configured')
  const identity = await getIdentity()
  if (!identity) return back('no_identity')

  const { state, cookie } = createOAuthState(config.key, user.id, Date.now(), SEARCH_CONSOLE_FLOW, identity.id)
  const response = NextResponse.redirect(
    authorizationUrl(config.oauth, state, pkceChallenge(pkceVerifier(config.key, state))),
    302
  )
  response.cookies.set(SEARCH_CONSOLE_STATE_COOKIE, cookie, {
    httpOnly: true,
    secure: config.oauth.redirectUri.startsWith('https://'),
    sameSite: 'lax',
    path: STATE_COOKIE_PATH,
    maxAge: STATE_TTL_MS / 1000
  })
  return response
}
