import { createHmac, timingSafeEqual } from 'node:crypto'
import type { BundleChannel } from '@/db/schema'
import { PlatformApiError } from '../errors'
import type { FetchFn } from '../provider'

/**
 * Bundle.social's REST API, as documented (info.bundle.social/api-reference
 * and its OpenAPI spec, api.bundle.social/swagger-json, checked December
 * 2026). Only these documented endpoints are used:
 *
 *   POST   /api/v1/team/                         {name} → Team
 *   GET    /api/v1/team/?search=&limit=          {items, total}
 *   GET    /api/v1/team/{id}                     Team with socialAccounts
 *   POST   /api/v1/social-account/connect        {type, teamId, redirectUrl, …} → {url}
 *   GET    /api/v1/social-account/by-type        ?type&teamId → SocialAccount
 *   POST   /api/v1/social-account/set-channel    {type, teamId, channelId}
 *   DELETE /api/v1/social-account/disconnect     {type, teamId}
 *   POST   /api/v1/upload/                       multipart {teamId, file} → Upload
 *   POST   /api/v1/upload/from-url               {teamId, url} → Upload
 *   POST   /api/v1/upload/init, PUT url, POST /api/v1/upload/finalize
 *   POST   /api/v1/post/                         {teamId, title, referenceKey, postDate, status, socialAccountTypes, data}
 *   GET    /api/v1/post/{id}
 *   GET    /api/v1/post/reference-key/{key}
 *
 * Every call sends the app's one API key in x-api-key, from the server only.
 * Errors come back as {statusCode, message, type?}. Nothing here logs the
 * key or a request body. No `server-only` import, so tests can run it.
 */

export type BundleContext = {
  /** e.g. https://api.bundle.social */
  baseUrl: string
  apiKey: string
  fetchFn?: FetchFn
  /** For messages: the network the call is for ("LinkedIn"). */
  platformName?: string
}

/** A request that took longer than this is abandoned. */
const TIMEOUT_MS = 30_000
/** Bundle downloads a URL import itself, for up to 60 s. */
const FROM_URL_TIMEOUT_MS = 90_000

const NAME = 'the publishing service'

/** Why a call failed, without anything that may echo a credential. */
function errorOf(body: unknown): { message: string | null; type: string | null } {
  if (!body || typeof body !== 'object') return { message: null, type: null }
  const record = body as Record<string, unknown>
  const raw = record.message ?? record.error
  const message =
    typeof raw === 'string'
      ? raw
      : Array.isArray(raw) && typeof raw[0] === 'string'
        ? raw[0]
        : null
  return {
    message: message ? message.slice(0, 300) : null,
    type: typeof record.type === 'string' ? record.type : null
  }
}

const retryAfterOf = (res: Response): number | undefined => {
  const value = res.headers.get('retry-after')
  if (!value) return undefined
  const seconds = Number(value)
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000)
  const at = Date.parse(value)
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : undefined
}

/**
 * The failure a non-2xx answer (or no answer) means. Unlike Buffer and
 * Postiz, creating a post carries our own referenceKey, which Bundle keeps
 * unique: a create that got no answer is safe to send again (a second one
 * answers 409 and the first is fetched), so an outage is retryable even there.
 */
export function classifyBundleFailure(
  input: { status?: number; message?: string | null; type?: string | null; retryAfterMs?: number },
  name = NAME
): PlatformApiError {
  const { status, message } = input
  const said = message ? `: ${message}` : '.'
  if (input.type === 'RECONNECT_REQUIRED') {
    return new PlatformApiError(
      `The ${name} account needs reconnecting. Reconnect it in Settings → Integrations.`,
      'reauth_required',
      status
    )
  }
  if (status === 401 || status === 403) {
    // The app's own key or team access, never the customer's doing.
    return new PlatformApiError(
      'Publishing is unavailable right now: the publishing service refused the app. Please contact support.',
      'missing_permission',
      status
    )
  }
  if (status === 429) {
    return new PlatformApiError(
      'The publishing service is limiting how many posts can be sent right now.',
      'rate_limited',
      429,
      input.retryAfterMs
    )
  }
  if (status === 404) {
    return new PlatformApiError(
      `The ${name} account could not be found${said} Reconnect it in Settings → Integrations.`,
      'not_connected',
      404
    )
  }
  if (status !== undefined && status >= 400 && status < 500) {
    return new PlatformApiError(`The ${name} post was refused${said}`, 'rejected_by_platform', status)
  }
  return new PlatformApiError(
    `The publishing service could not be reached just now${status ? ` (${status})` : ''}.`,
    'platform_unavailable',
    status
  )
}

