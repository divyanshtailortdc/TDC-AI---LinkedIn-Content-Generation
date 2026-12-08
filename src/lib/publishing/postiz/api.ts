import { createHmac } from 'node:crypto'
import { PlatformApiError } from '../errors'
import type { FetchFn } from '../provider'

/**
 * Self-hosted Postiz's HTTP API, as verified against its source
 * (gitroomhq/postiz-app v2.26.2, docs/POSTIZ.md):
 *
 *   POST /enterprise/create-user      {params: JWT(JWT_SECRET)} → {id, apiKey}
 *                                     (undocumented; creates one organization)
 *   GET  /public/v1/integrations      the organization's channels
 *   POST /public/v1/integrations/connect {integration, redirectUrl} → {url}
 *   DELETE /public/v1/integrations/:id   soft-deletes a channel
 *   POST /public/v1/upload            multipart `file` → {id, path, …}
 *   POST /public/v1/upload-from-url   {url} → {id, path, …}
 *   POST /public/v1/posts             {type, date, shortLink, tags, posts} → [{postId, integration}]
 *   GET  /public/v1/posts?startDate&endDate → {posts: [{id, state, releaseURL, error, …}]}
 *
 * Every public call sends the organization's API key, bare, in
 * Authorization. Errors come back as {msg} (or Nest's {message}). Nothing
 * here logs a key, a token or a request body. No `server-only` import, so
 * tests can run it.
 */

export type PostizContext = {
  /** Postiz's backend, e.g. https://postiz.example.com/api. */
  baseUrl: string
  /** The organization's API key (decrypted). */
  apiKey: string
  fetchFn?: FetchFn
  /** For messages: the network the call is for ("LinkedIn"), else "Postiz". */
  platformName?: string
}

/** A request that took longer than this is abandoned. */
const TIMEOUT_MS = 30_000

/** Why a call failed, without the body that may echo a credential. */
function errorMessageOf(body: unknown): string | null {
  if (!body || typeof body !== 'object') return null
  const record = body as Record<string, unknown>
  const msg = record.msg ?? record.message ?? record.error
  if (typeof msg === 'string') return msg.slice(0, 300)
  if (Array.isArray(msg) && typeof msg[0] === 'string') return msg[0].slice(0, 300)
  return null
}

const joinUrl = (base: string, path: string) =>
  `${base.replace(/\/+$/, '')}${path.startsWith('/') ? path : `/${path}`}`

/**
 * The failure a non-2xx answer (or no answer) means. `create` marks the one
 * call that may have published something (POST /posts): there, anything but
 * a clear refusal is an unknown outcome and never retried, because Postiz has
 * no idempotency key and a second request would post twice.
 */
export function classifyPostizFailure(
  input: { status?: number; message?: string | null; retryAfterMs?: number; network?: boolean },
  options: { create: boolean; name: string }
): PlatformApiError {
  const { status, message } = input
  const name = options.name
  const said = message ? `: ${message}` : '.'
  if (status === 401) {
    return new PlatformApiError(
      'Postiz no longer accepts this connection. Reconnect Postiz in Settings.',
      'reauth_required',
      401
    )
  }
  if (status === 403) {
    return new PlatformApiError(
      `Postiz refused the request${said}`,
      'missing_permission',
      403
    )
  }
  if (status === 429) {
    // Postiz's throttler answers before the post is made: safe to retry.
    return new PlatformApiError(
      'Postiz is limiting how many posts can be sent right now.',
      'rate_limited',
      429,
      input.retryAfterMs
    )
  }
  if (status === 404) {
    return new PlatformApiError(
      `Postiz could not find the ${name} account${said} Sync your Postiz accounts in Settings and pick it again.`,
      'not_connected',
      404
    )
  }
  if (status !== undefined && status >= 400 && status < 500) {
    // Validation (the post, its settings, its media): nothing was made.
    return new PlatformApiError(
      `Postiz refused the ${name} post${said}`,
      'rejected_by_platform',
      status
    )
  }
  if (options.create) {
    return new PlatformApiError(
      `The post was sent to Postiz, but no answer came back${status ? ` (${status})` : ''}. Check your ${name} profile before trying again.`,
      'unknown_outcome',
      status
    )
  }
  return new PlatformApiError(
    `Postiz could not be reached just now${status ? ` (${status})` : ''}.`,
    'platform_unavailable',
    status
  )
}

