'use client'

import { AuthCard } from '@/components/auth/auth-card'
import { OtpCodeForm } from '@/components/auth/otp-code-form'
import { Button } from '@/components/button'
import { authClient } from '@/lib/auth-client'
import { EMAIL_MAX_LENGTH, emailError, normalizeEmail } from '@/lib/auth-email'
import { authErrorMessage } from '@/lib/auth-errors'
import { OTP_LENGTH } from '@/lib/auth-otp'
import { newPasswordError } from '@/lib/auth-password'
import { PASSWORD_MIN_LENGTH } from '@/lib/auth-providers'
import { takeForgotPasswordEmail } from '@/lib/forgot-password-email'
import { loginPathFor } from '@/lib/safe-redirect'
import { ArrowLeft } from 'lucide-react'
import Link from 'next/link'
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { enterApp } from './enter-app'
import {
  FieldMessage,
  focusInput,
  INPUT_CLASS,
  inputValue,
  PasswordToggle
} from './form-fields'

/** Codes that mean the reset code no longer works, so a new one is needed. */
const CODE_GONE = new Set(['INVALID_OTP', 'OTP_EXPIRED', 'TOO_MANY_ATTEMPTS'])

type Step =
  /** `email`: the address to start with, when back from the code step. */
  | { name: 'email'; email?: string }
  /** `error`: back from the password step because the code stopped working. */
  | { name: 'code'; email: string; error?: string }
  | { name: 'password'; email: string; otp: string }

/**
 * Resetting a forgotten password with an emailed code: the address, then
 * the code, then a new password, which signs in and goes to `next`.
 *
 * An address without an account stays on the first step with an error (the
 * server refuses it, and sends nothing). The new password is only accepted
 * with the right code (checked again on reset), and signs the account out
 * everywhere else (revokeSessionsOnPasswordReset).
 */
export function ForgotPasswordFlow({ next }: { next: string }) {
  const [step, setStep] = useState<Step>({ name: 'email' })

  if (step.name === 'code') {
    const { email, error } = step
    return (
      <AuthCard
        title="Check your email"
        description={
          <>
            We sent a {OTP_LENGTH}-digit password reset code to{' '}
            <strong className="text-foreground font-semibold break-all">
              {email}
            </strong>
            .
          </>
        }
      >
        <OtpCodeForm
          email={email}
          submitLabel="Continue"
          verify={async otp => {
            const { error } = await authClient.emailOtp.checkVerificationOtp({
              email,
              type: 'forget-password',
              otp
            })
            if (!error) setStep({ name: 'password', email, otp })
            return error
          }}
          resend={async () =>
            (await authClient.emailOtp.requestPasswordReset({ email })).error
          }
          onBack={() => setStep({ name: 'email', email })}
          initialError={error}
          canResendNow={!!error}
          hint="No code? Check your spam folder, or resend it."
        />
      </AuthCard>
    )
  }

  if (step.name === 'password') {
    return (
      <AuthCard
        title="Choose a new password"
        description="It replaces your old password and signs you out on other devices."
      >
        <NewPasswordForm
          email={step.email}
          onSubmit={async password => {
            const { error } = await authClient.emailOtp.resetPassword({
              email: step.email,
              otp: step.otp,
              password
            })
            if (error) {
              const message = authErrorMessage(
                error,
                'We could not reset your password. Please try again.'
              )
              // The code stopped working meanwhile (expired, say): back to
              // ask for a new one.
              if (error.code && CODE_GONE.has(error.code)) {
                setStep({ name: 'code', email: step.email, error: message })
                return null
              }
              return message
            }
            const signedIn = await authClient.signIn.email({
              email: step.email,
              password
            })
            if (signedIn.error) {
              // The password is changed; signing in is left to the user.
              window.location.assign(loginPathFor(next))
              return null
            }
            enterApp(next)
            return null
          }}
        />
      </AuthCard>
    )
  }

  return (
    <AuthCard
      title="Reset your password"
      description="Enter the email you signed up with and we will send you a code."
    >
      <EmailStep
        next={next}
        initialEmail={step.email}
        onSent={email => setStep({ name: 'code', email })}
      />
    </AuthCard>
  )
}