const joinUrl = (base: string, path: string) =>
  `${base.replace(/\/+$/, '')}${path.startsWith('/') ? path : `/${path}`}`

/** A non-2xx answer, with the status kept so a caller can treat 404/409 specially. */
export class BundleHttpError extends Error {
  constructor(
    readonly status: number | undefined,
    readonly failure: PlatformApiError,
    /** Bundle's own message, for telling "no such account" from a real refusal. */
    readonly bundleMessage: string | null = null
  ) {
    super(failure.message)
    this.name = 'BundleHttpError'
  }
}

async function call<T>(
  ctx: BundleContext,
  path: string,
  init: {
    method: string
    query?: Record<string, string | number>
    body?: unknown
    form?: FormData
    timeoutMs?: number
  }
): Promise<T> {
  const fetchFn = ctx.fetchFn ?? fetch
  const url = new URL(joinUrl(ctx.baseUrl, path))
  for (const [k, v] of Object.entries(init.query ?? {})) url.searchParams.set(k, String(v))
  const headers: Record<string, string> = { accept: 'application/json', 'x-api-key': ctx.apiKey }
  let body: BodyInit | undefined
  if (init.form) body = init.form
  else if (init.body !== undefined) {
    headers['content-type'] = 'application/json'
    body = JSON.stringify(init.body)
  }
  const name = ctx.platformName ?? NAME
  let res: Response
  try {
    res = await fetchFn(url.toString(), {
      method: init.method,
      headers,
      body,
      signal: AbortSignal.timeout(init.timeoutMs ?? TIMEOUT_MS),
      redirect: 'error'
    })
  } catch {
    throw new BundleHttpError(undefined, classifyBundleFailure({}, name))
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
    const { message, type } = errorOf(parsed)
    throw new BundleHttpError(
      res.status,
      classifyBundleFailure({ status: res.status, message, type, retryAfterMs: retryAfterOf(res) }, name),
      message
    )
  }
  return parsed as T
}

/** Like call(), but a failure is thrown as the PlatformApiError the engine reads. */
async function request<T>(...args: Parameters<typeof call>): Promise<T> {
  try {
    return await call<T>(...args)
  } catch (err) {
    if (err instanceof BundleHttpError) throw err.failure
    throw err
  }
}

/**
 * The team has no account of the type asked about. Bundle documents 404, but
 * answers 400 "Team does not have a Instagram account" (seen live, December
 * 2026), so both are read as "none".
 */
const isNoAccount = (err: BundleHttpError) =>
  err.status === 404 || (err.status === 400 && /does not have an? /i.test(err.bundleMessage ?? ''))

const str = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 ? value : null

// ---------------------------------------------------------------------------
// Teams
// ---------------------------------------------------------------------------

export type BundleTeamInfo = { id: string; name: string }

/** Creates a team (one per identity); not idempotent: the caller holds a lock. */
export async function createTeam(ctx: BundleContext, name: string): Promise<BundleTeamInfo> {
  const body = await request<Record<string, unknown>>(ctx, '/api/v1/team/', {
    method: 'POST',
    body: { name: name.slice(0, 80) }
  })
  const id = str(body?.id)
  if (!id) throw classifyBundleFailure({ status: 502, message: 'No team id in the answer' })
  return { id, name: str(body.name) ?? name }
}

/**
 * The team named exactly `name`, if one exists: how a team created by a
 * request whose answer was lost is found again instead of made twice.
 */
export async function findTeamByName(ctx: BundleContext, name: string): Promise<BundleTeamInfo | null> {
  const body = await request<{ items?: Array<Record<string, unknown>> }>(ctx, '/api/v1/team/', {
    method: 'GET',
    query: { search: name, limit: 50, offset: 0 }
  })
  const match = (body?.items ?? []).find(t => t.name === name && str(t.id) && !t.deletedAt)
  return match ? { id: match.id as string, name } : null
}

