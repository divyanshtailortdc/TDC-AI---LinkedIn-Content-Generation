'use client'

import { Button } from '@/components/button'
import { authErrorMessage, type AuthError } from '@/lib/auth-errors'
import {
  isCompleteOtp,
  OTP_EXPIRES_IN_MINUTES,
  OTP_LENGTH,
  OTP_RESEND_COOLDOWN_SECONDS,
  otpDigits
} from '@/lib/auth-otp'
import { ArrowLeft, MailCheck } from 'lucide-react'
import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode
} from 'react'
import { FieldMessage } from './form-fields'

/** Seconds left until `until` (a Date.now() time), never below zero. */
const secondsUntil = (until: number) =>
  Math.max(0, Math.ceil((until - Date.now()) / 1000))

/**
 * Entering the code that was just emailed to `email`, with a resend
 * button that waits a minute between sends (the server waits too:
 * src/lib/auth-otp-limits.ts). A whole code typed or pasted submits at once.
 */
export function OtpCodeForm({
  email,
  submitLabel,
  verify,
  resend,
  onBack,
  backLabel = 'Use a different email',
  hint,
  initialError,
  canResendNow = false
}: {
  email: string
  submitLabel: string
  /** Checks the code (and moves on when it is right); the error, if any. */
  verify: (otp: string) => Promise<AuthError | null>
  /** Sends a new code; the error, if any. */
  resend: () => Promise<AuthError | null>
  onBack: () => void
  backLabel?: string
  /** Under the form, e.g. what to do if no code comes. */
  hint?: ReactNode
  /** Shown at first, e.g. why the user is back on this screen. */
  initialError?: string
  /** No code was just sent (back here because the last one stopped working). */
  canResendNow?: boolean
}) {
  const id = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const [otp, setOtp] = useState('')
  const [error, setError] = useState<string | null>(initialError ?? null)
  const [notice, setNotice] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [resending, setResending] = useState(false)
  // Set at once, unlike state: a second Enter or a paste right after the
  // first submit cannot send the code twice.
  const busy = useRef(false)
  // Usually a code was sent just before this form showed.
  const [resendAt, setResendAt] = useState(() =>
    canResendNow ? 0 : Date.now() + OTP_RESEND_COOLDOWN_SECONDS * 1000
  )
  const [wait, setWait] = useState(() => secondsUntil(resendAt))

  useEffect(() => {
    const tick = () => setWait(secondsUntil(resendAt))
    tick()
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [resendAt])

  const submit = async (code: string) => {
    if (busy.current) return
    if (!isCompleteOtp(code)) {
      setError(`Enter the ${OTP_LENGTH}-digit code from the email.`)
      inputRef.current?.focus()
      return
    }
    busy.current = true
    setPending(true)
    setError(null)
    setNotice(null)
    const failure = await verify(code)
    // On success the caller moves on (a new page or step); stay busy.
    if (failure) {
      busy.current = false
      setPending(false)
      setError(
        authErrorMessage(
          failure,
          'We could not check the code. Please try again.'
        )
      )
      setOtp('')
      inputRef.current?.focus()
    }
  }

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void submit(otp)
  }

  const sendAgain = async () => {
    if (busy.current) return
    busy.current = true
    setResending(true)
    setError(null)
    setNotice(null)
    const failure = await resend()
    busy.current = false
    setResending(false)
    if (failure) {
      setError(
        authErrorMessage(
          failure,
          'We could not send a new code. Please try again.'
        )
      )
      return
    }
    setOtp('')
    setResendAt(Date.now() + OTP_RESEND_COOLDOWN_SECONDS * 1000)
    setNotice(`We sent a new code to ${email}. Earlier codes no longer work.`)
    inputRef.current?.focus()
  }

  const errorId = `${id}-error`

  return (
    <div className="space-y-5">
      <form onSubmit={onSubmit} noValidate className="space-y-4">
        <div className="space-y-1.5">
          <label
            htmlFor={`${id}-otp`}
            className="text-foreground text-sm font-medium"
          >
            Verification code
          </label>
          <input
            ref={inputRef}
            id={`${id}-otp`}
            name="otp"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]*"
            // No maxLength: it would cut a pasted "123 456" before the
            // digits are picked out; otpDigits keeps at most OTP_LENGTH.
            autoFocus
            required
            value={otp}
            disabled={pending}
            placeholder={'•'.repeat(OTP_LENGTH)}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : `${id}-help`}
            onChange={event => {
              const digits = otpDigits(event.currentTarget.value)
              setOtp(digits)
              if (error) setError(null)
              // A whole code, typed or pasted: no need to press the button.
              if (isCompleteOtp(digits)) void submit(digits)
            }}
            className="border-border bg-surface text-foreground placeholder:text-muted/60 focus:border-accent focus:ring-accent/40 h-14 w-full rounded-lg border px-3.5 text-center font-mono text-2xl tracking-[0.5em] transition-colors focus:ring-2 focus:outline-none disabled:opacity-60 aria-invalid:border-rose-500 aria-invalid:focus:border-rose-500 aria-invalid:focus:ring-rose-500/30"
          />
          {error ? (
            <FieldMessage id={errorId} message={error} />
          ) : (
            <p id={`${id}-help`} className="text-muted text-sm">
              The code expires in {OTP_EXPIRES_IN_MINUTES} minutes.
            </p>
          )}
        </div>
        <Button type="submit" size="lg" className="w-full" loading={pending}>
          {submitLabel}
        </Button>
      </form>

      {notice && (
        <p
          role="status"
          className="flex items-start gap-2 rounded-lg border border-emerald-500/25 bg-emerald-500/[0.06] px-3.5 py-2.5 text-sm text-emerald-700 dark:text-emerald-300"
        >
          <MailCheck aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
          {notice}
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
        <button
          type="button"
          onClick={onBack}
          className="text-muted hover:text-foreground inline-flex cursor-pointer items-center gap-1.5 transition-colors"
        >
          <ArrowLeft aria-hidden className="h-4 w-4" />
          {backLabel}
        </button>
        <button
          type="button"
          onClick={sendAgain}
          disabled={wait > 0 || resending || pending}
          className="text-platform-text disabled:text-muted cursor-pointer font-medium hover:underline disabled:cursor-default disabled:no-underline"
        >
          {resending
            ? 'Sending…'
            : wait > 0
              ? `Resend code in ${wait}s`
              : 'Resend code'}
        </button>
      </div>

      {hint && <p className="text-muted text-sm leading-relaxed">{hint}</p>}
    </div>
  )
}
