import assert from 'node:assert'
import { randomBytes } from 'node:crypto'
import { after, before, describe, it } from 'node:test'
import postgres from 'postgres'
import {
  codeIn,
  isMailCatcherReachable,
  MAIL_CATCHER_SMTP_PORT,
  waitForEmailTo,
  type CaughtEmail
} from './support/mail-catcher'

/**
 * The email code flows end to end: requests through the app's auth route
 * (src/app/api/auth/[...all]/route.ts), codes sent over SMTP to smtp4dev
 * and read back from it, users in a real database.
 *
 * Needs smtp4dev (docker compose -f local-deploy/compose.yaml up -d) and
 * DATABASE_URL in the shell, on this machine, e.g. the local Docker database:
 *   DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5433/tdc_linkedin_engine
 * Removes the users and rows it makes.
 */

const url = process.env.DATABASE_URL
const local = !!url && /@(localhost|127\.0\.0\.1)[:/]/.test(url)
const ORIGIN = 'http://localhost:3000'
const tag = `otpmail${Date.now().toString(36)}`
const PASSWORD = 'Rain-Forest-Lamp-42'
const NEW_PASSWORD = 'Copper-Kettle-Moon-77'
/** Slots the limit test adds to fill the day; removed afterwards. */
const FILL = 'test-fill'

// The app reads its settings when first imported (in before()).
Object.assign(process.env, {
  APP_ENV: 'development',
  SMTP_HOST: 'localhost',
  SMTP_PORT: String(MAIL_CATCHER_SMTP_PORT),
  SMTP_FROM: 'TDC Commerce <noreply@tdccommerce.com>',
  BETTER_AUTH_URL: ORIGIN,
  NEXT_PUBLIC_APP_URL: ORIGIN,
  BETTER_AUTH_SECRET:
    process.env.BETTER_AUTH_SECRET ?? randomBytes(32).toString('base64')
})
for (const name of ['SMTP_USER', 'SMTP_PASSWORD', 'SMTP_TLS_CA_FILE']) {
  delete process.env[name]
}

type Answer = {
  status: number
  json: { code?: string; message?: string; token?: string | null } | null
  sessionCookie: string | null
}