/** A connected social account, as the app keeps it. */
export type BundleSocialAccount = {
  id: string
  type: string
  teamId: string
  username: string | null
  displayName: string | null
  avatarUrl: string | null
  /** The selected page/channel/profile; null while one must be chosen. */
  externalId: string | null
  channels: BundleChannel[]
  /** Set when Bundle will remove it unless it is reconnected. */
  deleteOn: Date | null
}

function toAccount(raw: Record<string, unknown>): BundleSocialAccount | null {
  const id = str(raw.id)
  const type = str(raw.type)
  const teamId = str(raw.teamId)
  if (!id || !type || !teamId || raw.deletedAt) return null
  const channels = Array.isArray(raw.channels)
    ? (raw.channels as Array<Record<string, unknown>>)
        .map(c => ({
          id: str(c?.id) ?? '',
          name: str(c?.name),
          username: str(c?.username),
          avatarUrl: str(c?.avatarUrl)
        }))
        .filter(c => c.id)
    : []
  const deleteOn = str(raw.deleteOn)
  return {
    id,
    type,
    teamId,
    username: str(raw.username),
    displayName: str(raw.displayName) ?? str(raw.userDisplayName),
    avatarUrl: str(raw.avatarUrl),
    externalId: str(raw.externalId),
    channels,
    deleteOn: deleteOn && Number.isFinite(Date.parse(deleteOn)) ? new Date(deleteOn) : null
  }
}

/** The team's connected social accounts. Throws when the team is not the app's (404). */
export async function getTeamAccounts(ctx: BundleContext, teamId: string): Promise<BundleSocialAccount[]> {
  const body = await request<{ id?: string; socialAccounts?: Array<Record<string, unknown>> }>(
    ctx,
    `/api/v1/team/${encodeURIComponent(teamId)}`,
    { method: 'GET' }
  )
  return (body?.socialAccounts ?? [])
    .map(toAccount)
    // Only this team's: never trust a mixed answer.
    .filter((a): a is BundleSocialAccount => a !== null && a.teamId === teamId)
}

// ---------------------------------------------------------------------------
// Social accounts
// ---------------------------------------------------------------------------

/** The platform's sign-in page for connecting `type` to the team. */
export async function createConnectUrl(
  ctx: BundleContext,
  input: { type: string; teamId: string; redirectUrl: string; extras?: Record<string, unknown> }
): Promise<string> {
  const body = await request<{ url?: string }>(ctx, '/api/v1/social-account/connect', {
    method: 'POST',
    body: { ...input.extras, type: input.type, teamId: input.teamId, redirectUrl: input.redirectUrl }
  })
  const url = str(body?.url)
  if (!url || !/^https:\/\//i.test(url)) {
    throw classifyBundleFailure({ status: 502, message: 'No sign-in link in the answer' })
  }
  return url
}

/** The team's account of `type`, or null when it has none (404). */
export async function getAccountByType(
  ctx: BundleContext,
  type: string,
  teamId: string
): Promise<BundleSocialAccount | null> {
  try {
    const raw = await call<Record<string, unknown>>(ctx, '/api/v1/social-account/by-type', {
      method: 'GET',
      query: { type, teamId }
    })
    const account = raw ? toAccount(raw) : null
    return account && account.teamId === teamId && account.type === type ? account : null
  } catch (err) {
    if (err instanceof BundleHttpError) {
      if (isNoAccount(err)) return null
      throw err.failure
    }
    throw err
  }
}

/** Picks the page, channel or profile the team's `type` account publishes as. */
export async function setChannel(
  ctx: BundleContext,
  input: { type: string; teamId: string; channelId: string }
): Promise<BundleSocialAccount | null> {
  const raw = await request<Record<string, unknown>>(ctx, '/api/v1/social-account/set-channel', {
    method: 'POST',
    body: input
  })
  return raw ? toAccount(raw) : null
}

