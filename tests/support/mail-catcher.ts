/**
 * Reads the email smtp4dev caught (local-deploy/compose.yaml), so tests can
 * check what the app sent and finish code flows, as Potential Adventure's
 * e2e-tests/helpers/mail.ts does.
 *
 * MAIL_CATCHER_API points at another smtp4dev API and MAIL_CATCHER_SMTP_PORT
 * at its SMTP port; tests that need it skip when it does not answer. Mail is
 * found by recipient, never by emptying the inbox: other people's and other
 * tests' email stays.
 */

import { OTP_LENGTH } from '../../src/lib/auth-otp'

const MAIL_CATCHER_API =
  process.env.MAIL_CATCHER_API ?? 'http://localhost:5000/api'
export const MAIL_CATCHER_SMTP_PORT = Number(
  process.env.MAIL_CATCHER_SMTP_PORT ?? 5025
)

export type CaughtEmail = {
  id: string
  subject: string
  from: string
  to: string[]
  html: string
  text: string
}

type MessageSummary = {
  id: string
  subject?: string
  from?: string
  to?: string[]
  deliveredTo?: string
}

/** True when smtp4dev answers, so tests that need it can skip cleanly. */
export async function isMailCatcherReachable(): Promise<boolean> {
  try {
    const response = await fetch(`${MAIL_CATCHER_API}/Messages?pageSize=1`, {
      signal: AbortSignal.timeout(3_000)
    })
    return response.ok
  } catch {
    return false
  }
}

async function getText(path: string) {
  const response = await fetch(`${MAIL_CATCHER_API}${path}`)
  if (!response.ok) throw new Error(`smtp4dev ${path}: ${response.status}`)
  return response.text()
}

/**
 * Waits for the newest email to `recipient` whose subject matches `subject`
 * and whose id is not in `exclude` (emails already seen, e.g. before a
 * resend).
 */
export async function waitForEmailTo(
  recipient: string,
  {
    subject,
    exclude = [],
    timeoutMs = 15_000
  }: { subject?: RegExp; exclude?: string[]; timeoutMs?: number } = {}
): Promise<CaughtEmail> {
  const address = recipient.toLowerCase()
  const deadline = Date.now() + timeoutMs
  let seen: string[] = []
  while (Date.now() < deadline) {
    const response = await fetch(
      `${MAIL_CATCHER_API}/Messages?pageSize=50&sortColumn=receivedDate&sortIsDescending=true`
    ).catch(() => null)
    if (response?.ok) {
      const { results = [] } = (await response.json()) as {
        results?: MessageSummary[]
      }
      seen = results.map(m => m.subject ?? '')
      const hit = results.find(
        m =>
          !exclude.includes(m.id) &&
          (!subject || subject.test(m.subject ?? '')) &&
          (m.deliveredTo?.toLowerCase() === address ||
            (m.to ?? []).some(to => to.toLowerCase() === address))
      )
      if (hit) {
        const [html, text] = await Promise.all([
          getText(`/Messages/${hit.id}/html`),
          getText(`/Messages/${hit.id}/plaintext`)
        ])
        return {
          id: hit.id,
          subject: hit.subject ?? '',
          from: hit.from ?? '',
          to: hit.to ?? [],
          html,
          text
        }
      }
    }
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  throw new Error(
    `No email to ${recipient}${subject ? ` matching ${subject}` : ''} within ${timeoutMs}ms. Newest subjects: ${seen.slice(0, 5).join(' | ') || '(none)'}`
  )
}

const CODE = new RegExp(`\\b(\\d{${OTP_LENGTH}})\\b`)

/** The one-time code in an email's text. */
export function codeIn(email: CaughtEmail): string {
  const code = CODE.exec(email.text)?.[1]
  if (!code)
    throw new Error(`No ${OTP_LENGTH}-digit code in "${email.subject}"`)
  return code
}
