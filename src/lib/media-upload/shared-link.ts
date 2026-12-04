import { uploadTypeByExtension, type UploadKind } from './rules'

/**
 * Create from media, a shared link: people share a video or image as a
 * Google Drive, Dropbox or OneDrive link far more often than as a link
 * straight to the file. Those links open a page, not the file, so each is
 * turned into the address that downloads the file itself. Streaming sites
 * (YouTube, Instagram…) never hand out the file, so they are refused with a
 * message that says what to do instead.
 *
 * Pure: no network access, safe for tests. The fetching is in ./service.
 */

export type SharedLinkProvider = 'google-drive' | 'dropbox' | 'onedrive'

export type ResolvedLink =
  | { kind: 'fetch'; url: string; provider: SharedLinkProvider | null }
  | { kind: 'refused'; message: string }

const PROVIDER_NAMES: Record<SharedLinkProvider, string> = {
  'google-drive': 'Google Drive',
  dropbox: 'Dropbox',
  onedrive: 'OneDrive'
}

/** Sites that stream media and never share the file behind it. */
const STREAMING_SITES: ReadonlyArray<[suffix: string, name: string]> = [
  ['youtube.com', 'YouTube'],
  ['youtu.be', 'YouTube'],
  ['vimeo.com', 'Vimeo'],
  ['loom.com', 'Loom'],
  ['instagram.com', 'Instagram'],
  ['tiktok.com', 'TikTok'],
  ['facebook.com', 'Facebook'],
  ['fb.watch', 'Facebook'],
  ['x.com', 'X'],
  ['twitter.com', 'X'],
  ['linkedin.com', 'LinkedIn']
]

const hostIs = (host: string, domain: string) =>
  host === domain || host.endsWith(`.${domain}`)

const base64Url = (text: string) =>
  Buffer.from(text, 'utf8')
    .toString('base64')
    .replace(/=+$/, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')

/** The id in a Google Drive file link, or null when it names no file. */
function googleDriveFileId(url: URL): string | null {
  const fromPath = /\/file\/(?:u\/\d+\/)?d\/([\w-]{10,})/.exec(url.pathname)
  if (fromPath?.[1]) return fromPath[1]
  const fromQuery = url.searchParams.get('id')
  return fromQuery && /^[\w-]{10,}$/.test(fromQuery) ? fromQuery : null
}

/**
 * Where to fetch a link from: the download address for a share link, the
 * link itself otherwise. A link that is not a valid URL is passed on as it
 * is, for the fetch to refuse with its own message.
 */
export function resolveSharedLink(link: string): ResolvedLink {
  const trimmed = link.trim()
  let url: URL
  try {
    url = new URL(
      /^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`
    )
  } catch {
    return { kind: 'fetch', url: trimmed, provider: null }
  }
  const host = url.hostname.toLowerCase()

  const streaming = STREAMING_SITES.find(([domain]) => hostIs(host, domain))
  if (streaming) {
    return {
      kind: 'refused',
      message: `${streaming[1]} links open a player, not the file, so they cannot be read. Download the video and upload it, or share it from Google Drive, Dropbox or OneDrive.`
    }
  }

  if (
    hostIs(host, 'drive.google.com') ||
    hostIs(host, 'docs.google.com') ||
    host === 'drive.usercontent.google.com'
  ) {
    if (/\/(?:drive\/)?folders\//.test(url.pathname)) {
      return {
        kind: 'refused',
        message:
          'That is a Google Drive folder. Open the video or image in it and share the link to that one file.'
      }
    }
    const id = googleDriveFileId(url)
    if (!id) {
      return {
        kind: 'refused',
        message:
          'That Google Drive link does not name a file. Use Share → Copy link on the video or image itself.'
      }
    }
    const direct = new URL('https://drive.usercontent.google.com/download')
    direct.searchParams.set('id', id)
    direct.searchParams.set('export', 'download')
    // Skips the "can't scan this file for viruses" page large files get.
    direct.searchParams.set('confirm', 't')
    const resourceKey = url.searchParams.get('resourcekey')
    if (resourceKey) direct.searchParams.set('resourcekey', resourceKey)
    return { kind: 'fetch', url: direct.toString(), provider: 'google-drive' }
  }

  if (hostIs(host, 'dropbox.com')) {
    if (/^\/(?:scl\/fo|sh)\//.test(url.pathname)) {
      return {
        kind: 'refused',
        message:
          'That is a Dropbox folder. Share the link to the video or image itself.'
      }
    }
    const direct = new URL(url)
    direct.searchParams.delete('raw')
    direct.searchParams.set('dl', '1')
    return { kind: 'fetch', url: direct.toString(), provider: 'dropbox' }
  }

  if (host === '1drv.ms' || hostIs(host, 'onedrive.live.com')) {
    // OneDrive's sharing API downloads any "anyone with the link" item.
    const shareId = `u!${base64Url(url.toString())}`
    return {
      kind: 'fetch',
      url: `https://api.onedrive.com/v1.0/shares/${shareId}/root/content`,
      provider: 'onedrive'
    }
  }

  if (hostIs(host, 'sharepoint.com')) {
    const direct = new URL(url)
    direct.searchParams.set('download', '1')
    return { kind: 'fetch', url: direct.toString(), provider: 'onedrive' }
  }

  return { kind: 'fetch', url: url.toString(), provider: null }
}

/** What to tell the user when a share link gave back a page, not a file. */
export function sharedLinkNotReadable(provider: SharedLinkProvider): string {
  return `That ${PROVIDER_NAMES[provider]} link did not give the file. Make sure it is shared with "Anyone with the link" and points at one video or image, or download the file and upload it.`
}

/** The file name a Content-Disposition header gives, or null. */
export function fileNameFromDisposition(
  header: string | null | undefined
): string | null {
  if (!header) return null
  const encoded = /filename\*\s*=\s*(?:[\w-]+)?'[^']*'([^;]+)/i.exec(header)
  if (encoded?.[1]) {
    try {
      return decodeURIComponent(encoded[1].trim().replace(/^"|"$/g, ''))
    } catch {
      // Fall through to the plain filename.
    }
  }
  const plain = /filename\s*=\s*("([^"]*)"|[^;]+)/i.exec(header)
  const name = (plain?.[2] ?? plain?.[1])?.trim()
  return name || null
}

/** The last segment of a URL's path, decoded, or ''. */
export function fileNameFromUrl(link: string): string {
  try {
    return decodeURIComponent(new URL(link).pathname.split('/').pop() ?? '')
  } catch {
    return ''
  }
}

/** Types a file server sends when it does not say what the file is. */
const GENERIC_TYPES = new Set([
  '',
  'application/octet-stream',
  'binary/octet-stream',
  'application/binary',
  'application/download',
  'application/force-download',
  'application/x-download',
  'application/unknown'
])

const EXTENSION_ALIASES: Record<string, string> = { jpeg: 'jpg', m4v: 'mp4' }

/**
 * The type of a fetched file, when its declared type is a generic one (Drive
 * and Dropbox often send application/octet-stream): from the extension of
 * its file name. Null when neither tells a type that is taken.
 */
export function mediaTypeFromName(
  declared: string,
  fileName: string | null | undefined
): { kind: UploadKind; extension: string; mediaType: string } | null {
  if (!GENERIC_TYPES.has(declared.trim().toLowerCase())) return null
  const extension = /\.([a-z0-9]+)$/i.exec(fileName ?? '')?.[1]?.toLowerCase()
  if (!extension) return null
  return uploadTypeByExtension(EXTENSION_ALIASES[extension] ?? extension)
}
