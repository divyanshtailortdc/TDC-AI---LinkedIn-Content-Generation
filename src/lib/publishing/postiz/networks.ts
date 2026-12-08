import type { PublishingPlatformId } from '../platform'

/**
 * How Postiz's channels map onto the app's networks. Postiz names a channel
 * by its provider identifier; two can be one network here (a LinkedIn
 * profile and a LinkedIn page, Instagram through Facebook and standalone).
 * Safe for the browser: no server code.
 */

export const POSTIZ_IDENTIFIERS: Record<string, PublishingPlatformId> = {
  linkedin: 'linkedin',
  'linkedin-page': 'linkedin',
  x: 'x',
  threads: 'threads',
  facebook: 'facebook',
  instagram: 'instagram',
  'instagram-standalone': 'instagram',
  youtube: 'youtube'
}

/** The network a Postiz channel publishes to here; null for one the app does not publish to. */
export function postizPlatformOf(identifier: string): PublishingPlatformId | null {
  return POSTIZ_IDENTIFIERS[identifier] ?? null
}

/** A LinkedIn page (or another network's business page) rather than a person. */
export function postizAccountKind(identifier: string): 'personal' | 'page' | null {
  if (identifier === 'linkedin') return 'personal'
  if (identifier === 'linkedin-page' || identifier === 'facebook') return 'page'
  return null
}

/** What the user can connect from Settings, in order: Postiz's identifier and a label. */
export const POSTIZ_CONNECT_OPTIONS: ReadonlyArray<{
  identifier: string
  platform: PublishingPlatformId
  label: string
}> = [
  { identifier: 'linkedin', platform: 'linkedin', label: 'LinkedIn profile' },
  { identifier: 'linkedin-page', platform: 'linkedin', label: 'LinkedIn page' },
  { identifier: 'x', platform: 'x', label: 'X' },
  { identifier: 'threads', platform: 'threads', label: 'Threads' },
  { identifier: 'facebook', platform: 'facebook', label: 'Facebook page' },
  { identifier: 'instagram', platform: 'instagram', label: 'Instagram (via Facebook)' },
  { identifier: 'instagram-standalone', platform: 'instagram', label: 'Instagram (standalone)' },
  { identifier: 'youtube', platform: 'youtube', label: 'YouTube' }
]

export const isPostizConnectIdentifier = (value: unknown): value is string =>
  typeof value === 'string' && POSTIZ_CONNECT_OPTIONS.some(o => o.identifier === value)

/**
 * The settings Postiz's per-network validation requires
 * (dtos/posts/providers-settings), with the choices the app makes for the
 * user. Postiz adds `__type` itself from the channel.
 */
export function postizSettingsFor(
  platform: PublishingPlatformId,
  post: { video?: { title: string | null } | null; carousel?: boolean }
): Record<string, unknown> {
  switch (platform) {
    case 'x':
      return { who_can_reply_post: 'everyone' }
    case 'instagram':
      // A feed post (a video goes out as a Reel).
      return { post_type: 'post' }
    case 'facebook':
      return { post_type: 'post', ...(post.video?.title && { title: post.video.title.slice(0, 255) }) }
    case 'linkedin':
      // Several images go out as one multi-image post, as through Buffer.
      return post.carousel ? { post_as_images_carousel: false } : {}
    case 'youtube':
      return {
        title: (post.video?.title || 'Short').slice(0, 100),
        type: 'public',
        selfDeclaredMadeForKids: 'no'
      }
    default:
      return {}
  }
}

/**
 * Postiz takes a post's text as the HTML its editor writes (it sanitizes it
 * and turns it back into each network's text): each line a paragraph, with
 * &, < and > escaped so they arrive as typed.
 */
export function toPostizHtml(text: string): string {
  const escape = (line: string) =>
    line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  return text
    .split('\n')
    .map(line => `<p>${escape(line)}</p>`)
    .join('')
}
