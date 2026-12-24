import { OTP_EXPIRES_IN_MINUTES, type OtpType } from '@/lib/auth-otp'
import {
  identityHasNews,
  weeklyLines,
  weeklySubject,
  type WeeklyIdentity
} from '@/lib/performance/weekly'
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
  body,
  footer
}: {
  /** The preview line inbox lists show after the subject. */
  preheader: string
  body: string
  /** In place of the line about why this address got the email (HTML). */
  footer?: string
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
${footer ?? `You received this email because this address was entered in ${escapeHtml(PRODUCT)}.`}<br><br>&copy; ${year} ${escapeHtml(BRAND)} &middot; ${escapeHtml(PRODUCT)}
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

const link = (href: string, label: string) =>
  `<a href="${escapeHtml(href)}" style="color:${TEAL};text-decoration:underline;">${escapeHtml(label)}</a>`

const button = (href: string, label: string) =>
  `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:4px 0 24px;"><tr><td style="border-radius:10px;background:${INK};"><a href="${escapeHtml(href)}" style="display:inline-block;padding:11px 20px;font-size:14px;font-weight:600;color:#ffffff;text-decoration:none;">${escapeHtml(label)}</a></td></tr></table>`

/**
 * The weekly results email (src/lib/performance/weekly.ts): each identity
 * with news, as labelled lines, a button to Performance, and a way out.
 */
export function weeklyResultsEmail({
  userName,
  identities,
  performanceUrl,
  settingsUrl,
  unsubscribeUrl
}: {
  userName: string
  identities: WeeklyIdentity[]
  performanceUrl: string
  settingsUrl: string
  unsubscribeUrl: string
}): EmailContent {
  const shown = identities.filter(identityHasNews)
  const subject = weeklySubject(shown)
  const first = shown[0] ? weeklyLines(shown[0])[0] : null
  const firstName = userName.trim().split(/\s+/)[0] ?? ''
  const greeting = firstName ? `Hi ${firstName}, here` : 'Here'
  const intro = `${greeting} is how your posts did this week, and what ${PRODUCT} learned from them.`

  const sections = shown.map(identity => {
    const rows = weeklyLines(identity)
      .map(
        l =>
          `<tr><td style="padding:0 0 12px;font-size:14px;line-height:22px;color:${MUTED};"><strong style="display:block;color:${INK};font-size:12px;letter-spacing:0.3px;text-transform:uppercase;">${escapeHtml(l.label)}</strong>${escapeHtml(l.text)}</td></tr>`
      )
      .join('')
    return `<h2 style="margin:8px 0 12px;font-size:17px;line-height:24px;font-weight:700;color:${INK};">${escapeHtml(identity.name)}</h2><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows}</table>`
  })
  const footer = `You get this every Monday because you use ${escapeHtml(PRODUCT)}. ${link(settingsUrl, 'Change it in Settings')} or ${link(unsubscribeUrl, 'unsubscribe')}.`
  const html = layout({
    preheader: first ? `${first.label}: ${first.text}` : intro,
    body: [heading('Your week in results'), paragraph(escapeHtml(intro)), ...sections, button(performanceUrl, 'Open Performance')].join('\n'),
    footer
  })
  const text = [
    'Your week in results',
    '',
    intro,
    ...shown.flatMap(identity => ['', identity.name.toUpperCase(), ...weeklyLines(identity).map(l => `${l.label}: ${l.text}`)]),
    '',
    `Open Performance: ${performanceUrl}`,
    '',
    `You get this every Monday because you use ${PRODUCT}. Change it in Settings (${settingsUrl}) or unsubscribe: ${unsubscribeUrl}`,
    '',
    TEXT_FOOTER
  ].join('\n')
  return { subject, html, text }
}