const retryAfterOf = (res: Response): number | undefined => {
  const value = res.headers.get('retry-after')
  if (!value) return undefined
  const seconds = Number(value)
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000)
  const at = Date.parse(value)
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : undefined
}

async function request<T>(
  ctx: Pick<PostizContext, 'baseUrl' | 'fetchFn' | 'platformName'> & { apiKey?: string },
  path: string,
  init: { method: string; body?: unknown; form?: FormData; create?: boolean }
): Promise<T> {
  const fetchFn = ctx.fetchFn ?? fetch
  const headers: Record<string, string> = { accept: 'application/json' }
  if (ctx.apiKey) headers.authorization = ctx.apiKey
  let body: BodyInit | undefined
  if (init.form) body = init.form
  else if (init.body !== undefined) {
    headers['content-type'] = 'application/json'
    body = JSON.stringify(init.body)
  }
  const name = ctx.platformName ?? 'Postiz'
  let res: Response
  try {
    res = await fetchFn(joinUrl(ctx.baseUrl, path), {
      method: init.method,
      headers,
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: 'error'
    })
  } catch {
    // A timeout or a dropped connection: the request may have arrived.
    throw classifyPostizFailure({ network: true }, { create: Boolean(init.create), name })
  }
  const text = await res.text().catch(() => '')
  let parsed: unknown = null
  if (text) {
    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = null
    }
  }
  if (!res.ok) {
    throw classifyPostizFailure(
      { status: res.status, message: errorMessageOf(parsed), retryAfterMs: retryAfterOf(res) },
      { create: Boolean(init.create), name }
    )
  }
  return parsed as T
}

// ---------------------------------------------------------------------------
// Provisioning: one organization per user (undocumented enterprise route)
// ---------------------------------------------------------------------------

const b64url = (value: string | Buffer) => Buffer.from(value).toString('base64url')

/** An HS256 JWT, as Postiz's jsonwebtoken.verify(token, JWT_SECRET) accepts. */
export function signPostizJwt(payload: Record<string, unknown>, secret: string, now = Date.now()) {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
  const body = b64url(JSON.stringify({ ...payload, iat: Math.floor(now / 1000) }))
  const mac = createHmac('sha256', secret).update(`${header}.${body}`).digest('base64url')
  return `${header}.${body}.${mac}`
}

export type ProvisionedOrganization = { id: string; apiKey: string }

/**
 * Creates a Postiz organization for one user and returns its id and API key.
 * `externalId` is our user id; nothing else about the user is sent (Postiz
 * makes up a placeholder email). Postiz answers 2xx even when it refuses
 * ({success:false} or {create:false}), so the body is checked. Not
 * idempotent: the caller holds a lock and stores the result at once.
 */
export async function provisionOrganization(
  config: { baseUrl: string; jwtSecret: string; fetchFn?: FetchFn },
  externalId: string,
  now = Date.now()
): Promise<ProvisionedOrganization> {
  const params = signPostizJwt(
    { id: externalId, name: 'TDC', saasName: 'tdc' },
    config.jwtSecret,
    now
  )
  const result = await request<Record<string, unknown> | null>(
    { baseUrl: config.baseUrl, fetchFn: config.fetchFn },
    '/enterprise/create-user',
    { method: 'POST', body: { params } }
  )
  const id = result?.id
  const apiKey = result?.apiKey
  if (typeof id !== 'string' || typeof apiKey !== 'string' || !id || !apiKey) {
    throw new PlatformApiError(
      'Postiz did not create the workspace. Check POSTIZ_JWT_SECRET matches the Postiz server.',
      'rejected_by_platform'
    )
  }
  return { id, apiKey }
}

// ---------------------------------------------------------------------------
// Channels ("integrations")
// ---------------------------------------------------------------------------

