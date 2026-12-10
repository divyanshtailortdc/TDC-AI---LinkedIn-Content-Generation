import type { PublishingPlatformId } from '../platform'

/**
 * How Bundle.social's platform types map onto the app (docs/BUNDLE_SOCIAL.md).
 * Checked against Bundle's OpenAPI spec (api.bundle.social/swagger-json,
 * December 2026). Safe for the browser: no server code, nothing secret.
 */

/** Bundle's SocialAccountType values the app offers to connect. */
export const BUNDLE_TYPES = [
  'INSTAGRAM',
  'FACEBOOK',
  'LINKEDIN',
  'YOUTUBE',
  'TIKTOK',
  'TWITTER',
  'PINTEREST',
  'THREADS',
  'BLUESKY',
  'REDDIT',
  'GOOGLE_BUSINESS'
] as const
export type BundleType = (typeof BUNDLE_TYPES)[number]

export const isBundleType = (value: unknown): value is BundleType =>
  (BUNDLE_TYPES as readonly unknown[]).includes(value)

/** The Bundle type each network the app publishes to goes out as. */
export const BUNDLE_TYPE_OF: Record<PublishingPlatformId, BundleType> = {
  linkedin: 'LINKEDIN',
  x: 'TWITTER',
  threads: 'THREADS',
  facebook: 'FACEBOOK',
  instagram: 'INSTAGRAM',
  youtube: 'YOUTUBE'
}

/** The network a Bundle type publishes to here; null for one the app only connects. */
export function bundlePlatformOf(type: string): PublishingPlatformId | null {
  const entry = Object.entries(BUNDLE_TYPE_OF).find(([, t]) => t === type)
  return (entry?.[0] as PublishingPlatformId | undefined) ?? null
}

export type BundleConnectOption = {
  type: BundleType
  label: string
  /** What is connected, for the card ("Facebook Page", "Instagram professional account"). */
  accountKind: string
  /**
   * After the platform's sign-in, a page, channel or profile must be picked
   * (Bundle's set-channel): Facebook Pages, LinkedIn profile or company
   * page, YouTube channel, Google Business location.
   */
  needsChannel: boolean
}

/** What Settings offers to connect, in order. */
export const BUNDLE_CONNECT_OPTIONS: readonly BundleConnectOption[] = [
  { type: 'INSTAGRAM', label: 'Instagram', accountKind: 'Professional or creator account', needsChannel: false },
  { type: 'FACEBOOK', label: 'Facebook', accountKind: 'Facebook Page', needsChannel: true },
  { type: 'LINKEDIN', label: 'LinkedIn', accountKind: 'Profile or company page', needsChannel: true },
  { type: 'YOUTUBE', label: 'YouTube', accountKind: 'YouTube channel', needsChannel: true },
  { type: 'TIKTOK', label: 'TikTok', accountKind: 'TikTok account', needsChannel: false },
  { type: 'TWITTER', label: 'X (Twitter)', accountKind: 'X account', needsChannel: false },
  { type: 'PINTEREST', label: 'Pinterest', accountKind: 'Pinterest account', needsChannel: false },
  { type: 'THREADS', label: 'Threads', accountKind: 'Threads account', needsChannel: false },
  { type: 'BLUESKY', label: 'Bluesky', accountKind: 'Bluesky account', needsChannel: false },
  { type: 'REDDIT', label: 'Reddit', accountKind: 'Reddit account', needsChannel: false },
  { type: 'GOOGLE_BUSINESS', label: 'Google Business Profile', accountKind: 'Business location', needsChannel: true }
]

export const connectOptionOf = (type: string): BundleConnectOption | undefined =>
  BUNDLE_CONNECT_OPTIONS.find(o => o.type === type)

/** Whether an account of `type`, as the app connects it, publishes only once a channel is picked. */
export const needsChannel = (type: string) => connectOptionOf(type)?.needsChannel ?? false

/** The platform types set-channel takes (Bundle's enum). */
const SET_CHANNEL_TYPES: ReadonlySet<string> = new Set([
  'FACEBOOK',
  'INSTAGRAM',
  'LINKEDIN',
  'YOUTUBE',
  'GOOGLE_BUSINESS',
  'SNAPCHAT'
])
export const canSetChannel = (type: string) => SET_CHANNEL_TYPES.has(type)

/**
 * Extra body fields of POST /social-account/connect for a type. Instagram
 * uses direct Instagram sign-in (no Facebook Page picker); Meta and TikTok
 * ask for a fresh login, so a browser signed in to another account does not
 * connect the wrong one silently.
 */
export function connectExtrasFor(type: BundleType, reconnect = false): Record<string, unknown> {
  switch (type) {
    case 'INSTAGRAM':
      return {
        instagramConnectionMethod: 'INSTAGRAM',
        disableAutoLogin: true,
        // Re-authorizes the account already in the team instead of a new one.
        ...(reconnect && { reconnect: true })
      }
    case 'FACEBOOK':
    case 'TIKTOK':
      return { disableAutoLogin: true }
    default:
      return {}
  }
}

/**
 * Whether reconnecting keeps the account in the team (Bundle's `reconnect`,
 * Instagram direct sign-in only). For every other type Bundle refuses a
 * second connect of a type the team has, so reconnecting disconnects first.
 */
export const reconnectsInPlace = (type: string) => type === 'INSTAGRAM'

/**
 * How a connect callback's `error` parameter (Bundle's documented callback
 * codes, e.g. facebook-not-enough-pages) reads for the user. Unknown codes
 * fall back to a plain failure; nothing Bundle sent is echoed.
 */
export function connectErrorKind(
  error: string | null
): 'missing_permission' | 'no_pages' | 'not_professional' | 'failed' {
  if (!error) return 'failed'
  if (error.endsWith('-not-enough-permissions')) return 'missing_permission'
  if (error === 'instagram-not-professional-account') return 'not_professional'
  if (/-not-enough-(pages|accounts|channels|servers|workspaces)$/.test(error)) return 'no_pages'
  if (error.endsWith('-no-business-profiles') || error.endsWith('-no-public-profile')) return 'no_pages'
  return 'failed'
}
