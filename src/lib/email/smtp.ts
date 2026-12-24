import 'server-only'

import { readFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import nodemailer, { type Transporter } from 'nodemailer'
import type SMTPTransport from 'nodemailer/lib/smtp-transport'
import { env } from '~/env'

/**
 * Sends the app's own email (verification and password reset codes) over
 * SMTP, one transport for all of it:
 * - production and staging: Google Workspace, smtp.gmail.com, 587 with
 *   STARTTLS, the sending mailbox and its App Password
 *   (docs/AUTHENTICATION.md, "Email (SMTP)"). Always TLS, always signed in.
 * - development: smtp4dev on this machine (local-deploy/compose.yaml), which
 *   keeps every email instead of delivering it. Plain SMTP without signing
 *   in, allowed only there.
 *
 * Callers count each email against the daily limit first
 * (src/lib/email/daily-limit.ts).
 */

export type OutgoingEmail = {
  to: string
  subject: string
  html: string
  text: string
  /** Extra headers, such as List-Unsubscribe on the weekly results email. */
  headers?: Record<string, string>
}

/** Where email goes and how; smtpSettings() reads them from env. */
export type SmtpSettings = {
  appEnv: 'development' | 'staging' | 'production'
  host?: string
  port: number
  user?: string
  password?: string
  from?: string
  tlsCaFile?: string
}

export const smtpSettings = (): SmtpSettings => ({
  appEnv: env.APP_ENV,
  host: env.SMTP_HOST,
  port: env.SMTP_PORT,
  user: env.SMTP_USER,
  password: env.SMTP_PASSWORD,
  from: env.SMTP_FROM,
  tlsCaFile: env.SMTP_TLS_CA_FILE
})

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])

/** A server on this machine, in development: the only place SMTP may skip signing in. */
const isLocalDevelopment = (settings: SmtpSettings) =>
  settings.appEnv === 'development' &&
  !!settings.host &&
  LOOPBACK_HOSTS.has(settings.host.toLowerCase())

/**
 * Why SMTP cannot be used, or null when it can. A user without a password
 * counts as unset, so a half-filled .env does not try to sign in with an
 * empty password.
 */
export function smtpProblem(settings = smtpSettings()): string | null {
  if (!settings.host) return 'SMTP_HOST is not set'
  if (!settings.from) return 'SMTP_FROM is not set'
  if (settings.user && !settings.password) return 'SMTP_PASSWORD is not set'
  if (!settings.user && !isLocalDevelopment(settings)) {
    return 'SMTP_USER is not set (only a local mail catcher in development may be used without one)'
  }
  return null
}

const TIMEOUTS = {
  connectionTimeout: 10_000,
  greetingTimeout: 10_000,
  socketTimeout: 20_000
}

/** The nodemailer options for `settings`. */
export function transportOptions(
  settings: SmtpSettings
): SMTPTransport.Options {
  const base = {
    host: settings.host,
    port: settings.port,
    auth: settings.user
      ? { user: settings.user, pass: settings.password }
      : undefined,
    ...TIMEOUTS
  }
  // smtp4dev: plain SMTP that never leaves this machine. With a CA file (a
  // local server with its own certificate) TLS is used as anywhere else.
  if (isLocalDevelopment(settings) && !settings.tlsCaFile) {
    return { ...base, secure: false, ignoreTLS: true }
  }
  // 465 is TLS from the first byte; anything else must upgrade with
  // STARTTLS, and never falls back to plain text.
  const secure = settings.port === 465
  return {
    ...base,
    secure,
    requireTLS: !secure,
    tls: {
      minVersion: 'TLSv1.2',
      ...(settings.tlsCaFile && { ca: readFileSync(settings.tlsCaFile) })
    }
  }
}

/** Sending failed; the message names no address and is safe to log. */
export class EmailSendError extends Error {
  override name = 'EmailSendError'
  /** nodemailer's code (EAUTH, ECONNECTION, …) or EDAILYLIMIT. */
  readonly code?: string
  /** The SMTP server's reply code, e.g. 535 for a refused password. */
  readonly responseCode?: number

