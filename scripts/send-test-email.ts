/**
 * Sends one sample verification-code email (code 123456) through the SMTP
 * settings in .env, to check them (docs/AUTHENTICATION.md, "Email (SMTP)"):
 *
 *   npx tsx --conditions=react-server --env-file=.env scripts/send-test-email.ts you@example.com
 *
 * Gmail: the email arrives in that inbox. smtp4dev (local-deploy/compose.yaml):
 * it shows at http://localhost:5000, whatever the address.
 *
 * Exits non-zero with the SMTP server's reason when sending fails. With
 * SMTP not set up it refuses, rather than skipping the send the way
 * development sign-ups do, so a passing run always means a real send. Not
 * counted against SMTP_DAILY_LIMIT, so it works without the database.
 */
import { emailError } from '../src/lib/auth-email'
import { sendEmail, smtpProblem, smtpSettings } from '../src/lib/email/smtp'
import { otpEmail } from '../src/lib/email/templates'

async function main() {
  const to = process.argv[2]
  if (!to || emailError(to)) {
    console.error('Usage: scripts/send-test-email.ts <recipient@example.com>')
    process.exit(2)
  }
  const settings = smtpSettings()
  const problem = smtpProblem(settings)
  if (problem) {
    console.error(`SMTP is not configured: ${problem}`)
    process.exit(1)
  }

  const sample = otpEmail({ type: 'email-verification', otp: '123456' })
  const messageId = await sendEmail(
    { to, ...sample, subject: `[Test] ${sample.subject}` },
    settings
  )
  console.log(
    `Sent to ${to} via ${settings.host}:${settings.port} (Message-ID ${messageId}). Check the inbox (and spam).`
  )
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