export type PostizIntegration = {
  id: string
  name: string
  /** Postiz's provider identifier: linkedin, linkedin-page, x, … */
  identifier: string
  picture: string | null
  disabled: boolean
  /** The account's handle on the network, when Postiz keeps one. */
  profile: string | null
}

export async function listIntegrations(ctx: PostizContext): Promise<PostizIntegration[]> {
  const rows = await request<unknown>(ctx, '/public/v1/integrations', { method: 'GET' })
  if (!Array.isArray(rows)) {
    throw new PlatformApiError('Postiz answered the channel list in an unexpected shape.', 'platform_unavailable')
  }
  return rows
    .filter((r): r is Record<string, unknown> => Boolean(r) && typeof r === 'object')
    .filter(r => typeof r.id === 'string' && typeof r.identifier === 'string')
    .map(r => ({
      id: r.id as string,
      name: typeof r.name === 'string' && r.name ? r.name : (r.identifier as string),
      identifier: r.identifier as string,
      picture: typeof r.picture === 'string' && r.picture ? r.picture : null,
      disabled: r.disabled === true,
      profile: typeof r.profile === 'string' && r.profile ? r.profile : null
    }))
}

/** A one-hour link to Postiz's page that connects one network's account, then returns to `redirectUrl`. */
export async function createConnectLink(
  ctx: PostizContext,
  input: { integration: string; redirectUrl: string }
): Promise<string> {
  const result = await request<{ url?: unknown }>(ctx, '/public/v1/integrations/connect', {
    method: 'POST',
    body: { integration: input.integration, redirectUrl: input.redirectUrl }
  })
  if (typeof result?.url !== 'string' || !/^https?:\/\//.test(result.url)) {
    throw new PlatformApiError('Postiz did not return a connect link.', 'platform_unavailable')
  }
  return result.url
}

/** Removes a channel from the organization (Postiz soft-deletes it; reconnecting revives the same id). */
export async function deleteIntegration(ctx: PostizContext, integrationId: string): Promise<void> {
  await request(ctx, `/public/v1/integrations/${encodeURIComponent(integrationId)}`, {
    method: 'DELETE'
  })
}

// ---------------------------------------------------------------------------
// Media
// ---------------------------------------------------------------------------

export type PostizMedia = { id: string; path: string }

const toMedia = (value: unknown): PostizMedia => {
  const record = (value ?? {}) as Record<string, unknown>
  if (typeof record.id !== 'string' || typeof record.path !== 'string') {
    throw new PlatformApiError('Postiz did not accept the media file.', 'platform_unavailable')
  }
  return { id: record.id, path: record.path }
}

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'video/mp4': 'mp4'
}

/** Uploads bytes we hold (an image, a slide). Publishes nothing. */
export async function uploadFile(
  ctx: PostizContext,
  file: { bytes: Buffer; mediaType: string; name: string }
): Promise<PostizMedia> {
  const form = new FormData()
  const ext = EXTENSIONS[file.mediaType] ?? 'bin'
  form.append(
    'file',
    new Blob([new Uint8Array(file.bytes)], { type: file.mediaType }),
    `${file.name}.${ext}`
  )
  return toMedia(await request(ctx, '/public/v1/upload', { method: 'POST', form }))
}

/** Has Postiz download a file from a public link (a video). Publishes nothing. */
export async function uploadFromUrl(
  ctx: PostizContext,
  url: string
): Promise<PostizMedia & { status: string | null }> {
  const result = await request<Record<string, unknown>>(ctx, '/public/v1/upload-from-url', {
    method: 'POST',
    body: { url }
  })
  return { ...toMedia(result), status: typeof result?.status === 'string' ? result.status : null }
}

const MEDIA_WAIT_MS = 60_000
const MEDIA_CHECK_DELAY_MS = 3000

/**
 * Waits while Postiz is still processing an upload (a video it normalizes),
 * via GET /media/:id/status. Still processing after a minute, or failed:
 * nothing was posted, so the attempt fails as retryable.
 */