function EmailStep({
  next,
  initialEmail,
  onSent
}: {
  next: string
  /** Back from the code step: the address used there. */
  initialEmail?: string
  onSent: (email: string) => void
}) {
  const id = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  // Set at once, unlike state: a second Enter cannot send twice.
  const busy = useRef(false)

  // Starts with the address typed on the sign-in page ("Forgot password?"),
  // or the one just used; still editable. Read after mounting, as
  // sessionStorage exists only in the browser.
  useEffect(() => {
    const email = initialEmail ?? takeForgotPasswordEmail()
    const input = inputRef.current
    if (email && input && !input.value) input.value = email
  }, [initialEmail])

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy.current) return
    const raw = inputRef.current?.value ?? ''
    const problem = emailError(raw)
    setMessage(problem)
    if (problem) {
      inputRef.current?.focus()
      return
    }
    const email = normalizeEmail(raw)
    busy.current = true
    setPending(true)
    // An address without an account comes back as EMAIL_NOT_REGISTERED,
    // shown under the field like a format error.
    const { error } = await authClient.emailOtp.requestPasswordReset({ email })
    busy.current = false
    setPending(false)
    if (error) {
      setMessage(
        authErrorMessage(error, 'We could not send the code. Please try again.')
      )
      return
    }
    onSent(email)
  }

  return (
    <div className="space-y-5">
      <form onSubmit={submit} noValidate className="space-y-4">
        <div className="space-y-1.5">
          <label
            htmlFor={`${id}-email`}
            className="text-foreground text-sm font-medium"
          >
            Email
          </label>
          <input
            ref={inputRef}
            id={`${id}-email`}
            name="email"
            type="email"
            required
            autoFocus
            readOnly={pending}
            maxLength={EMAIL_MAX_LENGTH}
            autoComplete="username"
            placeholder="you@company.com"
            aria-invalid={message ? true : undefined}
            aria-describedby={message ? `${id}-email-error` : undefined}
            onBlur={event => {
              if (event.currentTarget.value || message) {
                setMessage(emailError(event.currentTarget.value))
              }
            }}
            onChange={event => {
              if (message) setMessage(emailError(event.currentTarget.value))
            }}
            className={INPUT_CLASS}
          />
          <FieldMessage id={`${id}-email-error`} message={message} />
        </div>
        <Button type="submit" size="lg" className="w-full" loading={pending}>
          Send code
        </Button>
      </form>
      <Link
        href={loginPathFor(next)}
        className="text-muted hover:text-foreground inline-flex items-center gap-1.5 text-sm transition-colors"
      >
        <ArrowLeft aria-hidden className="h-4 w-4" />
        Back to sign in
      </Link>
    </div>
  )
}

function NewPasswordForm({
  email,
  onSubmit
}: {
  email: string
  /** Sets the password; an error message, or null when done. */
  onSubmit: (password: string) => Promise<string | null>
}) {
  const id = useId()
  const [show, setShow] = useState(false)
  const [pending, setPending] = useState(false)
  const busy = useRef(false)
  const [error, setError] = useState<string | null>(null)
  const [messages, setMessages] = useState<{
    password?: string
    confirm?: string
  }>({})

  const problems = (form: HTMLFormElement) => {
    const password = inputValue(form, 'password')
    return {
      password: newPasswordError(password, email) ?? undefined,
      confirm:
        inputValue(form, 'confirm') === password
          ? undefined
          : 'The passwords do not match.'
    }
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    // A second Enter would spend the code twice; the second would fail.
    if (busy.current) return
    const form = event.currentTarget
    const found = problems(form)
    setMessages(found)
    const first = found.password ? 'password' : found.confirm ? 'confirm' : null
    if (first) {
      focusInput(form, first)
      return
    }
    const password = inputValue(form, 'password')
    busy.current = true
    setPending(true)
    setError(null)
    const message = await onSubmit(password)
    // On success the page moves on; stay busy.
    if (message) {
      busy.current = false
      setPending(false)
      setError(message)
    }
  }

  const recheck = (form: HTMLFormElement | null) => {
    if (form && (messages.password || messages.confirm)) {
      setMessages(problems(form))
    }
  }

  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      {error && (
        <p
          role="alert"
          className="rounded-lg border border-rose-500/25 bg-rose-500/[0.06] px-3.5 py-2.5 text-sm text-rose-700 dark:text-rose-300"
        >
          {error}
        </p>
      )}
      {/* For password managers: the account this password belongs to. */}
      <input
        type="email"
        name="username"
        autoComplete="username"
        value={email}
        readOnly
        hidden
      />
      <div className="space-y-1.5">
        <label
          htmlFor={`${id}-password`}
          className="text-foreground text-sm font-medium"
        >
          New password
        </label>
        <div className="relative">
          <input
            id={`${id}-password`}
            name="password"
            type={show ? 'text' : 'password'}
            required
            autoFocus
            minLength={PASSWORD_MIN_LENGTH}
            autoComplete="new-password"
            placeholder={`At least ${PASSWORD_MIN_LENGTH} characters`}
            aria-invalid={messages.password ? true : undefined}
            aria-describedby={
              messages.password ? `${id}-password-error` : undefined
            }
            onChange={event => recheck(event.currentTarget.form)}
            className={`${INPUT_CLASS} pr-11`}
          />
          <PasswordToggle
            shown={show}
            onToggle={() => setShow(shown => !shown)}
          />
        </div>
        <FieldMessage id={`${id}-password-error`} message={messages.password} />
      </div>
      <div className="space-y-1.5">
        <label
          htmlFor={`${id}-confirm`}
          className="text-foreground text-sm font-medium"
        >
          Confirm new password
        </label>
        <input
          id={`${id}-confirm`}
          name="confirm"
          type={show ? 'text' : 'password'}
          required
          autoComplete="new-password"
          aria-invalid={messages.confirm ? true : undefined}
          aria-describedby={
            messages.confirm ? `${id}-confirm-error` : undefined
          }
          onChange={event => recheck(event.currentTarget.form)}
          className={INPUT_CLASS}
        />
        <FieldMessage id={`${id}-confirm-error`} message={messages.confirm} />
      </div>
      <Button type="submit" size="lg" className="w-full" loading={pending}>
        Reset password and sign in
      </Button>
    </form>
  )
}
