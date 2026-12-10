'use client'

import { OtpCodeForm } from '@/components/auth/otp-code-form'
import { authClient } from '@/lib/auth-client'
import { enterApp } from './enter-app'

/**
 * Confirms `email` with the code just sent to it (after signing up, or
 * signing in before confirming). The right code confirms the address and
 * signs in (autoSignInAfterVerification, src/lib/auth.ts), then goes to
 * `next`.
 */
export function VerifyEmail({
  email,
  next,
  signingUp,
  onBack
}: {
  email: string
  /** Already checked to be a path in this app. */
  next: string
  signingUp: boolean
  onBack: () => void
}) {
  return (
    <OtpCodeForm
      email={email}
      submitLabel="Verify and continue"
      verify={async otp => {
        const { error } = await authClient.emailOtp.verifyEmail({ email, otp })
        if (!error) enterApp(next)
        return error
      }}
      resend={async () =>
        (
          await authClient.emailOtp.sendVerificationOtp({
            email,
            type: 'email-verification'
          })
        ).error
      }
      onBack={onBack}
      backLabel={signingUp ? 'Use a different email' : 'Back to sign in'}
      hint={
        signingUp ? (
          <>
            No code? Check your spam folder. If you already have an account with
            this email, we sent you a sign-in reminder instead.
          </>
        ) : (
          <>No code? Check your spam folder, or resend it.</>
        )
      }
    />
  )
}
