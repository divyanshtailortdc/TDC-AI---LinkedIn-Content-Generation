import assert from 'node:assert'
import { before, describe, it } from 'node:test'
import { sendEmail, type SmtpSettings } from '../src/lib/email/smtp'
import { existingAccountEmail, otpEmail } from '../src/lib/email/templates'
import {
  codeIn,
  isMailCatcherReachable,
  MAIL_CATCHER_SMTP_PORT,
  waitForEmailTo
} from './support/mail-catcher'

/**
 * The app's emails sent over real SMTP to smtp4dev (local-deploy/compose.yaml)
 * and read back. Skips when smtp4dev is not running:
 *   docker compose -f local-deploy/compose.yaml up -d
 */

const settings: SmtpSettings = {
  appEnv: 'development',
  host: 'localhost',
  port: MAIL_CATCHER_SMTP_PORT,
  from: 'TDC Commerce <noreply@tdccommerce.com>'
}
const tag = `mail${Date.now().toString(36)}`

describe('email delivery through smtp4dev', async () => {
  const reachable = await isMailCatcherReachable()

  before(() => {
    if (!reachable) console.warn('smtp4dev is not running; skipped.')
  })

  for (const type of ['email-verification', 'forget-password'] as const) {
    it(`delivers the ${type} code email`, { skip: !reachable }, async () => {
      const to = `${tag}-${type}@example.test`
      const otp = '482913'
      const messageId = await sendEmail(
        { to, ...otpEmail({ type, otp }) },
        settings
      )
      assert.ok(messageId, 'the server gave a Message-ID')

      const email = await waitForEmailTo(to)
      assert.match(email.subject, /^482913 is your Content Engine/)
      assert.match(
        email.subject,
        type === 'forget-password' ? /password reset code/ : /verification code/
      )
      assert.match(email.from, /noreply@tdccommerce\.com/)
      assert.deepStrictEqual(email.to, [to])
      assert.strictEqual(codeIn(email), otp)
      assert.ok(email.html.includes(otp), 'the code is in the HTML part')
      assert.match(email.html, /TDC/)
    })
  }

  it(
    'delivers the "you already have an account" email',
    { skip: !reachable },
    async () => {
      const to = `${tag}-existing@example.test`
      await sendEmail(
        {
          to,
          ...existingAccountEmail({
            signInUrl: 'https://app.example.test/login',
            resetUrl: 'https://app.example.test/forgot-password'
          })
        },
        settings
      )
      const email = await waitForEmailTo(to)
      assert.ok(email.html.includes('https://app.example.test/login'))
      assert.ok(email.html.includes('https://app.example.test/forgot-password'))
      assert.throws(() => codeIn(email), /No \d+-digit code/, 'no code in it')
    }
  )
})
