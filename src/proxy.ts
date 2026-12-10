import { getSessionCookie } from 'better-auth/cookies'
import { NextResponse, type NextRequest } from 'next/server'
import { SHARE_PATH } from './lib/blogs/share'
import {
  FORGOT_PASSWORD_PATH,
  LOGIN_PATH,
  loginPathFor,
  SIGNUP_PATH
} from './lib/safe-redirect'
import { SITE_PATH } from './lib/site'

/**
 * Pages anyone can open: the website, signing in and up, resetting a
 * password, the help pages (the
 * sign-in page links to them; they hold no account data), and blogs shared
 * by link (the route checks the link itself).
 */
const PUBLIC_PATHS = [
  SITE_PATH,
  LOGIN_PATH,
  SIGNUP_PATH,
  FORGOT_PASSWORD_PATH,
  '/docs',
  SHARE_PATH
]

/**
 * An early, cheap redirect for visitors with no session cookie, so they land
 * on /login instead of a page that fails part-way. It only checks that the
 * cookie is there, never that it is valid (no database here): a present
 * cookie proves nothing. The real check is requireUser() and the ownership
 * guards in every page, Server Action and API route.
 */
export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl
  if (
    PUBLIC_PATHS.some(
      path => pathname === path || pathname.startsWith(`${path}/`)
    )
  ) {
    return NextResponse.next()
  }
  if (getSessionCookie(request)) return NextResponse.next()
  // A visitor at the front door gets the website, under the same address.
  if (pathname === '/') {
    return NextResponse.rewrite(new URL(`${SITE_PATH}${search}`, request.url))
  }

  return NextResponse.redirect(
    new URL(loginPathFor(`${pathname}${search}`), request.url)
  )
}

export const config = {
  // Pages only. Not:
  // - api/: each route checks the session itself and answers 401. Left out
  //   so a proxy never sits in front of their request bodies or the abort
  //   signal that cancels a running analysis or image generation.
  // - _next/ and __nextjs: built assets, and dev-server tooling (hot reload,
  //   the error overlay), which must work on the sign-in pages too.
  // - favicon, robots.txt and image files.
  matcher: [
    '/((?!api/|_next/|__nextjs|favicon.ico|robots.txt|.*\\.(?:png|jpg|jpeg|gif|webp|svg|ico)$).*)'
  ]
}
