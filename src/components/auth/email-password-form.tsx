'use client'

import { Button } from '@/components/button'
import { authClient } from '@/lib/auth-client'
import {
  EMAIL_MAX_LENGTH,
  emailError,
  normalizeEmail,
  signUpEmailError
} from '@/lib/auth-email'
import { authErrorMessage } from '@/lib/auth-errors'
import { newPasswordError } from '@/lib/auth-password'
import { PASSWORD_MIN_LENGTH } from '@/lib/auth-providers'
import { rememberForgotPasswordEmail } from '@/lib/forgot-password-email'
import { forgotPasswordPathFor } from '@/lib/safe-redirect'
import Link from 'next/link'
import {
  useId,
  useState,
  type ChangeEvent,
  type FocusEvent,
  type FormEvent
} from 'react'
import { enterApp } from './enter-app'
import {
  FieldMessage,
  focusInput,
  INPUT_CLASS,
  inputValue,
  PasswordToggle
} from './form-fields'

type Field = 'name' | 'email' | 'password'

/**
 * Server refusals that belong to one field, shown under it rather than at
 * the top of the card (src/lib/auth-hooks.ts and Better Auth's own checks).
 */
const FIELD_OF_CODE: Record<string, Field> = {
  INVALID_EMAIL: 'email',
  DISPOSABLE_EMAIL: 'email',
  EMAIL_DOMAIN_NO_MAIL: 'email',
  PASSWORD_TOO_SHORT: 'password',
  PASSWORD_TOO_LONG: 'password',
  PASSWORD_TOO_WEAK: 'password'
}

/**
 * Signs in with an email and password, or makes a new account with them
 * (`mode`), then goes to `next`. An account whose address is not confirmed
 * yet (just made, or never confirmed) gets an emailed code instead:
 * `onVerify` shows the code screen.
 *
 * Each field is checked when it is left and on submit, with the server's own
 * rules (src/lib/auth-email.ts, src/lib/auth-password.ts), and its problem
 * shows under it. The browser's checks are off (noValidate): its tooltips
 * would show instead, and it passes addresses the server refuses (`a@b`).
 */