/** Removes the team's `type` account from Bundle. Already gone (404) counts as done. */
export async function disconnectAccount(ctx: BundleContext, type: string, teamId: string): Promise<void> {
  try {
    await call(ctx, '/api/v1/social-account/disconnect', { method: 'DELETE', body: { type, teamId } })
  } catch (err) {
    if (err instanceof BundleHttpError) {
      if (isNoAccount(err)) return
      throw err.failure
    }
    throw err
  }
}

// ---------------------------------------------------------------------------
// Uploads
// ---------------------------------------------------------------------------

export type BundleUpload = { id: string; url: string | null }

const toUpload = (raw: Record<string, unknown> | null): BundleUpload => {
  const id = str(raw?.id)
  if (!id) throw classifyBundleFailure({ status: 502, message: 'No upload id in the answer' })
  return { id, url: str(raw?.url) }
}

/** Simple upload (multipart, up to 90 MB): images and small clips. */
export async function uploadFile(
  ctx: BundleContext,
  teamId: string,
  file: { bytes: Buffer; mediaType: string; name: string }
): Promise<BundleUpload> {
  const form = new FormData()
  form.set('teamId', teamId)
  form.set('file', new Blob([new Uint8Array(file.bytes)], { type: file.mediaType }), file.name)
  return toUpload(await request(ctx, '/api/v1/upload/', { method: 'POST', form }))
}

/** Bundle fetches a public HTTPS URL itself (up to 1 GB, 60 s). */
export async function uploadFromUrl(ctx: BundleContext, teamId: string, url: string): Promise<BundleUpload> {
  return toUpload(
    await request(ctx, '/api/v1/upload/from-url', {
      method: 'POST',
      body: { teamId, url },
      timeoutMs: FROM_URL_TIMEOUT_MS
    })
  )
}

/** Direct upload (init, one PUT of the bytes, finalize), for files over 90 MB. */
export async function uploadLarge(
  ctx: BundleContext,
  teamId: string,
  file: { bytes: Buffer; mediaType: string; name: string }
): Promise<BundleUpload> {
  const init = await request<{ url?: string; path?: string }>(ctx, '/api/v1/upload/init', {
    method: 'POST',
    body: { teamId, fileName: file.name, mimeType: file.mediaType, fileSize: file.bytes.length }
  })
  const putUrl = str(init?.url)
  const path = str(init?.path)
  if (!putUrl || !path || !/^https:\/\//i.test(putUrl)) {
    throw classifyBundleFailure({ status: 502, message: 'No upload link in the answer' })
  }
  let put: Response
  try {
    put = await (ctx.fetchFn ?? fetch)(putUrl, {
      method: 'PUT',
      body: new Uint8Array(file.bytes),
      headers: { 'content-type': file.mediaType },
      signal: AbortSignal.timeout(5 * 60_000),
      redirect: 'error'
    })
  } catch {
    throw classifyBundleFailure({})
  }
  if (!put.ok) throw classifyBundleFailure({ status: put.status >= 500 ? put.status : 502 })
  return toUpload(await request(ctx, '/api/v1/upload/finalize', { method: 'POST', body: { teamId, path } }))
}

// ---------------------------------------------------------------------------
// Posts
// ---------------------------------------------------------------------------

/** Bundle's Post.status values. */
export type BundlePostStatus =
  | 'DRAFT'
  | 'SCHEDULED'
  | 'POSTED'
  | 'ERROR'
  | 'DELETED'
  | 'PROCESSING'
  | 'REVIEW'
  | 'RETRYING'

export type BundlePostState = {
  id: string
  teamId: string | null
  status: BundlePostStatus | string
  postedDate: Date | null
  /** Per platform type: the published post's id and link. */
  external: Record<string, { id: string | null; permalink: string | null }>
  /** Per platform type: why it failed, safe to show (userFacingMessage), and its code. */
  errors: Record<string, { message: string | null; code: string | null }>
  error: string | null
}

