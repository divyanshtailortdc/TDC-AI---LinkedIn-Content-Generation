import 'server-only'

import { and, count, eq, lte, sql } from 'drizzle-orm'
import { db } from '~/db'
import { authVerificationsTable } from '~/db/schema'
import { env } from '~/env'
import {
  EmailSendError,
  sendEmail,
  smtpProblem,
  type OutgoingEmail
} from './smtp'

/**
 * A cap on the email the app sends in any 24 hours (SMTP_DAILY_LIMIT, 1500
 * by default), kept under the sending mailbox's own: Google Workspace sends
 * about 2000 a day, and going over stops the mailbox for up to a day and can
 * get it suspended. The per-address limits (src/lib/auth-otp-limits.ts) do
 * not stop sign-ups with many different addresses.
 *
 * Each email takes a slot: a row in auth_verifications (identifier
 * DAILY_SEND_ID, no address in it, expiring after a day). Taking one counts
 * the day's rows and adds one inside a transaction that holds a Postgres
 * advisory lock, so concurrent sends, from any number of server processes,
 * take slots one at a time and never go over. An email that fails gives its
 * slot back, so an SMTP outage does not use up the day.
 */

const t = authVerificationsTable

export const DAILY_SEND_ID = 'email-daily-send'

/** Warn once the day's sends reach this share of the limit. */
const WARN_SHARE = 0.8

/**
 * Takes one of the last 24 hours' `limit` slots: its id, or null when all
 * are taken. `identifier` is for tests, which use their own.
 */
export async function takeDailySendSlot(
  limit = env.SMTP_DAILY_LIMIT,
  identifier = DAILY_SEND_ID
): Promise<string | null> {
  return db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${identifier}))`)
    // Slots older than a day no longer count; those left are the window.
    await tx
      .delete(t)
      .where(and(eq(t.identifier, identifier), lte(t.expiresAt, sql`now()`)))
    const [row] = await tx
      .select({ used: count() })
      .from(t)
      .where(eq(t.identifier, identifier))
    const used = row?.used ?? 0
    if (used >= limit) return null
    const [slot] = await tx
      .insert(t)
      .values({
        identifier,
        value: '1',
        expiresAt: sql`now() + interval '1 day'`
      })
      .returning({ id: t.id })
    if (used + 1 === Math.ceil(limit * WARN_SHARE)) {
      console.warn(
        `[email] ${used + 1} of ${limit} emails sent in the last 24 hours (SMTP_DAILY_LIMIT).`
      )
    }
    return slot!.id
  })
}

/** Gives back a slot whose email did not go. */
export async function releaseDailySendSlot(id: string) {
  await db.delete(t).where(eq(t.id, id))
}

/**
 * Sends `email` if the day's limit allows it; throws EmailSendError
 * (code EDAILYLIMIT) when it does not, or when sending fails.
 */
export async function sendEmailWithinDailyLimit(
  email: OutgoingEmail
): Promise<void> {
  // SMTP not set up (development): nothing goes out, nothing to count.
  if (smtpProblem()) {
    await sendEmail(email)
    return
  }
  const slot = await takeDailySendSlot()
  if (!slot) {
    throw new EmailSendError(
      `Daily email limit reached: ${env.SMTP_DAILY_LIMIT} in the last 24 hours (SMTP_DAILY_LIMIT)`,
      { code: 'EDAILYLIMIT' }
    )
  }
  try {
    await sendEmail(email)
  } catch (error) {
    await releaseDailySendSlot(slot).catch(() => undefined)
    throw error
  }
}
