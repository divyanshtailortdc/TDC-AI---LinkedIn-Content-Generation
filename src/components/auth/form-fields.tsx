import { Eye, EyeOff } from 'lucide-react'

/** The text inputs of the auth forms (sign-in, sign-up, forgot password). */
export const INPUT_CLASS =
  'w-full rounded-lg border border-border bg-surface px-3.5 h-12 text-[15px] text-foreground placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-accent/40 focus:border-accent transition-colors aria-invalid:border-rose-500 aria-invalid:focus:border-rose-500 aria-invalid:focus:ring-rose-500/30'

/** A field's problem, under it, read out when it appears. */
export function FieldMessage({
  id,
  message
}: {
  id: string
  message?: string | null
}) {
  if (!message) return null
  return (
    <p
      id={id}
      role="alert"
      className="text-sm text-rose-600 dark:text-rose-400"
    >
      {message}
    </p>
  )
}

/** The eye button inside a password input that shows or hides the password. */
export function PasswordToggle({
  shown,
  onToggle
}: {
  shown: boolean
  onToggle: () => void
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label={shown ? 'Hide password' : 'Show password'}
      aria-pressed={shown}
      className="text-muted hover:text-foreground absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer rounded p-1.5 transition-colors"
    >
      {shown ? (
        <EyeOff aria-hidden className="h-4 w-4" />
      ) : (
        <Eye aria-hidden className="h-4 w-4" />
      )}
    </button>
  )
}

const inputOf = (form: HTMLFormElement, name: string) => {
  const input = form.elements.namedItem(name)
  return input instanceof HTMLInputElement ? input : null
}

/** The value of `form`'s input called `name`; '' when there is none. */
export const inputValue = (form: HTMLFormElement, name: string) =>
  inputOf(form, name)?.value ?? ''

/** Moves the cursor to `form`'s input called `name`. */
export const focusInput = (form: HTMLFormElement, name: string) =>
  inputOf(form, name)?.focus()
