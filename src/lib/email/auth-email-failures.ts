import 'server-only'

import { and, eq, gt, sql } from 'drizzle-orm'
import { AsyncLocalStorage } from 'node:async_hooks'
import { db } from '~/db'
import { authUsersTable } from '~/db/schema'

/**
 * Better Auth sends code emails through runInBackgroundOrAwait, which
 * catches and only logs a failure, so a sign-up, a sign-in before
 * confirming, a "resend code" or a password reset request whose email did
 * not go would still answer as if the code was on its way. The auth route
 * (src/app/api/auth/[...all]/route.ts) runs each request inside
 * trackAuthEmails, the senders in src/lib/auth.ts call
 * noteAuthEmailFailure, and a request with a failed email answers
 * EMAIL_SEND_FAILED instead.
 */

const requests = new AsyncLocalStorage<{ emailFailed: boolean }>()

/** Marks the current auth request's email as not sent. */
export function noteAuthEmailFailure() {
  const state = requests.getStore()
  if (state) state.emailFailed = true
}

/**
 * Runs one auth request (`run` handles `request`); its response, or
 * EMAIL_SEND_FAILED when an email it sent failed.
 */
export async function trackAuthEmails(
  request: Request,
  run: () => Promise<Response>
): Promise<Response> {
  const state = { emailFailed: false }
  const response = await requests.run(state, run)
  return state.emailFailed ? emailFailedResponse(request, response) : response
}

/**
 * The answer for a request whose email failed. A sign-up that made an
 * account has it removed again (still unconfirmed, made moments ago), so
 * trying again later is a plain new sign-up rather than an account nobody
 * got a code for. A sign-up for an address that already had an account
 * answered with a stand-in user that is not in the database: nothing to
 * remove.
 */
async function emailFailedResponse(
  request: Request,
  response: Response
): Promise<Response> {
  if (new URL(request.url).pathname.endsWith('/sign-up/email')) {
    const body = (await response.json().catch(() => null)) as {
      user?: { id?: unknown }
    } | null
    const id = body?.user?.id
    if (typeof id === 'string') {
      await db
        .delete(authUsersTable)
        .where(
          and(
            eq(authUsersTable.id, id),
            eq(authUsersTable.emailVerified, false),
            gt(authUsersTable.createdAt, sql`now() - interval '5 minutes'`)
          )
        )
        .catch(error =>
          console.error('Could not remove the unconfirmed sign-up:', error)
        )
    }
  }
  return Response.json(
    { code: 'EMAIL_SEND_FAILED', message: 'Email not sent' },
    { status: 503 }
  )
}
