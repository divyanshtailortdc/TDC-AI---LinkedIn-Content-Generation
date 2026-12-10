import { normalizeEmail } from './auth-email'
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from './auth-providers'

/**
 * Rules for a new password (sign-up, and the password-setting endpoints),
 * shared by the form (src/components/auth/email-password-form.tsx) and the
 * server (the before hook in src/lib/auth.ts). Never applied to sign-in: an
 * existing password is only ever compared, not judged again.
 *
 * Follows NIST SP 800-63B: a length range and a block list of guessable
 * passwords, no "one digit, one symbol" composition rules.
 */

export const WEAK_PASSWORD_MESSAGE =
  'This password is too easy to guess. Avoid common passwords and your email address.'

/**
 * Some of the most common passwords that meet the length rule, from public
 * breach lists, plus this app's own name. Lowercase; compared without case.
 */
const COMMON_PASSWORDS = new Set([
  '00000000',
  '11111111',
  '11223344',
  '12341234',
  '12344321',
  '123123123',
  '12345678',
  '123456789',
  '1234567890',
  '12345678910',
  '123qweasd',
  '147258369',
  '1q2w3e4r',
  '1q2w3e4r5t',
  '1qaz2wsx',
  '87654321',
  '88888888',
  '987654321',
  '99999999',
  'aa123456',
  'abc12345',
  'abcd1234',
  'abcdefgh',
  'admin123',
  'admin@123',
  'administrator',
  'asdfghjk',
  'asdfghjkl',
  'baseball',
  'basketball',
  'changeme',
  'changeme123',
  'charlie1',
  'computer',
  'contentengine',
  'default1',
  'demo1234',
  'dragon123',
  'football',
  'football1',
  'iloveindia',
  'iloveyou',
  'iloveyou1',
  'india123',
  'internet',
  'letmein1',
  'letmein123',
  'linkedin',
  'linkedin123',
  'master123',
  'monkey123',
  'p@ssw0rd',
  'p@ssword',
  'passw0rd',
  'password',
  'password!',
  'password1',
  'password12',
  'password123',
  'password1234',
  'password@123',
  'princess',
  'princess1',
  'q1w2e3r4',
  'q1w2e3r4t5',
  'qwer1234',
  'qwerty12',
  'qwerty123',
  'qwerty1234',
  'qwerty@123',
  'qwertyui',
  'qwertyuiop',
  'secret123',
  'shadow123',
  'starwars',
  'sunshine',
  'sunshine1',
  'superman',
  'tdccontent',
  'test1234',
  'testtest',
  'trustno1',
  'welcome1',
  'welcome123',
  'whatever',
  'zaq12wsx',
  'zxcvbnm1',
  'zxcvbnm123'
])

/**
 * True when `password` is easy to guess: only spaces, one character
 * repeated, a common password, or the user's own email or the part of it
 * before the @. The length rule is checked separately.
 */
export function isWeakPassword(password: string, email?: string): boolean {
  if (!password.trim()) return true
  if (/^([\s\S])\1*$/u.test(password)) return true
  const lower = password.toLowerCase()
  if (COMMON_PASSWORDS.has(lower)) return true
  if (email) {
    const address = normalizeEmail(email)
    const localPart = address.split('@')[0]
    if (lower === address || (localPart && lower === localPart)) return true
  }
  return false
}

/** Why `password` cannot be a new password, or null when it can. */
export function newPasswordError(
  password: string,
  email?: string
): string | null {
  if (!password) return 'Enter a password.'
  if (password.length < PASSWORD_MIN_LENGTH) {
    return `Use at least ${PASSWORD_MIN_LENGTH} characters.`
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    return `Use at most ${PASSWORD_MAX_LENGTH} characters.`
  }
  if (isWeakPassword(password, email)) return WEAK_PASSWORD_MESSAGE
  return null
}