  constructor(
    message: string,
    details: { code?: string; responseCode?: number } = {}
  ) {
    super(message)
    this.code = details.code
    this.responseCode = details.responseCode
  }
}

/** Email addresses in `text` (an SMTP reply can quote the recipient), hidden. */
const hideAddresses = (text: string) =>
  text.replace(/[^\s<>()[\]"',;:]+@[^\s<>()[\]"',;:]+/g, '<address>')

/** The parts of a nodemailer error worth keeping. */
function smtpErrorParts(error: unknown) {
  if (!(error instanceof Error)) {
    return {
      message: 'Unknown error',
      code: undefined,
      responseCode: undefined
    }
  }
  const { code, responseCode } = error as Error & {
    code?: unknown
    responseCode?: unknown
  }
  return {
    message: hideAddresses(error.message),
    code: typeof code === 'string' ? code : undefined,
    responseCode: typeof responseCode === 'number' ? responseCode : undefined
  }
}

/** Failures before the server answered at all. */
const CONNECTION_CODES = new Set([
  'ECONNECTION',
  'ETIMEDOUT',
  'ESOCKET',
  'EDNS'
])

/**
 * Worth one more try: the connection failed, or the server said "try again
 * later" (a 4xx reply). Not a refused password (535) or address (550), which
 * fail the same way every time.
 */
export function isTransientSmtpError(error: unknown): boolean {
  const { code, responseCode } = smtpErrorParts(error)
  if (responseCode !== undefined)
    return responseCode >= 400 && responseCode < 500
  return code !== undefined && CONNECTION_CODES.has(code)
}

/**
 * One log line for a failed email. Names no address; an SMTP error never
 * quotes the message, so no one-time code either.
 */
export function emailErrorText(error: unknown): string {
  if (error instanceof EmailSendError) return error.message
  const { message } = smtpErrorParts(error)
  return error instanceof Error ? `${error.name}: ${message}` : message
}

function toEmailSendError(error: unknown): EmailSendError {
  const { message, code, responseCode } = smtpErrorParts(error)
  const label = [code, responseCode].filter(Boolean).join(' ')
  return new EmailSendError(
    `SMTP send failed${label ? ` (${label})` : ''}: ${message}`,
    { code, responseCode }
  )
}

/** Tries per email; a retry follows only a transient failure. */
const SEND_ATTEMPTS = 2
/** Short: someone is waiting on the sign-up form. */
const RETRY_DELAY_MS = 1_500

const transporters = new Map<
  string,
  Transporter<SMTPTransport.SentMessageInfo>
>()

function transporterFor(settings: SmtpSettings) {
  const key = JSON.stringify(settings)
  let transporter = transporters.get(key)
  if (!transporter) {
    transporter = nodemailer.createTransport(transportOptions(settings))
    transporters.set(key, transporter)
  }
  return transporter
}

/**
 * Sends `email` and returns the server's Message-ID, or throws
 * EmailSendError. In development with SMTP not set up, sends nothing and
 * returns null: the log says why, never what (the subject and body hold the
 * code).
 */
export async function sendEmail(
  email: OutgoingEmail,
  settings = smtpSettings()
): Promise<string | null> {
  const problem = smtpProblem(settings)
  if (problem) {
    if (settings.appEnv === 'development') {
      console.warn(
        `[email] Not sent: ${problem}. Start the local mail catcher (docker compose -f local-deploy/compose.yaml up -d) and set SMTP_* (docs/AUTHENTICATION.md, "Email (SMTP)").`
      )
      return null
    }
    throw new EmailSendError(`Email is not configured: ${problem}`)
  }
  const transporter = transporterFor(settings)
  for (let attempt = 1; ; attempt++) {
    try {
      const info = await transporter.sendMail({ from: settings.from, ...email })
      return info.messageId
    } catch (error) {
      if (attempt < SEND_ATTEMPTS && isTransientSmtpError(error)) {
        await sleep(RETRY_DELAY_MS)
        continue
      }
      throw toEmailSendError(error)
    }
  }
}
