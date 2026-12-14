/**
 * States of a publishing connection and of each publication. Shared
 * by the schema (check constraints) and the code, so they cannot drift apart.
 */

/**
 * connected: a token that can publish. expired: the platform refused the token or
 * it ran out; the user must connect again. disconnected: the user removed it;
 * its tokens are gone.
 */
export const CONNECTION_STATUSES = [
  'connected',
  'expired',
  'disconnected'
] as const
export type ConnectionStatus = (typeof CONNECTION_STATUSES)[number]

/**
 * The services posts can go out through. Each identity has one active at a
 * time (identity_publishing_settings, else its owner's publishing_settings;
 * none saved means Buffer, as before Postiz existed). Connections and
 * publications record theirs, so a row is only ever handled by the provider
 * it was made with. `bundle` is Bundle.social (docs/BUNDLE_SOCIAL.md), shown
 * to customers as "Direct connect".
 */
export const PUBLISHING_PROVIDERS = ['buffer', 'postiz', 'bundle'] as const
export type PublishingProviderId = (typeof PUBLISHING_PROVIDERS)[number]
export const DEFAULT_PUBLISHING_PROVIDER: PublishingProviderId = 'buffer'

export function isPublishingProvider(value: unknown): value is PublishingProviderId {
  return (PUBLISHING_PROVIDERS as readonly unknown[]).includes(value)
}

/**
 * scheduled: waiting for its time (or its next retry). publishing: a worker
 * has claimed it and may be talking to the platform. published: the platform returned
 * the post id. failed: will not be tried again by itself. cancelled: the user
 * (or a disconnect) called it off.
 */
export const PUBLICATION_STATUSES = [
  'scheduled',
  'publishing',
  'published',
  'failed',
  'cancelled'
] as const
export type PublicationStatus = (typeof PUBLICATION_STATUSES)[number]

/**
 * A post has at most one publication in these states that has not been
 * deleted from its platform (a partial unique index): one waiting, in flight
 * or out. That index is what makes a double click, two tabs or a second
 * worker unable to publish the same post twice. A publication deleted from
 * its platform through the app stays 'published' as the record, but no longer
 * counts: the post can be published again.
 */
export const LIVE_PUBLICATION_STATUSES = [
  'scheduled',
  'publishing',
  'published'
] as const satisfies readonly PublicationStatus[]

export const PUBLICATION_TRIGGERS = ['manual', 'scheduled', 'auto'] as const
export type PublicationTrigger = (typeof PUBLICATION_TRIGGERS)[number]

/**
 * Why a publication failed, for the UI. `unknown_outcome` is the important
 * one: the request may have reached the platform, so it is never retried by
 * itself, and the user is asked to check their profile first.
 */
export type PublicationErrorCode =
  | 'not_connected'
  | 'reauth_required'
  | 'missing_permission'
  | 'not_approved'
  | 'already_posted'
  | 'too_long'
  | 'rate_limited'
  | 'platform_unavailable'
  | 'rejected_by_platform'
  | 'unknown_outcome'
  | 'internal'

/**
 * Whether the post is out on its platform now: published and not deleted
 * from it since. Client-safe, so every screen and check agrees with
 * hasLivePublication and the one-live index.
 */
export function isOnPlatform(
  publication: { status: string; deletedAt?: string | Date | null } | null | undefined
): boolean {
  return publication?.status === 'published' && !publication.deletedAt
}