export async function waitForMedia(
  ctx: PostizContext,
  media: PostizMedia & { status: string | null },
  waitMs = MEDIA_WAIT_MS
): Promise<PostizMedia> {
  let current: PostizMedia & { status: string | null } = media
  const deadline = Date.now() + waitMs
  while (current.status && current.status !== 'ready') {
    if (current.status === 'failed') {
      throw new PlatformApiError('Postiz could not process the video.', 'rejected_by_platform')
    }
    if (Date.now() >= deadline) {
      throw new PlatformApiError('Postiz is still processing the video.', 'platform_unavailable')
    }
    await new Promise(resolve => setTimeout(resolve, MEDIA_CHECK_DELAY_MS))
    const result = await request<Record<string, unknown>>(
      ctx,
      `/public/v1/media/${encodeURIComponent(media.id)}/status`,
      { method: 'GET' }
    )
    current = {
      ...toMedia({ id: media.id, path: result?.path ?? current.path }),
      status: typeof result?.status === 'string' ? result.status : 'ready'
    }
  }
  return { id: current.id, path: current.path }
}

// ---------------------------------------------------------------------------
// Posts
// ---------------------------------------------------------------------------

export type PostizPostInput = {
  integrationId: string
  /** The post, then its thread replies or comments, as Postiz's HTML. */
  values: Array<{ content: string; image: PostizMedia[] }>
  settings: Record<string, unknown>
}

/**
 * Creates the post, to go out now. NOT idempotent: a lost answer must never
 * be retried (classifyPostizFailure makes it unknown_outcome).
 */
export async function createPostNow(
  ctx: PostizContext,
  post: PostizPostInput,
  now = new Date()
): Promise<string> {
  const result = await request<unknown>(ctx, '/public/v1/posts', {
    method: 'POST',
    create: true,
    body: {
      type: 'now',
      // Required by the DTO; Postiz uses its own clock for type "now".
      date: now.toISOString(),
      shortLink: false,
      tags: [],
      posts: [
        {
          integration: { id: post.integrationId },
          value: post.values.map(v => ({ content: v.content, image: v.image })),
          settings: post.settings
        }
      ]
    }
  })
  const first = Array.isArray(result) ? (result[0] as Record<string, unknown> | undefined) : undefined
  const postId = first?.postId
  if (typeof postId !== 'string' || !postId) {
    // It answered 2xx: the post was created, but we cannot follow it.
    throw new PlatformApiError(
      'Postiz took the post but did not say which it is. Check your profile before trying again.',
      'unknown_outcome'
    )
  }
  return postId
}

export type PostizPostState = {
  id: string
  state: 'QUEUE' | 'PUBLISHED' | 'ERROR' | 'DRAFT' | string
  releaseURL: string | null
  error: string | null
  publishDate: Date | null
}

/** How far around now the post list is read to find one post (Postiz has no GET /posts/:id). */
const LOOKUP_BEFORE_MS = 14 * 24 * 60 * 60_000
const LOOKUP_AFTER_MS = 2 * 24 * 60 * 60_000

/** One post as Postiz has it now; null when it is not in the window (deleted in Postiz, say). */
export async function findPost(
  ctx: PostizContext,
  postId: string,
  now = new Date()
): Promise<PostizPostState | null> {
  const query = new URLSearchParams({
    startDate: new Date(now.getTime() - LOOKUP_BEFORE_MS).toISOString(),
    endDate: new Date(now.getTime() + LOOKUP_AFTER_MS).toISOString()
  })
  const result = await request<{ posts?: unknown }>(ctx, `/public/v1/posts?${query}`, {
    method: 'GET'
  })
  const posts = Array.isArray(result?.posts) ? result.posts : []
  const row = posts.find(
    (p): p is Record<string, unknown> =>
      Boolean(p) && typeof p === 'object' && (p as Record<string, unknown>).id === postId
  )
  if (!row) return null
  const date = typeof row.publishDate === 'string' ? new Date(row.publishDate) : null
  return {
    id: postId,
    state: typeof row.state === 'string' ? row.state : 'QUEUE',
    releaseURL: typeof row.releaseURL === 'string' && row.releaseURL ? row.releaseURL : null,
    error: typeof row.error === 'string' && row.error ? row.error.slice(0, 300) : null,
    publishDate: date && Number.isFinite(date.getTime()) ? date : null
  }
}
