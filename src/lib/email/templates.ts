import { OTP_EXPIRES_IN_MINUTES, type OtpType } from '@/lib/auth-otp'
import type { OutgoingEmail } from './smtp'

/**
 * The app's own emails, as HTML (table layout and inline styles, which every
 * mail client renders) with a plain-text twin. The TDC Commerce mark is
 * drawn in HTML, not an image: images are often blocked, and the logo's
 * WebP files do not show in Outlook.
 */

/** An email without its recipient. */
type EmailContent = Omit<OutgoingEmail, 'to'>

const PRODUCT = 'Content Engine'
const BRAND = 'TDC Commerce'
const TEAL = '#138a9e'
const INK = '#09090b'
const MUTED = '#52525b'
const BORDER = '#e4e4e7'
const FONT =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif"

const escapeHtml = (value: string) =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')

/** The last line of every email's plain-text version. */
const TEXT_FOOTER = `${BRAND} · ${PRODUCT}`

/** The page around every email: the mark, a card with `body`, and a footer. */
function layout({
  preheader,
  body
}: {
  /** The preview line inbox lists show after the subject. */
  preheader: string
  body: string
}) {
  const year = new Date().getFullYear()
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<title>${escapeHtml(BRAND)}</title>
</head>
<body style="margin:0;padding:0;background:#f4f4f5;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5;">
<tr><td align="center" style="padding:32px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;">
<tr><td align="center" style="padding:0 0 24px;font-family:${FONT};">
<span style="display:inline-block;border:2px solid ${INK};border-radius:6px;padding:2px 7px;font-size:17px;font-weight:800;letter-spacing:0.5px;color:${INK};">TDC</span>
<span style="font-size:21px;font-weight:700;color:${TEAL};vertical-align:middle;">&nbsp;Commerce</span>
</td></tr>
<tr><td style="background:#ffffff;border:1px solid ${BORDER};border-radius:16px;padding:36px 32px;font-family:${FONT};color:${INK};">
${body}
</td></tr>
<tr><td style="padding:24px 8px 0;font-family:${FONT};font-size:12px;line-height:18px;color:${MUTED};text-align:center;">
You received this email because this address was entered in ${escapeHtml(PRODUCT)}.<br><br>&copy; ${year} ${escapeHtml(BRAND)} &middot; ${escapeHtml(PRODUCT)}
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`
}

const heading = (text: string) =>
  `<h1 style="margin:0 0 12px;font-size:22px;line-height:30px;font-weight:700;color:${INK};">${escapeHtml(text)}</h1>`

const paragraph = (html: string) =>
  `<p style="margin:0 0 20px;font-size:15px;line-height:24px;color:${MUTED};">${html}</p>`

/** The closing line of the card, in smaller type. */
const smallPrint = (html: string) =>
  `<p style="margin:0;font-size:13px;line-height:20px;color:${MUTED};">${html}</p>`

const button = (href: string, label: string) =>
  `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:4px 0 24px;"><tr><td style="background:${INK};border-radius:10px;"><a href="${escapeHtml(href)}" style="display:inline-block;padding:12px 22px;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;">${escapeHtml(label)}</a></td></tr></table>`

const OTP_COPY: Record<
  OtpType,
  { subject: string; title: string; intro: string; ignore: string }
> = {
  'email-verification': {
    subject: `is your ${PRODUCT} verification code`,
    title: 'Confirm your email address',
    intro: `Enter this code in ${PRODUCT} to confirm your email address and finish signing in.`,
    ignore:
      'If you did not try to create an account or sign in, you can ignore this email. Nobody can use this address without the code.'
  },
  'forget-password': {
    subject: `is your ${PRODUCT} password reset code`,
    title: 'Reset your password',
    intro: `Enter this code in ${PRODUCT} to choose a new password.`,
    ignore:
      'If you did not ask to reset your password, you can ignore this email: your password stays the same.'
  }
}

/** The email carrying a one-time code. */
export function otpEmail({
  type,
  otp
}: {
  type: OtpType
  otp: string
}): EmailContent {
  const copy = OTP_COPY[type]
  const subject = `${otp} ${copy.subject}`
  const html = layout({
    preheader: `Your code is ${otp}. It expires in ${OTP_EXPIRES_IN_MINUTES} minutes.`,
    body: [
      heading(copy.title),
      paragraph(escapeHtml(copy.intro)),
      `<div style="margin:0 0 20px;padding:18px 12px;background:#f4f4f5;border:1px solid ${BORDER};border-radius:12px;text-align:center;font-family:'SFMono-Regular',Menlo,Consolas,monospace;font-size:34px;line-height:40px;font-weight:700;letter-spacing:10px;color:${INK};">${escapeHtml(otp)}</div>`,
      paragraph(
        `This code expires in <strong style="color:${INK};">${OTP_EXPIRES_IN_MINUTES} minutes</strong> and works once. Never share it: ${escapeHtml(BRAND)} will never ask you for it.`
      ),
      smallPrint(escapeHtml(copy.ignore))
    ].join('\n')
  })
  const text = [
    copy.title,
    '',
    copy.intro,
    '',
    `Your code: ${otp}`,
    '',
    `It expires in ${OTP_EXPIRES_IN_MINUTES} minutes and works once. Never share it: ${BRAND} will never ask you for it.`,
    '',
    copy.ignore,
    '',
    TEXT_FOOTER
  ].join('\n')
  return { subject, html, text }
}

/**
 * Sent instead of a code when someone signs up with an address that already
 * has an account, so the sign-up page does not reveal which addresses do.
 */
export function existingAccountEmail({
  signInUrl,
  resetUrl
}: {
  signInUrl: string
  resetUrl: string
}): EmailContent {
  const subject = `You already have a ${PRODUCT} account`
  const html = layout({
    preheader: 'Someone tried to create a new account with this email address.',
    body: [
      heading('You already have an account'),
      paragraph(
        `Someone, hopefully you, just tried to create a new ${escapeHtml(PRODUCT)} account with this email address. There is already an account for it, so no new one was made.`
      ),
      button(signInUrl, 'Sign in'),
      paragraph(
        `Signed up earlier but never confirmed your email? Sign in with the password you chose and we will send you a code. Forgot it? <a href="${escapeHtml(resetUrl)}" style="color:${TEAL};font-weight:600;">Reset your password</a>.`
      ),
      smallPrint(
        'If this was not you, you can ignore this email. Your account has not changed.'
      )
    ].join('\n')
  })
  const text = [
    'You already have an account',
    '',
    `Someone, hopefully you, just tried to create a new ${PRODUCT} account with this email address. There is already an account for it, so no new one was made.`,
    '',
    `Sign in: ${signInUrl}`,
    '',
    'Signed up earlier but never confirmed your email? Sign in with the password you chose and we will send you a code.',
    `Forgot it? Reset your password: ${resetUrl}`,
    '',
    'If this was not you, you can ignore this email. Your account has not changed.',
    '',
    TEXT_FOOTER
  ].join('\n')
  return { subject, html, text }
}
