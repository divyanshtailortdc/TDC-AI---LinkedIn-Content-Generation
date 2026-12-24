/**
 * Google's side of Search Console: the consent screen (read-only search
 * data, offline so a refresh token comes back), exchanging the code,
 * refreshing access, the properties an account can read, and search
 * analytics. `fetch` is passed in so tests answer for Google. No
 * `server-only` import, so tests can run it; only the server calls it.
 */

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const API_URL = 'https://www.googleapis.com/webmasters/v3'

/** Read-only: search data and the list of properties, nothing else. */
export const SEARCH_CONSOLE_SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly'

export type GoogleOAuth = { clientId: string; clientSecret: string; redirectUri: string }

type Fetch = typeof fetch

/** auth: connect again; permission: the account cannot read that property; rate_limited: later. */
export type SearchConsoleErrorKind = 'auth' | 'permission' | 'rate_limited' | 'failed'

export class SearchConsoleError extends Error {
  override name = 'SearchConsoleError'
  constructor(
    message: string,
    readonly kind: SearchConsoleErrorKind
  ) {
    super(message)
  }
}

export function authorizationUrl(oauth: GoogleOAuth, state: string, codeChallenge: string): string {
  const params = new URLSearchParams({
    client_id: oauth.clientId,
    redirect_uri: oauth.redirectUri,
    response_type: 'code',
    scope: `openid email ${SEARCH_CONSOLE_SCOPE}`,
    // A refresh token, so results are read daily without the user.
    access_type: 'offline',
    prompt: 'consent select_account',
    include_granted_scopes: 'true',
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256'
  })
  return `${AUTH_URL}?${params}`
}

/** The email in a Google ID token, read without checking its signature: it came straight from Google's token endpoint. */
function emailOf(idToken: unknown): string | null {
  if (typeof idToken !== 'string') return null
  try {
    const payload = JSON.parse(Buffer.from(idToken.split('.')[1] ?? '', 'base64url').toString('utf8'))
    return typeof payload?.email === 'string' ? payload.email : null
  } catch {
    return null
  }
}

async function tokenRequest(body: Record<string, string>, fetchImpl: Fetch) {
  const res = await fetchImpl(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body),
    signal: AbortSignal.timeout(15_000)
  })
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (!res.ok) {
    // invalid_grant: the refresh token was revoked or expired.
    const kind: SearchConsoleErrorKind = json.error === 'invalid_grant' ? 'auth' : 'failed'
    throw new SearchConsoleError(
      kind === 'auth' ? 'Google no longer accepts this connection. Connect Search Console again.' : `Google refused the request (${res.status}).`,
      kind
    )
  }
  return json
}

export async function exchangeCode(
  oauth: GoogleOAuth,
  code: string,
  codeVerifier: string,
  fetchImpl: Fetch = fetch
): Promise<{ refreshToken: string; accessToken: string; expiresAt: number; email: string | null }> {
  const json = await tokenRequest(
    {
      code,
      code_verifier: codeVerifier,
      client_id: oauth.clientId,
      client_secret: oauth.clientSecret,
      redirect_uri: oauth.redirectUri,
      grant_type: 'authorization_code'
    },
    fetchImpl
  )
  const scopes = typeof json.scope === 'string' ? json.scope.split(/\s+/) : []
  if (!scopes.includes(SEARCH_CONSOLE_SCOPE)) {
    throw new SearchConsoleError('Search Console access was not granted. Connect again and allow it.', 'permission')
  }
  if (typeof json.refresh_token !== 'string' || typeof json.access_token !== 'string') {
    throw new SearchConsoleError('Google did not return a lasting connection. Connect again.', 'auth')
  }
  return {
    refreshToken: json.refresh_token,
    accessToken: json.access_token,
    expiresAt: Date.now() + Number(json.expires_in ?? 3600) * 1000,
    email: emailOf(json.id_token)
  }
}

export async function refreshAccess(
  oauth: GoogleOAuth,
  refreshToken: string,
  fetchImpl: Fetch = fetch
): Promise<{ accessToken: string; expiresAt: number }> {
  const json = await tokenRequest(
    {
      refresh_token: refreshToken,
      client_id: oauth.clientId,
      client_secret: oauth.clientSecret,
      grant_type: 'refresh_token'
    },
    fetchImpl
  )
  if (typeof json.access_token !== 'string') throw new SearchConsoleError('Google returned no access token.', 'failed')
  return { accessToken: json.access_token, expiresAt: Date.now() + Number(json.expires_in ?? 3600) * 1000 }
}

async function api<T>(accessToken: string, path: string, init: RequestInit, fetchImpl: Fetch): Promise<T> {
  const res = await fetchImpl(`${API_URL}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json', ...init.headers },
    signal: AbortSignal.timeout(30_000)
  })
  if (res.ok) return (await res.json()) as T
  if (res.status === 401) throw new SearchConsoleError('Google no longer accepts this connection. Connect Search Console again.', 'auth')
  if (res.status === 403) throw new SearchConsoleError('This Google account cannot read that Search Console property.', 'permission')
  if (res.status === 429) throw new SearchConsoleError('Google asked to slow down. Results are read again later.', 'rate_limited')
  throw new SearchConsoleError(`Search Console answered ${res.status}.`, 'failed')
}

/** The properties the account can read: "sc-domain:example.com" or "https://www.example.com/". */
export async function listSites(accessToken: string, fetchImpl: Fetch = fetch): Promise<string[]> {
  const json = await api<{ siteEntry?: Array<{ siteUrl: string; permissionLevel: string }> }>(
    accessToken,
    '/sites',
    { method: 'GET' },
    fetchImpl
  )
  return (json.siteEntry ?? [])
    .filter(s => s.permissionLevel !== 'siteUnverifiedUser')
    .map(s => s.siteUrl)
    .sort()
}

export type AnalyticsRow = { keys: string[]; clicks: number; impressions: number; ctr: number; position: number }

export async function searchAnalytics(
  accessToken: string,
  siteUrl: string,
  body: {
    startDate: string
    endDate: string
    dimensions: Array<'page' | 'query'>
    rowLimit?: number
    dimensionFilterGroups?: unknown[]
  },
  fetchImpl: Fetch = fetch
): Promise<AnalyticsRow[]> {
  const json = await api<{ rows?: AnalyticsRow[] }>(
    accessToken,
    `/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`,
    { method: 'POST', body: JSON.stringify({ rowLimit: 5000, ...body }) },
    fetchImpl
  )
  return json.rows ?? []
}