describe('email code flows', async () => {
  const reachable = local && (await isMailCatcherReachable())
  let sql: postgres.Sql
  let POST: (request: Request) => Promise<Response>
  let closeDb: () => Promise<void>
  let DAILY_SEND_ID = ''
  let dailyLimit = 0
  let startedAt = new Date()

  before(async () => {
    if (!reachable) return
    sql = postgres(url!, { max: 2, prepare: false })
    const [clock] = await sql<{ now: Date }[]>`select now()`
    startedAt = clock!.now
    ;({ POST } = await import('../src/app/api/auth/[...all]/route'))
    ;({ DAILY_SEND_ID } = await import('../src/lib/email/daily-limit'))
    dailyLimit = (await import('../src/env')).env.SMTP_DAILY_LIMIT
    const { db } = await import('../src/db')
    closeDb = () => db.$client.end()
  })

  after(async () => {
    if (!reachable) return
    await sql`delete from auth_users where email like ${`${tag}%`}`
    await sql`delete from auth_verifications
      where identifier like ${`%${tag}%`}
         or (identifier = ${DAILY_SEND_ID}
             and (value = ${FILL} or created_at >= ${startedAt}))`
    await sql.end()
    await closeDb()
  })

  async function post(path: string, body: object): Promise<Answer> {
    const response = await POST(
      new Request(`${ORIGIN}/api/auth${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN },
        body: JSON.stringify(body)
      })
    )
    const session = response.headers
      .getSetCookie()
      .find(cookie => cookie.startsWith('better-auth.session_token='))
    return {
      status: response.status,
      json: await response.json().catch(() => null),
      sessionCookie: session && !/max-age=0/i.test(session) ? session : null
    }
  }

  /** No new email to `to` (beyond `seen`) within a couple of seconds. */
  async function assertNoEmail(to: string, seen: string[]) {
    await assert.rejects(
      waitForEmailTo(to, { exclude: seen, timeoutMs: 2_500 }),
      /No email/
    )
  }

  const signUp = (email: string) =>
    post('/sign-up/email', { name: 'OTP Mail Test', email, password: PASSWORD })

  const emailVerified = async (email: string) =>
    (
      await sql<
        { v: boolean }[]
      >`select email_verified as v from auth_users where email = ${email}`
    )[0]?.v

  it(
    'sign-up emails a code; the code confirms the address and signs in',
    { skip: !reachable },
    async () => {
      const email = `${tag}-signup@example.test`
      const signedUp = await signUp(email)
      assert.strictEqual(signedUp.status, 200, JSON.stringify(signedUp.json))
      assert.strictEqual(
        signedUp.sessionCookie,
        null,
        'no session before the code'
      )

      const first = await waitForEmailTo(email, {
        subject: /verification code/
      })
      const firstCode = codeIn(first)
      assert.strictEqual(await emailVerified(email), false)

      // Signing in before confirming is refused and sends a new code, which
      // replaces the first.
      const signIn = await post('/sign-in/email', { email, password: PASSWORD })
      assert.strictEqual(signIn.status, 403)
      assert.strictEqual(signIn.json?.code, 'EMAIL_NOT_VERIFIED')
      const second = await waitForEmailTo(email, {
        subject: /verification code/,
        exclude: [first.id]
      })
      const secondCode = codeIn(second)

      if (firstCode !== secondCode) {
        const old = await post('/email-otp/verify-email', {
          email,
          otp: firstCode
        })
        assert.strictEqual(old.status, 400)
        assert.strictEqual(old.json?.code, 'INVALID_OTP')
      }

      const verified = await post('/email-otp/verify-email', {
        email,
        otp: secondCode
      })
      assert.strictEqual(verified.status, 200, JSON.stringify(verified.json))
      assert.ok(verified.sessionCookie, 'signed in')
      assert.strictEqual(await emailVerified(email), true)

      // A code works once.
      const reused = await post('/email-otp/verify-email', {
        email,
        otp: secondCode
      })
      assert.notStrictEqual(reused.status, 200)
    }
  )

  it(
    '"resend" within a minute answers the same but sends nothing',
    { skip: !reachable },
    async () => {
      const email = `${tag}-resend@example.test`
      assert.strictEqual((await signUp(email)).status, 200)
      const sent = await waitForEmailTo(email)
      const resend = await post('/email-otp/send-verification-otp', {
        email,
        type: 'email-verification'
      })
      assert.strictEqual(resend.status, 200)
      await assertNoEmail(email, [sent.id])
    }
  )

  /** auth_users rows with this address. */
  const usersWith = async (email: string) =>
    (
      await sql<[{ n: number }]>`
        select count(*)::int as n from auth_users where email = ${email}`
    )[0].n

  it(
    'sign-up refuses a registered address, confirmed or not: an error, no email, no new code',
    { skip: !reachable },
    async () => {
      const email = `${tag}-taken@example.test`
      assert.strictEqual((await signUp(email)).status, 200)
      const first = await waitForEmailTo(email, {
        subject: /verification code/
      })

      const again = async () => {
        const answer = await signUp(`  ${email.toUpperCase()} `)
        assert.strictEqual(answer.status, 422, JSON.stringify(answer.json))
        assert.strictEqual(answer.json?.code, 'EMAIL_ALREADY_REGISTERED')
        assert.strictEqual(
          answer.json?.message,
          'This email is already registered. Please sign in instead.'
        )
        assert.strictEqual(answer.sessionCookie, null)
      }

      // Not confirmed yet: refused, and the code already sent still works
      // (a new one would have replaced it).
      await again()
      await assertNoEmail(email, [first.id])
      assert.strictEqual(await usersWith(email), 1)
      const verified = await post('/email-otp/verify-email', {
        email,
        otp: codeIn(first)
      })
      assert.strictEqual(verified.status, 200, 'the first code still works')

      // Confirmed: refused the same way.
      await again()
      await assertNoEmail(email, [first.id])
      assert.strictEqual(await usersWith(email), 1)
    }
  )

  it(
    'sign-ups for one new address at once make one account; the others are told it is registered',
    { skip: !reachable },
    async () => {
      const email = `${tag}-race@example.test`
      const answers = await Promise.all(
        Array.from({ length: 6 }, () => signUp(email))
      )
      const statuses = answers.map(answer => answer.status).sort()
      assert.deepStrictEqual(
        statuses,
        [200, 422, 422, 422, 422, 422],
        JSON.stringify(answers.map(answer => answer.json))
      )
      for (const answer of answers.filter(answer => answer.status === 422)) {
        assert.strictEqual(answer.json?.code, 'EMAIL_ALREADY_REGISTERED')
      }
      assert.strictEqual(await usersWith(email), 1)
      const sent = await waitForEmailTo(email, { subject: /verification code/ })
      await assertNoEmail(email, [sent.id])
    }
  )

  it(
    'forgot password: a code, then a new password that signs in',
    { skip: !reachable },
    async () => {
      const email = `${tag}-signup@example.test`
      const requested = await post('/email-otp/request-password-reset', {
        email
      })
      assert.strictEqual(requested.status, 200)
      const mail: CaughtEmail = await waitForEmailTo(email, {
        subject: /password reset code/
      })
      const otp = codeIn(mail)

      const checked = await post('/email-otp/check-verification-otp', {
        email,
        type: 'forget-password',
        otp
      })
      assert.strictEqual(checked.status, 200, JSON.stringify(checked.json))

      const reset = await post('/email-otp/reset-password', {
        email,
        otp,
        password: NEW_PASSWORD
      })
      assert.strictEqual(reset.status, 200, JSON.stringify(reset.json))

      const oldPassword = await post('/sign-in/email', {
        email,
        password: PASSWORD
      })
      assert.strictEqual(oldPassword.status, 401)
      const newPassword = await post('/sign-in/email', {
        email,
        password: NEW_PASSWORD
      })
      assert.strictEqual(newPassword.status, 200)
      assert.ok(newPassword.sessionCookie)
    }
  )

  /** auth_verifications rows whose identifier is exactly `identifier`. */
  const rowsFor = async (identifier: string) =>
    (
      await sql<[{ n: number }]>`
        select count(*)::int as n from auth_verifications
        where identifier = ${identifier}`
    )[0].n

  it(
    'forgot password refuses an address with no account: an error, no email, no code kept',
    { skip: !reachable },
    async () => {
      const email = `${tag}-nobody@example.test`
      for (let attempt = 1; attempt <= 2; attempt++) {
        const requested = await post('/email-otp/request-password-reset', {
          email
        })
        assert.strictEqual(requested.status, 400, `attempt ${attempt}`)
        assert.strictEqual(requested.json?.code, 'EMAIL_NOT_REGISTERED')
        assert.strictEqual(
          requested.json?.message,
          'This email address is not registered. Please enter a registered email address.'
        )
      }
      await assertNoEmail(email, [])
      assert.strictEqual(
        await rowsFor(`forget-password-otp-${email}`),
        0,
        'no reset code is made for an address without an account'
      )
      assert.strictEqual(
        await rowsFor(`otp-guard:send:forget-password:${email}`),
        0,
        'nothing counted: nothing was sent'
      )
    }
  )

  it(
    'forgot password finds the account whatever the case and spacing, and waits a minute between codes',
    { skip: !reachable },
    async () => {
      const registered = `${tag}-cooldown@example.test`
      assert.strictEqual((await signUp(registered)).status, 200)
      const signUpMail = await waitForEmailTo(registered, {
        subject: /verification code/
      })
      await sql`update auth_users set email_verified = true where email = ${registered}`

      const first = await post('/email-otp/request-password-reset', {
        email: `  ${registered.toUpperCase()} `
      })
      assert.strictEqual(first.status, 200, JSON.stringify(first.json))
      const mail = await waitForEmailTo(registered, {
        subject: /password reset code/
      })
      assert.strictEqual(await rowsFor(`forget-password-otp-${registered}`), 1)

      // Within a minute: the same answer, nothing sent, the code kept.
      const again = await post('/email-otp/request-password-reset', {
        email: registered
      })
      assert.deepStrictEqual(again.json, { success: true })
      assert.strictEqual(
        await rowsFor(`otp-guard:send:forget-password:${registered}`),
        1
      )
      await assertNoEmail(registered, [signUpMail.id, mail.id])
      const checked = await post('/email-otp/check-verification-otp', {
        email: registered,
        type: 'forget-password',
        otp: codeIn(mail)
      })
      assert.strictEqual(checked.status, 200, 'the first code still works')
    }
  )

  it(
    'forgot password refuses a malformed address before anything else',
    { skip: !reachable },
    async () => {
      for (const email of ['test@', 'test.com', 'abc@@gmail.com']) {
        const requested = await post('/email-otp/request-password-reset', {
          email
        })
        assert.strictEqual(requested.status, 400, email)
        assert.strictEqual(requested.json?.code, 'INVALID_EMAIL', email)
      }
    }
  )

  it(
    'at the daily limit, sign-up and forgot password fail cleanly: no account, no email',
    { skip: !reachable },
    async () => {
      // An account to ask a reset code for, made while emails still go.
      const owner = `${tag}-limit-owner@example.test`
      assert.strictEqual((await signUp(owner)).status, 200)
      const ownerMail = await waitForEmailTo(owner)
      await sql`update auth_users set email_verified = true where email = ${owner}`

      const [{ used }] = await sql<[{ used: number }]>`
      select count(*)::int as used from auth_verifications
      where identifier = ${DAILY_SEND_ID} and expires_at > now()`
      await sql`insert into auth_verifications (identifier, value, expires_at)
      select ${DAILY_SEND_ID}, ${FILL}, now() + interval '1 day'
      from generate_series(1, ${dailyLimit - used})`

      const email = `${tag}-limit@example.test`
      const signedUp = await signUp(email)
      assert.strictEqual(signedUp.status, 503)
      assert.strictEqual(signedUp.json?.code, 'EMAIL_SEND_FAILED')
      const [{ users }] = await sql<[{ users: number }]>`
      select count(*)::int as users from auth_users where email = ${email}`
      assert.strictEqual(users, 0, 'the half-made account was removed')
      await assertNoEmail(email, [])

      // A reset request says the email did not go, rather than "code sent".
      const reset = await post('/email-otp/request-password-reset', {
        email: owner
      })
      assert.strictEqual(reset.status, 503)
      assert.strictEqual(reset.json?.code, 'EMAIL_SEND_FAILED')
      await assertNoEmail(owner, [ownerMail.id])
    }
  )
})
