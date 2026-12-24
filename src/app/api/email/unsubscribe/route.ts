import { unsubscribeWeekly } from '@/lib/performance/weekly-digest'
import { EMAIL_SETTINGS_PATH } from '@/lib/settings-path'

/**
 * The weekly results email's unsubscribe link. Opening it shows a button
 * (mail scanners open links, and must not unsubscribe anyone); the button,
 * and a mail client's one-click unsubscribe (RFC 8058, List-Unsubscribe-Post),
 * POST here and turn the email off at once. No sign-in: the link's token is
 * the key, and it can only turn the email off.
 */

const page = (title: string, body: string) =>
  new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title>
<style>body{margin:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;background:#f4f4f5;color:#09090b}main{max-width:440px;margin:15vh auto;padding:32px;background:#fff;border:1px solid #e4e4e7;border-radius:16px}h1{font-size:20px;margin:0 0 12px}p{color:#52525b;line-height:1.55;margin:0 0 20px}button{font:inherit;font-weight:600;background:#09090b;color:#fff;border:0;border-radius:10px;padding:10px 18px;cursor:pointer}a{color:#138a9e}@media (prefers-color-scheme:dark){body{background:#09090b;color:#fafafa}main{background:#18181b;border-color:#27272a}p{color:#a1a1aa}button{background:#fafafa;color:#09090b}}</style></head><body><main>${body}</main></body></html>`,
    { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } }
  )

const escape = (value: string) => value.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)

export function GET(request: Request) {
  const token = new URL(request.url).searchParams.get('token') ?? ''
  return page(
    'Unsubscribe',
    `<h1>Stop the weekly results email?</h1><p>You will no longer get the Monday email about how your posts did. You can turn it back on in Settings.</p><form method="post"><input type="hidden" name="token" value="${escape(token)}"><button type="submit">Unsubscribe</button></form>`
  )
}

export async function POST(request: Request) {
  const url = new URL(request.url)
  let token = url.searchParams.get('token') ?? ''
  if (!token) {
    const form = await request.formData().catch(() => null)
    const value = form?.get('token')
    token = typeof value === 'string' ? value : ''
  }
  const done = await unsubscribeWeekly(token)
  return done
    ? page(
        'Unsubscribed',
        `<h1>You are unsubscribed</h1><p>The weekly results email is off. Turn it back on any time in <a href="${EMAIL_SETTINGS_PATH}">Settings → Email</a>.</p>`
      )
    : page('Link not recognised', '<h1>This link is not recognised</h1><p>It may be from an old email. Turn the weekly email off in Settings → Email instead.</p>')
}
