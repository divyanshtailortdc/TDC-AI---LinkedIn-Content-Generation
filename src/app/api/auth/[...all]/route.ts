import { auth } from '@/lib/auth'
import { trackAuthEmails } from '@/lib/email/auth-email-failures'
import { toNextJsHandler } from 'better-auth/next-js'

const handler = toNextJsHandler(auth)

/** Every Better Auth endpoint: Google and passkey sign-in, callbacks, admin. */
export const { GET } = handler

/**
 * The same, except that a request whose verification email failed to send
 * answers EMAIL_SEND_FAILED instead of "code sent"
 * (src/lib/email/auth-email-failures.ts).
 */
export const POST = (request: Request) =>
  trackAuthEmails(request, () => handler.POST(request))
