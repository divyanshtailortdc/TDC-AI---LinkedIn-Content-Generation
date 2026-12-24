import { db } from '@/db'
import { blogsTable, accountsTable } from '@/db/schema'
import { findOwnedAccount } from '@/lib/ownership'
import { pkceVerifier, verifyOAuthState } from '@/lib/publishing/oauth-state'
import { STATE_COOKIE_PATH } from '@/lib/publishing/routes'
import { loginPathFor } from '@/lib/safe-redirect'
import { exchangeCode, listSites, SearchConsoleError } from '@/lib/search-console/google'
import { pickSite } from '@/lib/search-console/match'
import {
  saveSearchConsoleConnection,
  SEARCH_CONSOLE_FLOW,
  SEARCH_CONSOLE_STATE_COOKIE,
  searchConsoleConfig
} from '@/lib/search-console/store'
import { syncSearchConsole } from '@/lib/search-console/sync'
import { getSessionUser } from '@/lib/session'
import { INTEGRATIONS_SETTINGS_PATH } from '@/lib/settings-path'
import { and, eq, isNotNull } from 'drizzle-orm'
import { after, NextResponse, type NextRequest } from 'next/server'

/**
 * Where Google sends the user back. The state must match this browser's
 * signed cookie, for this user, within ten minutes, and the identity it was
 * started for must still be theirs; only then is the code exchanged (with
 * the PKCE verifier and the client secret, on the server). The properties
 * the account can read are listed, the blogs' one is picked when it can be,
 * and the first read starts after the response. Tokens never reach the
 * browser or the logs.
 */
export async function GET(request: NextRequest) {
  const user = await getSessionUser()
  if (!user) return NextResponse.redirect(new URL(loginPathFor(INTEGRATIONS_SETTINGS_PATH), request.url))
  const back = (result: string) => {
    const response = NextResponse.redirect(new URL(`${INTEGRATIONS_SETTINGS_PATH}?searchConsole=${result}`, request.url))
    response.cookies.delete({ name: SEARCH_CONSOLE_STATE_COOKIE, path: STATE_COOKIE_PATH })
    return response
  }
  const config = searchConsoleConfig()
  if (!config) return back('not_configured')

  const params = request.nextUrl.searchParams
  if (params.get('error')) return back('denied')
  const state = params.get('state')
  const check = verifyOAuthState(config.key, {
    cookie: request.cookies.get(SEARCH_CONSOLE_STATE_COOKIE)?.value,
    state,
    userId: user.id,
    flow: SEARCH_CONSOLE_FLOW
  })
  if (!check.ok || !check.accountId || !state) {
    console.warn(`Search Console callback refused for user ${user.id}: state ${check.ok ? 'without identity' : check.reason}.`)
    return back('state_error')
  }
  const account = await findOwnedAccount(db, user.id, check.accountId)
  if (!account) return back('state_error')
  const code = params.get('code')
  if (!code) return back('failed')

  try {
    const tokens = await exchangeCode(config.oauth, code, pkceVerifier(config.key, state))
    const sites = await listSites(tokens.accessToken)
    const blogs = await db
      .select({ url: blogsTable.publishedUrl })
      .from(blogsTable)
      .where(and(eq(blogsTable.accountId, account.id), isNotNull(blogsTable.publishedUrl)))
    const [identity] = await db
      .select({ website: accountsTable.websiteUrl })
      .from(accountsTable)
      .where(eq(accountsTable.id, account.id))
    await saveSearchConsoleConnection(
      {
        accountId: account.id,
        userId: user.id,
        googleEmail: tokens.email,
        refreshToken: tokens.refreshToken,
        sites,
        siteUrl: pickSite(sites, [...blogs.map(b => b.url), identity?.website])
      },
      config.key
    )
    after(() => syncSearchConsole(account.id).catch(err => console.error('First Search Console read failed:', err)))
    return back(sites.length === 0 ? 'no_sites' : 'connected')
  } catch (err) {
    if (err instanceof SearchConsoleError) {
      console.warn(`Search Console connect failed for user ${user.id}: ${err.kind}`)
      return back(err.kind === 'permission' ? 'no_permission' : 'failed')
    }
    console.error('Search Console connect failed:', err)
    return back('failed')
  }
}
