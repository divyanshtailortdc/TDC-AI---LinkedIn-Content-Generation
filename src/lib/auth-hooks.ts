import 'server-only'

import { APIError, createAuthMiddleware } from 'better-auth/api'
import { env } from '~/env'
import {
  DISPOSABLE_EMAIL_MESSAGE,
  EMAIL_ALREADY_REGISTERED_MESSAGE,
  EMAIL_NOT_REGISTERED_MESSAGE,
  emailDomain,
  emailError,
  normalizeEmail
} from './auth-email'
import { isOtpType, type OtpType } from './auth-otp'
import { maySendOtp, recordOtpSend, takeOtpCheck } from './auth-otp-limits'
import { isWeakPassword, WEAK_PASSWORD_MESSAGE } from './auth-password'
import { isDisposableEmailDomain } from './disposable-email-domains'
import { mailDomainStatus } from './email-domain'
import { isTestDomain } from './mail/test-domain'

/**
 * Better Auth's before hook (src/lib/auth.ts): checks run before an endpoint,
 * on requests from the browser and on auth.api calls alike, with the same
 * rules as the forms (src/lib/auth-email.ts, src/lib/auth-password.ts), as a
 * request can skip the forms.
 */

/** The endpoints that take a user's email address in the request body. */
const EMAIL_BODY_PATHS = new Set([
  '/sign-up/email',
  '/sign-in/email',
  '/admin/create-user',
  '/email-otp/send-verification-otp',
  '/email-otp/verify-email',
  '/email-otp/check-verification-otp',
  '/email-otp/request-password-reset',
  '/email-otp/reset-password'
])

/**
 * The endpoints that set a new password, and the body field holding it.
 * Not sign-in: an existing password is only compared, never judged again.
 * Better Auth checks the length itself on all of these.
 */
const NEW_PASSWORD_FIELDS: Record<string, string> = {
  '/sign-up/email': 'password',
  '/admin/create-user': 'password',
  '/change-password': 'newPassword',
  '/admin/set-user-password': 'newPassword',
  '/email-otp/reset-password': 'password'
}

const fail = (code: string, message: string) =>
  new APIError('BAD_REQUEST', { code, message })

/**
 * 422, Better Auth's status for an existing user: a failed insert's answer
 * keeps it when the after hook replaces the error.
 */
const alreadyRegistered = () =>
  new APIError('UNPROCESSABLE_ENTITY', {
    code: 'EMAIL_ALREADY_REGISTERED',
    message: EMAIL_ALREADY_REGISTERED_MESSAGE
  })

/** A new account's address must be able to receive the code. */
async function checkNewAccountEmail(email: string) {
  const domain = emailDomain(email)
  if (isDisposableEmailDomain(domain)) {
    throw fail('DISPOSABLE_EMAIL', DISPOSABLE_EMAIL_MESSAGE)
  }
  // Outside production, reserved test domains (`x@example.test`, as the
  // e2e tests and the local mail server use) skip the DNS check: their codes
  // reach the server log or the local mailbox. In production they are
  // refused, like any domain without mail.
  if (env.APP_ENV !== 'production' && isTestDomain(domain)) return
  // 'unknown' (DNS did not answer) is let through: the code still has to
  // arrive, so a broken address goes no further than the code screen.
  if ((await mailDomainStatus(domain)) === 'no-mail') {
    throw fail('EMAIL_DOMAIN_NO_MAIL', 'This email domain cannot receive email')
  }
}

/** Counts one guess at a code; refused once the address's day is used up. */
async function takeCheck(type: OtpType, email: string) {
  if (!(await takeOtpCheck(type, email))) {
    throw new APIError('FORBIDDEN', {
      code: 'OTP_LIMIT_REACHED',
      message: 'Too many attempts for this email address today'
    })
  }
}