export function toPostState(raw: Record<string, unknown> | null): BundlePostState | null {
  const id = str(raw?.id)
  if (!raw || !id) return null
  const external: BundlePostState['external'] = {}
  for (const [type, value] of Object.entries((raw.externalData as Record<string, unknown>) ?? {})) {
    if (value && typeof value === 'object') {
      const v = value as Record<string, unknown>
      external[type] = { id: str(v.id), permalink: str(v.permalink) }
    }
  }
  const errors: BundlePostState['errors'] = {}
  for (const [type, value] of Object.entries((raw.errorsVerbose as Record<string, unknown>) ?? {})) {
    if (value && typeof value === 'object') {
      const v = value as Record<string, unknown>
      errors[type] = {
        message: (str(v.userFacingMessage) ?? str(v.errorMessage))?.slice(0, 300) ?? null,
        code: str(v.code)
      }
    }
  }
  for (const [type, value] of Object.entries((raw.errors as Record<string, unknown>) ?? {})) {
    if (!errors[type] && typeof value === 'string' && value) {
      errors[type] = { message: value.slice(0, 300), code: null }
    }
  }
  const posted = str(raw.postedDate)
  return {
    id,
    teamId: str(raw.teamId),
    status: str(raw.status) ?? 'PROCESSING',
    postedDate: posted && Number.isFinite(Date.parse(posted)) ? new Date(posted) : null,
    external,
    errors,
    error: str(raw.error)?.slice(0, 300) ?? null
  }
}

export type BundleCreatePost = {
  teamId: string
  title: string
  /** Our own id for it, unique in Bundle's organization: the idempotency key. */
  referenceKey: string
  postDate: string
  socialAccountTypes: string[]
  data: Record<string, Record<string, unknown>>
  firstComment?: Record<string, string>
}

/**
 * Creates (and, with postDate now, publishes) one post. A post with this
 * referenceKey already made by an earlier attempt (409) is fetched and
 * returned instead, so sending again never posts twice.
 */
export async function createPost(ctx: BundleContext, post: BundleCreatePost): Promise<BundlePostState> {
  try {
    const raw = await call<Record<string, unknown>>(ctx, '/api/v1/post/', {
      method: 'POST',
      body: { ...post, status: 'SCHEDULED' }
    })
    const state = toPostState(raw)
    if (state) return state
  } catch (err) {
    if (!(err instanceof BundleHttpError)) throw err
    if (err.status !== 409 && err.failure.code !== 'platform_unavailable') throw err.failure
    // 409: made by an earlier attempt. No answer or a 5xx: it may have been
    // made; if so it is found by its key, and if not, trying again is safe.
    const existing = await getPostByReferenceKey(ctx, post.referenceKey)
    if (existing) return existing
    throw err.failure
  }
  // A 2xx without an id: look it up by its key rather than guess.
  const existing = await getPostByReferenceKey(ctx, post.referenceKey)
  if (existing) return existing
  throw classifyBundleFailure({ status: 502, message: 'No post id in the answer' })
}

export async function getPost(ctx: BundleContext, id: string): Promise<BundlePostState | null> {
  try {
    return toPostState(await call(ctx, `/api/v1/post/${encodeURIComponent(id)}`, { method: 'GET' }))
  } catch (err) {
    if (err instanceof BundleHttpError) {
      if (err.status === 404) return null
      throw err.failure
    }
    throw err
  }
}

export async function getPostByReferenceKey(
  ctx: BundleContext,
  referenceKey: string
): Promise<BundlePostState | null> {
  try {
    return toPostState(
      await call(ctx, `/api/v1/post/reference-key/${encodeURIComponent(referenceKey)}`, { method: 'GET' })
    )
  } catch (err) {
    if (err instanceof BundleHttpError) {
      if (err.status === 404) return null
      throw err.failure
    }
    throw err
  }
}

// ---------------------------------------------------------------------------
// Webhooks
// ---------------------------------------------------------------------------

/**
 * Whether `signature` (the x-signature header) is the hex HMAC-SHA256 of the
 * raw body with the webhook's signing secret, as Bundle's own SDK checks it
 * (bundlesocial 2.78.1, webhooks.constructEvent), compared in constant time.
 */
export function verifyWebhookSignature(
  rawBody: string,
  signature: string | null | undefined,
  secret: string
): boolean {
  if (!signature || !/^[0-9a-f]{64}$/i.test(signature.trim())) return false
  const expected = createHmac('sha256', secret).update(rawBody).digest()
  const given = Buffer.from(signature.trim(), 'hex')
  return given.length === expected.length && timingSafeEqual(given, expected)
}
