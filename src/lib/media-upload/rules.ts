import type { FormatId } from '@/lib/formats/types'
import type { PlatformId } from '@/lib/platforms'

/**
 * Create from media: the user uploads (or shares a link to) one image or one
 * video, the AI writes a post for each platform picked from what the media
 * shows, and each post goes out with the original file attached.
 *
 * The rules both sides check: the browser to say what is wrong before
 * uploading, the server again because the browser can be bypassed. Pure data,
 * safe for the browser and tests.
 */

export type UploadKind = 'image' | 'video'

export const UPLOAD_TYPES: Record<
  UploadKind,
  ReadonlyArray<{ mediaType: string; extension: string }>
> = {
  // What every network the app publishes to takes, and the image pipeline
  // (variants, the vision model) reads.
  image: [
    { mediaType: 'image/jpeg', extension: 'jpg' },
    { mediaType: 'image/png', extension: 'png' },
    { mediaType: 'image/webp', extension: 'webp' }
  ],
  // MP4 and QuickTime: what Instagram, YouTube, LinkedIn and X all accept.
  video: [
    { mediaType: 'video/mp4', extension: 'mp4' },
    { mediaType: 'video/quicktime', extension: 'mov' }
  ]
}

const MB = 1024 * 1024

/**
 * Largest file accepted. An image within LinkedIn's and Facebook's 10 MB
 * (X takes 5 MB: such a post says so when it is published). A video within
 * what every network takes through Buffer, and small enough for the server
 * to read frames from it in a few seconds.
 */
/**
 * What the file storage answers (413, EntityTooLarge) to a file over its own
 * size limit, which can be lower than the app's: Supabase's Free plan stops
 * every file at 50 MB. Trying again cannot help, so the message says why.
 */
export const STORAGE_TOO_LARGE =
  'This file is larger than the file storage accepts, so it was not uploaded. Upload a smaller or compressed file, or raise the upload size limit in the storage settings (Supabase: Storage → Settings → Upload file size limit).'

export const UPLOAD_MAX_BYTES: Record<UploadKind, number> = {
  image: 10 * MB,
  video: 250 * MB
}

/** Shortest edge of an image worth posting. */
export const UPLOAD_IMAGE_MIN_EDGE = 200

/** The longest a user's notes about the media may be. */
export const UPLOAD_NOTES_MAX_CHARS = 1500

/** The kind and file extension for a declared type, or null for one not taken. */
export function uploadTypeOf(
  mediaType: string
): { kind: UploadKind; extension: string; mediaType: string } | null {
  const type = mediaType.trim().toLowerCase()
  for (const kind of ['image', 'video'] as const) {
    const found = UPLOAD_TYPES[kind].find(t => t.mediaType === type)
    if (found) return { kind, ...found }
  }
  return null
}

/** The kind and type a stored upload has, from its file extension. */
export function uploadTypeByExtension(
  extension: string
): { kind: UploadKind; extension: string; mediaType: string } | null {
  for (const kind of ['image', 'video'] as const) {
    const found = UPLOAD_TYPES[kind].find(t => t.extension === extension)
    if (found) return { kind, ...found }
  }
  return null
}

const megabytes = (bytes: number) => `${Math.round((bytes / MB) * 10) / 10} MB`

/** What is wrong with a file before it is uploaded, or null when it can go. */
export function validateUploadFile(file: {
  type: string
  size: number
}): string | null {
  const type = uploadTypeOf(file.type)
  if (!type) {
    return `Use a JPEG, PNG or WebP image, or an MP4 or MOV video${
      file.type ? ` (this file is ${file.type})` : ''
    }.`
  }
  if (file.size <= 0) return 'That file is empty.'
  const max = UPLOAD_MAX_BYTES[type.kind]
  if (file.size > max) {
    return `${type.kind === 'image' ? 'Images' : 'Videos'} must be under ${megabytes(max)} (this one is ${megabytes(file.size)}).`
  }
  return null
}

/**
 * The format a post from uploaded media is made in, per platform: the
 * platform's single post (an image post, or the post with its video), and
 * for YouTube, which has only Shorts, a Short. A platform missing takes no
 * media of that kind from here.
 */
export const UPLOAD_FORMATS: Record<
  UploadKind,
  Partial<Record<PlatformId, FormatId>>
> = {
  image: {
    linkedin: 'linkedin.post',
    x: 'x.post',
    threads: 'threads.post',
    facebook: 'facebook.post',
    instagram: 'instagram.caption'
  },
  video: {
    linkedin: 'linkedin.post',
    x: 'x.post',
    threads: 'threads.post',
    facebook: 'facebook.post',
    instagram: 'instagram.caption',
    youtube: 'youtube.short'
  }
}

export const uploadFormatOf = (
  kind: UploadKind,
  platform: PlatformId
): FormatId | null => UPLOAD_FORMATS[kind][platform] ?? null

/** The platforms media of this kind can be posted to from here, in registry order. */
export const uploadPlatforms = (kind: UploadKind): PlatformId[] =>
  Object.keys(UPLOAD_FORMATS[kind]) as PlatformId[]

/**
 * What each network takes of a video, for a warning before it is posted
 * (the network has the last word). Seconds and the shape it shows best.
 */
export const VIDEO_LIMITS: Partial<
  Record<
    PlatformId,
    { maxSeconds: number; minSeconds?: number; vertical?: boolean }
  >
