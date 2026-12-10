import 'server-only'

import { and, count, eq, gt, sql } from 'drizzle-orm'
import { db } from '~/db'
import { authVerificationsTable } from '~/db/schema'
import { OTP_RESEND_COOLDOWN_SECONDS, type OtpType } from './auth-otp'

/**
 * Per-address limits on email codes, on top of Better Auth's per-IP rate
 * limits, which someone with many IP addresses gets around:
 * - at most OTP_SENDS_PER_DAY codes a day, and one a minute, to one address,
 *   so the app cannot be used to flood someone's inbox;
 * - at most OTP_CHECKS_PER_DAY guesses a day at one address's codes. Each
 *   code allows 3 guesses (OTP_ALLOWED_ATTEMPTS) and a new code starts over,
 *   so without this, asking for code after code would allow unlimited
 *   guesses at a 6-digit code.
 *
 * Kept as rows in auth_verifications (identifier `otp-guard:…`, expiring
 * after a day), so they hold across server processes and need no table of
 * their own; Better Auth deletes expired rows as it goes. Times come from
 * the database's clock, the same one that stamps created_at.
 */

const OTP_SENDS_PER_DAY = 10
const OTP_CHECKS_PER_DAY = 15

/** What a limit is about: a code type, or the "you already have an account" email. */
type OtpLimitKind = OtpType | 'existing-account'

const t = authVerificationsTable
const guardId = (what: 'send' | 'check', kind: OtpLimitKind, email: string) =>
  `otp-guard:${what}:${kind}:${email}`

async function record(identifier: string) {
  await db.insert(t).values({
    identifier,
    value: '1',
    expiresAt: sql`now() + interval '1 day'`
  })
}

/** The last day's rows for `identifier`, and whether one is from the last minute. */
async function recent(identifier: string) {
  const [row] = await db
    .select({
      total: count(),
      justNow: sql<boolean>`coalesce(bool_or(${t.createdAt} > now() - make_interval(secs => ${OTP_RESEND_COOLDOWN_SECONDS})), false)`
    })
    .from(t)
    .where(
      and(
        eq(t.identifier, identifier),
        gt(t.createdAt, sql`now() - interval '1 day'`)
      )
    )
  return { total: row?.total ?? 0, justNow: row?.justNow ?? false }
}

/**
 * Whether another email of `kind` may go to `email` now: none in the last
 * minute and fewer than OTP_SENDS_PER_DAY today. Records nothing.
 */
export async function maySendOtp(
  kind: OtpLimitKind,
  email: string
): Promise<boolean> {
  const { total, justNow } = await recent(guardId('send', kind, email))
  return !justNow && total < OTP_SENDS_PER_DAY
}

/** Counts one email of `kind` sent to `email`. */
export async function recordOtpSend(kind: OtpLimitKind, email: string) {
  await record(guardId('send', kind, email))
}

/**
 * Counts one guess at `email`'s code of `type`; false (and nothing counted)
 * when the day's OTP_CHECKS_PER_DAY are used up.
 */
export async function takeOtpCheck(
  type: OtpType,
  email: string
): Promise<boolean> {
  const identifier = guardId('check', type, email)
  const { total } = await recent(identifier)
  if (total >= OTP_CHECKS_PER_DAY) return false
  await record(identifier)
  return true
}