export function EmailPasswordForm({
  mode,
  next,
  onError,
  onVerify
}: {
  mode: 'sign-in' | 'sign-up'
  /** Already checked to be a path in this app. */
  next: string
  onError: (message: string | null) => void
  /** A code was emailed to this address; it must be entered to go on. */
  onVerify: (email: string) => void
}) {
  const id = useId()
  const [pending, setPending] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const [messages, setMessages] = useState<Partial<Record<Field, string>>>({})
  const signingUp = mode === 'sign-up'

  const problem = (form: HTMLFormElement, field: Field): string | null => {
    const value = inputValue(form, field)
    switch (field) {
      case 'name':
        return value.trim() ? null : 'Enter your full name.'
      case 'email':
        // A new account also may not use a disposable address.
        return signingUp ? signUpEmailError(value) : emailError(value)
      case 'password':
        // Only a new password is judged; signing in just needs one.
        if (signingUp) return newPasswordError(value, inputValue(form, 'email'))
        return value ? null : 'Enter your password.'
    }
  }

  /** Shows the field's problem, if any; true when it is fine to send. */
  const check = (form: HTMLFormElement, field: Field) => {
    const message = problem(form, field)
    setMessages(shown => ({ ...shown, [field]: message ?? undefined }))
    return !message
  }

  /** Change and blur handlers, and the error wiring, for one input. */
  const fieldProps = (field: Field) => ({
    'aria-invalid': messages[field] ? true : undefined,
    'aria-describedby': messages[field] ? `${id}-${field}-error` : undefined,
    // Leaving an untouched field empty is not an error yet.
    onBlur: (event: FocusEvent<HTMLInputElement>) => {
      const input = event.currentTarget
      if (input.form && (input.value || messages[field])) {
        check(input.form, field)
      }
    },
    // Once shown, a message follows the typing, so it goes as soon as the
    // value is fixed.
    onChange: (event: ChangeEvent<HTMLInputElement>) => {
      const input = event.currentTarget
      if (input.form && messages[field]) check(input.form, field)
    }
  })

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const formElement = event.currentTarget
    const fields: Field[] = signingUp
      ? ['name', 'email', 'password']
      : ['email', 'password']
    const [firstFailed] = fields.filter(field => !check(formElement, field))
    if (firstFailed) {
      focusInput(formElement, firstFailed)
      return
    }

    const email = normalizeEmail(inputValue(formElement, 'email'))
    // Never trimmed: spaces are part of a password.
    const password = inputValue(formElement, 'password')
    setPending(true)
    onError(null)

    const { error } = signingUp
      ? await authClient.signUp.email({
          name: inputValue(formElement, 'name').trim(),
          email,
          password
        })
      : await authClient.signIn.email({ email, password })

    if (!error && !signingUp) {
      enterApp(next)
      return
    }
    setPending(false)
    // Signing up never signs in straight away (requireEmailVerification): a
    // new account, or an existing one whose owner was emailed instead, both
    // go to the code screen, so the page does not tell them apart. Signing
    // in with the right password for an address not confirmed yet sends a
    // new code (src/lib/auth.ts, sendOnSignIn).
    if (!error || (!signingUp && error.code === 'EMAIL_NOT_VERIFIED')) {
      onVerify(email)
      return
    }
    const message = authErrorMessage(
      error,
      signingUp
        ? 'We could not create your account. Please try again.'
        : 'Sign-in failed. Please try again.'
    )
    const field = error.code ? FIELD_OF_CODE[error.code] : undefined
    if (field) {
      setMessages(shown => ({ ...shown, [field]: message }))
      focusInput(formElement, field)
    } else {
      onError(message)
    }
  }

  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      {signingUp && (
        <div className="space-y-1.5">
          <label
            htmlFor={`${id}-name`}
            className="text-foreground text-sm font-medium"
          >
            Full name
          </label>
          <input
            id={`${id}-name`}
            name="name"
            type="text"
            required
            maxLength={100}
            autoComplete="name"
            placeholder="Jane Doe"
            className={INPUT_CLASS}
            {...fieldProps('name')}
          />
          <FieldMessage id={`${id}-name-error`} message={messages.name} />
        </div>
      )}
      <div className="space-y-1.5">
        <label
          htmlFor={`${id}-email`}
          className="text-foreground text-sm font-medium"
        >
          Email
        </label>
        <input
          id={`${id}-email`}
          name="email"
          type="email"
          required
          maxLength={EMAIL_MAX_LENGTH}
          autoComplete={signingUp ? 'email' : 'username'}
          placeholder="you@company.com"
          className={INPUT_CLASS}
          {...fieldProps('email')}
        />
        <FieldMessage id={`${id}-email-error`} message={messages.email} />
      </div>
      <div className="space-y-1.5">
        <div className="flex items-baseline justify-between gap-3">
          <label
            htmlFor={`${id}-password`}
            className="text-foreground text-sm font-medium"
          >
            Password
          </label>
          {!signingUp && (
            <Link
              href={forgotPasswordPathFor(next)}
              // The forgot-password page starts with the address typed here.
              onClick={event => {
                const form = event.currentTarget.closest('form')
                rememberForgotPasswordEmail(
                  form ? inputValue(form, 'email') : ''
                )
              }}
              className="text-platform-text text-sm font-medium hover:underline"
            >
              Forgot password?
            </Link>
          )}
        </div>
        <div className="relative">
          {/* No maxLength: it would cut a longer pasted password without a
              word; the length check says so instead. */}
          <input
            id={`${id}-password`}
            name="password"
            type={showPassword ? 'text' : 'password'}
            required
            minLength={signingUp ? PASSWORD_MIN_LENGTH : undefined}
            autoComplete={signingUp ? 'new-password' : 'current-password'}
            placeholder={
              signingUp
                ? `At least ${PASSWORD_MIN_LENGTH} characters`
                : 'Your password'
            }
            className={`${INPUT_CLASS} pr-11`}
            {...fieldProps('password')}
          />
          <PasswordToggle
            shown={showPassword}
            onToggle={() => setShowPassword(shown => !shown)}
          />
        </div>
        <FieldMessage id={`${id}-password-error`} message={messages.password} />
      </div>
      <Button type="submit" size="lg" className="w-full" loading={pending}>
        {signingUp ? 'Create account' : 'Sign in'}
      </Button>
    </form>
  )
}