> = {
  linkedin: { maxSeconds: 600, minSeconds: 3 },
  x: { maxSeconds: 140 },
  threads: { maxSeconds: 300 },
  facebook: { maxSeconds: 90, minSeconds: 3 },
  instagram: { maxSeconds: 900, minSeconds: 3 },
  // A Short: up to three minutes, vertical or square.
  youtube: { maxSeconds: 180, vertical: true }
}

/** Why a video may not suit a platform, or null. */
export function videoWarning(
  platform: PlatformId,
  video: {
    durationSeconds: number | null
    width: number | null
    height: number | null
  }
): string | null {
  const limits = VIDEO_LIMITS[platform]
  if (!limits) return null
  const seconds = video.durationSeconds
  if (seconds !== null && seconds > limits.maxSeconds) {
    const max =
      limits.maxSeconds >= 60
        ? `${Math.round((limits.maxSeconds / 60) * 10) / 10} minutes`
        : `${limits.maxSeconds} seconds`
    return `Longer than the ${max} this platform takes for this kind of post.`
  }
  if (seconds !== null && limits.minSeconds && seconds < limits.minSeconds) {
    return `Shorter than the ${limits.minSeconds} seconds this platform needs.`
  }
  if (
    limits.vertical &&
    video.width &&
    video.height &&
    video.width > video.height
  ) {
    return 'Shorts must be vertical or square; this video is landscape.'
  }
  return null
}

/** "9:16" for 1080x1920: the shape, as post_videos keeps it (at most 10 characters). */
export function aspectRatioOf(width: number, height: number): string {
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b))
  const d = gcd(width, height) || 1
  const exact = `${width / d}:${height / d}`
  return exact.length <= 10 ? exact : (width / height).toFixed(3).slice(0, 10)
}

/**
 * Short video (Create from media → Short video): several clips and photos
 * edited into one short video. At most this many files, and this much in
 * all: the server reads them one at a time, but Vercel's /tmp is 512 MB.
 */
export const SHORT_VIDEO_MAX_FILES = 10
export const SHORT_VIDEO_MAX_TOTAL_BYTES = 400 * MB

/** What is wrong with a set of files for a short video, or null. */
export function validateShortVideoFiles(
  files: ReadonlyArray<{ type: string; size: number }>
): string | null {
  if (files.length === 0) return 'Add at least one photo or video clip.'
  if (files.length > SHORT_VIDEO_MAX_FILES) {
    return `Use at most ${SHORT_VIDEO_MAX_FILES} files for one short video.`
  }
  for (const file of files) {
    const problem = validateUploadFile(file)
    if (problem) return problem
  }
  const total = files.reduce((sum, f) => sum + f.size, 0)
  if (total > SHORT_VIDEO_MAX_TOTAL_BYTES) {
    return `All files together must be under ${megabytes(SHORT_VIDEO_MAX_TOTAL_BYTES)} (these are ${megabytes(total)}).`
  }
  return null
}

/** Your own background music for a short video: a common audio file. */
export const MUSIC_UPLOAD_TYPES: ReadonlyArray<{
  mediaType: string
  extension: string
}> = [
  { mediaType: 'audio/mpeg', extension: 'mp3' },
  { mediaType: 'audio/mp4', extension: 'm4a' },
  { mediaType: 'audio/x-m4a', extension: 'm4a' },
  { mediaType: 'audio/aac', extension: 'aac' },
  { mediaType: 'audio/wav', extension: 'wav' },
  { mediaType: 'audio/x-wav', extension: 'wav' }
]
export const MUSIC_MAX_BYTES = 25 * MB

/** The type and extension of a music file, or null for one not taken. */
export function musicTypeOf(
  mediaType: string
): { mediaType: string; extension: string } | null {
  const type = mediaType.trim().toLowerCase()
  return MUSIC_UPLOAD_TYPES.find(t => t.mediaType === type) ?? null
}

/** The type a stored music file has, from its extension. */
export function musicTypeByExtension(
  extension: string
): { mediaType: string; extension: string } | null {
  return MUSIC_UPLOAD_TYPES.find(t => t.extension === extension) ?? null
}

/** What is wrong with a music file before it is uploaded, or null. */
export function validateMusicFile(file: {
  type: string
  size: number
}): string | null {
  if (!musicTypeOf(file.type)) {
    return `Use an MP3, M4A, AAC or WAV file for music${file.type ? ` (this file is ${file.type})` : ''}.`
  }
  if (file.size <= 0) return 'That file is empty.'
  if (file.size > MUSIC_MAX_BYTES) {
    return `Music must be under ${megabytes(MUSIC_MAX_BYTES)} (this file is ${megabytes(file.size)}).`
  }
  return null
}

/** What a post made from uploaded media keeps in its payload, under `upload`. */
export interface UploadedMediaInfo {
  kind: UploadKind
  /** The file's own name, when it had one. */
  fileName: string | null
  /** What the AI saw in it, in a sentence or two. */
  summary: string
  /**
   * A short video edited from the uploads (Short video), rather than the
   * uploaded file itself: its video can be edited and made again.
   */
  edited: boolean
}

/** The upload a post was made from, from its payload; null for any other post. */
export function uploadedMediaOf(
  payload: Record<string, unknown> | null | undefined
): UploadedMediaInfo | null {
  const upload = payload?.upload as Partial<UploadedMediaInfo> | undefined
  if (!upload || (upload.kind !== 'image' && upload.kind !== 'video'))
    return null
  return {
    kind: upload.kind,
    fileName: typeof upload.fileName === 'string' ? upload.fileName : null,
    summary: typeof upload.summary === 'string' ? upload.summary : '',
    edited: upload.kind === 'video' && upload.edited === true
  }
}