export const authBeforeHook = createAuthMiddleware(async ctx => {
  const path = ctx.path
  const takesEmail = EMAIL_BODY_PATHS.has(path)
  const passwordField = NEW_PASSWORD_FIELDS[path]
  if (!takesEmail && !passwordField) return
  const body: unknown = ctx.body
  if (!body || typeof body !== 'object') return
  const fields = body as Record<string, unknown>

  // Trimmed and lowercased: Better Auth lowercases on its own but does not
  // trim, so ` Jane@x.com` would be refused instead of matching jane@x.com.
  // One address is always one account.
  let email: string | undefined
  if (takesEmail) {
    // Same code as Better Auth's own check, so the client shows the same
    // message.
    if (typeof fields.email !== 'string' || emailError(fields.email)) {
      throw fail('INVALID_EMAIL', 'Invalid email')
    }
    email = normalizeEmail(fields.email)
  }

  if (path === '/sign-up/email' && email) {
    // An address with an account is told so (a product decision: the page
    // says which addresses have one), before anything is made or sent.
    if (await ctx.context.internalAdapter.findUserByEmail(email)) {
      throw alreadyRegistered()
    }
    await checkNewAccountEmail(email)
  }

  const password = passwordField && fields[passwordField]
  // A missing or non-string password is left to Better Auth's own checks.
  if (typeof password === 'string' && isWeakPassword(password, email)) {
    throw fail('PASSWORD_TOO_WEAK', WEAK_PASSWORD_MESSAGE)
  }

  if (!email) return

  switch (path) {
    case '/email-otp/send-verification-otp': {
      // Not 'sign-in' (passwordless sign-in, which also makes accounts)
      // or 'change-email'.
      if (!isOtpType(fields.type)) {
        throw fail('INVALID_OTP_TYPE', 'Invalid OTP type')
      }
      if (fields.type === 'email-verification') {
        // Only to an address still waiting to be confirmed: verifying signs
        // in, so a code for a confirmed one would be a way in with just
        // the inbox, past the password, passkey or Google.
        const user = await ctx.context.internalAdapter.findUserByEmail(email)
        if (!user || user.user.emailVerified) return ctx.json({ success: true })
      }
      // Too soon or too many: the same answer as a sent code, so it says
      // nothing about whether the address has an account. The form keeps
      // its own one-minute wait.
      if (!(await maySendOtp(fields.type, email))) {
        return ctx.json({ success: true })
      }
      break
    }
    case '/email-otp/request-password-reset':
      // An address without an account is told so (a product decision: the
      // page says which addresses have one), and the plugin never runs,
      // so no code is made or stored for it. The per-IP limit on this
      // endpoint (src/lib/auth.ts) slows down checking many addresses.
      if (!(await ctx.context.internalAdapter.findUserByEmail(email))) {
        throw fail('EMAIL_NOT_REGISTERED', EMAIL_NOT_REGISTERED_MESSAGE)
      }
      // Too soon or too many: answered like a sent code, and nothing is
      // sent (the last code still works). The form keeps its own
      // one-minute wait.
      if (!(await maySendOtp('forget-password', email))) {
        return ctx.json({ success: true })
      }
      // Counted here: the plugin then makes and sends the code.
      await recordOtpSend('forget-password', email)
      break
    case '/email-otp/verify-email':
      await takeCheck('email-verification', email)
      break
    case '/email-otp/reset-password':
      await takeCheck('forget-password', email)
      break
    case '/email-otp/check-verification-otp': {
      if (!isOtpType(fields.type)) {
        throw fail('INVALID_OTP_TYPE', 'Invalid OTP type')
      }
      // Counted for every address, with or without an account, so the
      // limit says nothing about which have one either.
      await takeCheck(fields.type, email)
      // The plugin answers USER_NOT_FOUND here, telling which addresses
      // have accounts; the answer for a wrong code instead.
      if (!(await ctx.context.internalAdapter.findUserByEmail(email))) {
        throw fail('INVALID_OTP', 'Invalid OTP')
      }
      break
    }
  }

  return { context: { body: { ...fields, email } } }
})

/**
 * Better Auth's after hook (src/lib/auth.ts). Two sign-ups for one new
 * address at once can both pass the before hook's check. The database keeps
 * one account (auth_users.email is unique); the other request ends as a
 * failed insert, or as Better Auth's stand-in "check your email" answer when
 * it already saw the new account. Either way it gets the answer for a
 * registered address.
 */
export const authAfterHook = createAuthMiddleware(async ctx => {
  if (ctx.path !== '/sign-up/email') return
  const body: unknown = ctx.body
  const raw =
    body && typeof body === 'object'
      ? (body as Record<string, unknown>).email
      : undefined
  if (typeof raw !== 'string') return

  const returned: unknown = ctx.context.returned
  // The account this request made, when it says it made one.
  let madeId: unknown
  if (returned instanceof APIError) {
    if (returned.body?.code !== 'FAILED_TO_CREATE_USER') return
  } else {
    const user =
      returned && typeof returned === 'object' && 'user' in returned
        ? returned.user
        : undefined
    madeId =
      user && typeof user === 'object' && 'id' in user ? user.id : undefined
    if (madeId === undefined) return
  }
  const existing = await ctx.context.internalAdapter.findUserByEmail(
    normalizeEmail(raw)
  )
  if (existing && existing.user.id !== madeId) throw alreadyRegistered()
})
