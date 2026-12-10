'use client'

import { AuthCard } from '@/components/auth/auth-card'
import { EmailPasswordForm } from '@/components/auth/email-password-form'
import { PasskeySignInButton } from '@/components/auth/passkey-sign-in-button'
import {
  SocialSignInButton,
  type SocialProvider
} from '@/components/auth/social-sign-in-button'
import { VerifyEmail } from '@/components/auth/verify-email'
import { OTP_LENGTH } from '@/lib/auth-otp'
import { loginPathFor, signupPathFor } from '@/lib/safe-redirect'
import { CircleAlert, X } from 'lucide-react'
import Link from 'next/link'
import { useState } from 'react'

/** A sign-in error, its first sentence in bold, that the user can dismiss. */
function SignInError({
  message,
  onDismiss
}: {
  message: string
  onDismiss: () => void
}) {
  const end = message.indexOf('. ')
  const [title, rest] =
    end === -1
      ? [message, '']
      : [message.slice(0, end + 1), message.slice(end + 2)]

  return (
    <div
      role="alert"
      className="flex items-start gap-3 rounded-xl border border-rose-500/25 bg-rose-500/[0.06] px-4 py-3.5 text-sm leading-relaxed text-rose-700 dark:text-rose-300"
    >
      <CircleAlert
        aria-hidden
        className="mt-0.5 h-[18px] w-[18px] shrink-0 fill-rose-600 text-white dark:fill-rose-400 dark:text-rose-950"
      />
      <p className="min-w-0 flex-1">
        <strong className="font-semibold text-rose-800 dark:text-rose-200">
          {title}
        </strong>
        {rest && ` ${rest}`}
      </p>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss"
        className="-mt-0.5 -mr-1 cursor-pointer rounded p-1 text-rose-500 transition-colors hover:bg-rose-500/10 hover:text-rose-700 dark:hover:text-rose-200"
      >
        <X aria-hidden className="h-4 w-4" />
      </button>
    </div>
  )
}

/**
 * The sign-in or sign-up card: social and passkey sign-in and the email
 * form, then, once an email account needs its address confirmed (just made,
 * or signing in before confirming), the code screen in the same card.
 */
export function SignInOptions({
  mode = 'sign-in',
  title,
  description,
  next,
  providers,
  initialError
}: {
  /** The sign-in page, or the sign-up page (no passkey: one needs an account). */
  mode?: 'sign-in' | 'sign-up'
  title: string
  description: string
  /** Where to go once signed in; already checked to be a path in this app. */
  next: string
  /** The social sign-ins that are configured, in display order. */
  providers: SocialProvider[]
  /** From `?error=`, e.g. a social sign-in that failed. */
  initialError?: string
}) {
  const [error, setError] = useState<string | null>(initialError ?? null)
  // The address a code was just sent to; shows the code screen.
  const [verifying, setVerifying] = useState<string | null>(null)

  if (verifying) {
    return (
      <AuthCard
        title="Check your email"
        description={
          <>
            We sent a {OTP_LENGTH}-digit code to{' '}
            <strong className="text-foreground font-semibold break-all">
              {verifying}
            </strong>
            . Enter it to confirm your email address.
          </>
        }
      >
        <VerifyEmail
          email={verifying}
          next={next}
          signingUp={mode === 'sign-up'}
          onBack={() => setVerifying(null)}
        />
      </AuthCard>
    )
  }

  return (
    <AuthCard title={title} description={description}>
      <div className="space-y-4">
        {error && (
          <div className="pb-2">
            <SignInError message={error} onDismiss={() => setError(null)} />
          </div>
        )}
        {providers.map(provider => (
          <SocialSignInButton
            key={provider}
            provider={provider}
            next={next}
            onError={setError}
          />
        ))}
        {mode === 'sign-in' && (
          <PasskeySignInButton next={next} onError={setError} />
        )}
        <div className="text-muted flex items-center gap-3 py-1 text-xs tracking-wider uppercase">
          <span aria-hidden className="bg-border h-px flex-1" />
          or with email
          <span aria-hidden className="bg-border h-px flex-1" />
        </div>
        <EmailPasswordForm
          mode={mode}
          next={next}
          onError={setError}
          onVerify={email => {
            setError(null)
            setVerifying(email)
          }}
        />
        <p className="text-muted pt-2 text-center text-sm">
          {mode === 'sign-in' ? (
            <>
              New here?{' '}
              <Link
                href={signupPathFor(next)}
                className="text-platform-text font-medium hover:underline"
              >
                Create an account
              </Link>
            </>
          ) : (
            <>
              Already have an account?{' '}
              <Link
                href={loginPathFor(next)}
                className="text-platform-text font-medium hover:underline"
              >
                Sign in
              </Link>
            </>
          )}
        </p>
      </div>
    </AuthCard>
  )
}
