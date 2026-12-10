import { db } from '@/db'
import { verifyWebhookSignature } from '@/lib/publishing/bundle/api'
import { handleBundleWebhook } from '@/lib/publishing/bundle/webhook'
import { bundleConfig, bundleWebhookSecret, publishDeps } from '@/lib/publishing/config'
import { NextResponse } from 'next/server'

/**
 * Bundle.social's webhook endpoint (docs/BUNDLE_SOCIAL.md), registered once
 * in Bundle's dashboard for the app's organization. No session: what makes
 * a delivery trusted is its x-signature, checked against
 * BUNDLE_SOCIAL_WEBHOOK_SECRET over the exact bytes received. Unsigned or
 * wrongly signed deliveries are refused before anything is read from them.
 *
 * Answers 200 for handled, duplicate and unknown events (so Bundle stops
 * delivering them) and 500 when handling failed (so Bundle tries again).
 */

/** Bundle's payloads are small post and account objects; anything bigger is refused unread. */
const MAX_BODY_BYTES = 1024 * 1024

export async function POST(request: Request) {
  const config = bundleConfig()
  const secret = bundleWebhookSecret()
  const deps = publishDeps()
  if (!config || !secret || !deps) {
    return NextResponse.json({ error: 'Not configured' }, { status: 404 })
  }
  const length = Number(request.headers.get('content-length') ?? 0)
  if (length > MAX_BODY_BYTES) return NextResponse.json({ error: 'Too large' }, { status: 413 })
  const rawBody = await request.text()
  if (Buffer.byteLength(rawBody) > MAX_BODY_BYTES) {
    return NextResponse.json({ error: 'Too large' }, { status: 413 })
  }
  const signature = request.headers.get('x-signature')
  if (!verifyWebhookSignature(rawBody, signature, secret)) {
    console.warn('Bundle.social webhook refused: bad or missing signature.')
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
  }
  try {
    const outcome = await handleBundleWebhook(
      db,
      { bundle: { config }, publish: deps, secret },
      { rawBody, signature }
    )
    if (outcome.status === 'invalid_signature') {
      return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
    }
    if (outcome.status === 'invalid_payload') {
      return NextResponse.json({ error: 'Invalid payload' }, { status: 400 })
    }
    return NextResponse.json({ ok: true, status: outcome.status })
  } catch (err) {
    console.error(
      'Bundle.social webhook could not be handled:',
      err instanceof Error ? err.message : 'unknown error'
    )
    return NextResponse.json({ error: 'Not handled' }, { status: 500 })
  }
}
