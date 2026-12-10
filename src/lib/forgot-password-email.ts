import { EMAIL_MAX_LENGTH } from './auth-email'

/**
 * Carries the address typed on the sign-in form to the forgot-password page
 * ("Forgot password?"), so it need not be typed again. Kept in this tab's
 * sessionStorage, not in the URL: a URL stays in the browser history, in
 * server logs and in Referer headers. Read once, then removed. Browser only.
 */

const KEY = 'tdc:forgot-password-email'

/** Remembers `raw` (as typed, trimmed) for the forgot-password page. */
export function rememberForgotPasswordEmail(raw: string) {
  try {
    const email = raw.trim()
    if (email && email.length <= EMAIL_MAX_LENGTH) {
      sessionStorage.setItem(KEY, email)
    } else {
      sessionStorage.removeItem(KEY)
    }
  } catch {
    // Storage blocked: the forgot-password field just starts empty.
  }
}

/** The remembered address, once; null when there is none. */
export function takeForgotPasswordEmail(): string | null {
  try {
    const email = sessionStorage.getItem(KEY)
    sessionStorage.removeItem(KEY)
    return email
  } catch {
    return null
  }
}
