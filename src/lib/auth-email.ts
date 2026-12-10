import { isDisposableEmailDomain } from './disposable-email-domains'

/**
 * Email rules for email sign-up and sign-in, shared by the form
 * (src/components/auth/email-password-form.tsx) and the server
 * (the before hook in src/lib/auth.ts), so both accept the same addresses.
 */

/** The longest address SMTP allows. */
export const EMAIL_MAX_LENGTH = 254

/**
 * The same pattern as zod's z.email(), which Better Auth's sign-up and
 * sign-in endpoints check after the hook: the form never sends an address
 * the server would refuse. Rejects `test@`, `test.com`, `abc@@gmail.com`,
 * `a..b@x.com` and an address with no top-level domain (`a@b`).
 */
const EMAIL_PATTERN =
  /^(?:[A-Za-z0-9_'+\-]+\.)*[A-Za-z0-9_'+\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$/

/**
 * The address as it is stored and looked up: trimmed and lowercased, so
 * `Jane@Company.com ` and `jane@company.com` are the same account.
 */
export const normalizeEmail = (raw: string) => raw.trim().toLowerCase()

/** Why `raw` is not a usable email address, or null when it is. */
export function emailError(raw: string): string | null {
  const email = normalizeEmail(raw)
  if (!email) return 'Enter your email address.'
  if (email.length > EMAIL_MAX_LENGTH || !EMAIL_PATTERN.test(email)) {
    return 'Enter a valid email address, like you@company.com.'
  }
  return null
}

/** The part after the @, lowercased; empty when there is none. */
export const emailDomain = (raw: string) => {
  const email = normalizeEmail(raw)
  return email.slice(email.lastIndexOf('@') + 1)
}

export const DISPOSABLE_EMAIL_MESSAGE =
  'Temporary email addresses are not accepted. Use your work or personal email.'

/** Sign-up, for an address that has an account (src/lib/auth-hooks.ts). */
export const EMAIL_ALREADY_REGISTERED_MESSAGE =
  'This email is already registered. Please sign in instead.'

/** Forgot password, for an address without an account (src/lib/auth-hooks.ts). */
export const EMAIL_NOT_REGISTERED_MESSAGE =
  'This email address is not registered. Please enter a registered email address.'

/**
 * Why `raw` cannot be used for a new account, or null when it can: the
 * general rules, plus no disposable provider. Sign-in uses emailError only,
 * so an account made before a domain was listed can still sign in. The
 * server also checks that the domain can receive mail (src/lib/email-domain.ts).
 */
export function signUpEmailError(raw: string): string | null {
  const error = emailError(raw)
  if (error) return error
  if (isDisposableEmailDomain(emailDomain(raw))) return DISPOSABLE_EMAIL_MESSAGE
  return null
}
