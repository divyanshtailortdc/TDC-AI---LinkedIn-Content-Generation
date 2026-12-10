/**
 * One-time codes sent by email: to confirm the address after signing up (or
 * signing in before confirming it), and to reset a password. Shared by the
 * server (Better Auth's emailOTP plugin in src/lib/auth.ts, and the per-email
 * limits in src/lib/auth-otp-limits.ts) and the forms.
 */

export const OTP_LENGTH = 6
/** How long a code works. */
export const OTP_EXPIRES_IN_SECONDS = 5 * 60
export const OTP_EXPIRES_IN_MINUTES = Math.round(OTP_EXPIRES_IN_SECONDS / 60)
/** Wrong guesses before a code stops working and a new one is needed. */
export const OTP_ALLOWED_ATTEMPTS = 3
/** The wait before another code can be sent to the same address. */
export const OTP_RESEND_COOLDOWN_SECONDS = 60

/** The code types the app uses (the plugin also has sign-in and change-email). */
export type OtpType = 'email-verification' | 'forget-password'

export const isOtpType = (value: unknown): value is OtpType =>
  value === 'email-verification' || value === 'forget-password'

/** Only the digits of what was typed or pasted, at most OTP_LENGTH of them. */
export const otpDigits = (raw: string) =>
  raw.replace(/\D/g, '').slice(0, OTP_LENGTH)

export const isCompleteOtp = (otp: string) =>
  new RegExp(`^\\d{${OTP_LENGTH}}$`).test(otp)
