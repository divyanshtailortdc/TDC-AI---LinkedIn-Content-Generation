import 'server-only'

import { db } from '@/db'
import { postDraftsTable, postMediaTable, postVideosTable } from '@/db/schema'
import {
  DEFAULT_FORMAT,
  formatCharCount,
  FORMATS,
  type FormatId
} from '@/lib/formats'
import type { PlatformId } from '@/lib/platforms'
import { postCharCount } from '@/lib/post-text'
import {
  readBodyCapped,
  readTextCapped,
  safeFetch,
  UnsafeUrlError
} from '@/lib/safe-url'
import { randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as NodeWebStream } from 'node:stream/web'
import { env } from '@/env'
import { writeMediaPosts, type MediaAnalysis } from '~/lib/ai/skills/media-post'
import { withAiSpend } from '~/lib/ai/spend'
import { skillsUsedFor, type SkillChoice } from '~/lib/skill-library'
import { loadChosenSkills } from '~/lib/skill-library/server'
import { EMPTY_USAGE } from '~/lib/ai/usage'
import {
  canStoreUploads,
  copyStoredFileToDraft,
  createUploadTarget,
  deleteStoredImages,
  loadStoredBytes,
  openStoredFile,
  statStoredFile,
  storeUpload,
  uploadIdOf,
  uploadValueOf,
  viewableImageUrl
} from '~/lib/media/image-store'
import { REVIEWER_UPLOAD_SOURCE } from '~/lib/media/media-source'
import {
  UPLOADED_VIDEO_MODEL_ID,
  UPLOADED_VIDEO_PROVIDER
} from '~/lib/video/models'
import {
  draftColumnsOf,
  type MediaPostDraft,
  type StructuredMediaPost
} from './drafts'
import {
  clearUploadAnalysisCache,
  hashNotes,
  loadUploadAnalysisCache,
  saveUploadAnalysisCache
} from './cache'
import { loadMediaContext } from './goal'
import { storedAnalysisFields } from './stored-analysis'
import { canTranscribe, transcribeVideo, type HeardVideo } from './transcribe'
import {
  inspectImage,
  inspectVideo,
  probeVideo,
  UnreadableMediaError
} from './inspect'
import {
  linkStatusProblem,
  pageMediaLinks,
  platformPageName,
  platformPageProblem
} from './link'
import {
  fileNameFromDisposition,
  fileNameFromUrl,
  mediaTypeFromName,
  resolveSharedLink,
  sharedLinkNotReadable
} from './shared-link'
import {
  aspectRatioOf,
  UPLOAD_IMAGE_MIN_EDGE,
  STORAGE_TOO_LARGE,
  UPLOAD_MAX_BYTES,
  uploadFormatOf,
  uploadTypeByExtension,
  uploadTypeOf,
  validateUploadFile,
  videoWarning,
  type UploadKind
} from './rules'

/**
 * Create from media, on the server (see ./rules): the file goes straight to
 * the bucket under the identity's uploads, the AI looks at it and writes a
 * post per platform, and posts are made from what the user kept, each with
 * its own copy of the original file as its image or video.
 */

/** A problem the user can fix: shown as it is. */
export class MediaUploadError extends Error {}

const NO_STORAGE =
  'Uploading media needs file storage, which is not set up on this server (STORAGE_BUCKET).'

/**
 * An uploaded video, downloaded to a temporary file for ffmpeg: the bundled
 * ffmpeg cannot open links (see inspectVideo). The caller removes it.
 */
export async function downloadToTemp(
  value: string,
  signal?: AbortSignal
): Promise<{ file: string; remove: () => Promise<void> }> {
  const file = path.join(
    tmpdir(),
    `media-upload-${randomUUID()}${path.extname(value)}`
  )
  const remove = () => rm(file, { force: true })
  try {
    const stored = await openStoredFile(value)
    await pipeline(
      Readable.fromWeb(stored.body as NodeWebStream),
      createWriteStream(file),
      { signal }
    )
  } catch (err) {
    await remove()
    throw err
  }
  return { file, remove }
}

export interface UploadSummary {
  uploadId: string
  kind: UploadKind
  mediaType: string
  byteSize: number
  fileName: string | null
}

const cleanFileName = (name: string | null | undefined) =>
  name
    ?.replace(/[\u0000-\u001f]/g, '')
    .trim()
    .slice(0, 200) || null

/** A place in the bucket for the browser to put a file, and the link to PUT it to. */
export async function startUpload(
  accountId: string,
  file: { mediaType: string; size: number; fileName?: string | null }
): Promise<UploadSummary & { uploadUrl: string }> {
  if (!canStoreUploads()) throw new MediaUploadError(NO_STORAGE)
  const problem = validateUploadFile({ type: file.mediaType, size: file.size })
  if (problem) throw new MediaUploadError(problem)
  const type = uploadTypeOf(file.mediaType)!
  const target = await createUploadTarget(accountId, type)
  return {
    uploadId: uploadIdOf(target.value),
    kind: type.kind,
    mediaType: type.mediaType,
    byteSize: file.size,
    fileName: cleanFileName(file.fileName),
    uploadUrl: target.uploadUrl
  }
}

/** A shared page is read for its media up to this size; the tags are in its head. */
const PAGE_MAX_BYTES = 2_000_000

/** Opens a shared link (public addresses only, see safeFetch). */
async function openLink(link: string, accept: string): Promise<Response> {
  try {
    // Share links (Drive, Dropbox, OneDrive) redirect a few times first.
    return await safeFetch(
      link,
      { signal: AbortSignal.timeout(60_000), headers: { Accept: accept } },
      6
    )
  } catch (err) {
    throw new MediaUploadError(
      err instanceof UnsafeUrlError
        ? 'That link cannot be opened from here. Use a public http(s) link.'
        : 'That link could not be opened. Check it, or download the file and upload it.'
    )
  }
}

const NOT_MEDIA =
  'That link is not a JPEG, PNG or WebP image or an MP4 or MOV video. Link straight to the file, share it from Google Drive, Dropbox or OneDrive, or upload it.'

const contentTypeOf = (response: Response) =>
  (response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase()

/**
 * A fetched file's type and name: from its headers, else (Drive and Dropbox
 * often send application/octet-stream) from its file name's extension.
 */
function linkedFileOf(response: Response, url: string) {
  const declared = contentTypeOf(response)
  const fileName =
    fileNameFromDisposition(response.headers.get('content-disposition')) ||
    fileNameFromUrl(response.url || url)
  return {
    type: uploadTypeOf(declared) ?? mediaTypeFromName(declared, fileName),
    fileName
  }
}

/**
 * The media a shared link leads to, opened but not yet read: the file
 * itself, a Google Drive, Dropbox or OneDrive share link's file (see
 * ./shared-link), or for a web page the image or video the page offers when
 * shared (pageMediaLinks). Only public addresses are fetched (safeFetch); a
 * social platform's post pages are not fetched at all. Throws
 * MediaUploadError saying what the user can do instead.
 */
export async function openLinkedMedia(link: string): Promise<{
  response: Response
  type: NonNullable<ReturnType<typeof uploadTypeOf>>
  mediaUrl: string
  fileName: string
}> {
  const platform = platformPageName(link)
  if (platform) throw new MediaUploadError(platformPageProblem(platform))
  const resolved = resolveSharedLink(link)
  if (resolved.kind === 'refused') throw new MediaUploadError(resolved.message)
  // A share link that gives back a page, or a refusal, is not shared openly.
  const notShared = resolved.provider ? sharedLinkNotReadable(resolved.provider) : null

  let mediaUrl = resolved.url
  let response = await openLink(mediaUrl, 'image/*,video/*,text/html;q=0.5')
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    throw new MediaUploadError(
      notShared && [401, 403, 404].includes(response.status)
        ? notShared
        : linkStatusProblem(response.status)
    )
  }
  let file = linkedFileOf(response, mediaUrl)
  if (!file.type && notShared) {
    await response.body?.cancel().catch(() => {})
    throw new MediaUploadError(notShared)
  }
  if (!file.type && /html/.test(contentTypeOf(response))) {
    const { text: html } = await readTextCapped(response, PAGE_MAX_BYTES)
    const candidates = pageMediaLinks(html, response.url || mediaUrl).filter(
      candidate => !platformPageName(candidate)
    )
    if (!candidates.length) {
      throw new MediaUploadError(
        'That page has no image or video to take. Link straight to the file, or upload it.'
      )
    }
    let found: Response | null = null
    let refused: number | null = null
    for (const candidate of candidates) {
      const tried = await openLink(candidate, 'image/*,video/*').catch(() => null)
      if (!tried) continue
      const triedFile = tried.ok ? linkedFileOf(tried, candidate) : null
      if (triedFile?.type) {
        found = tried
        file = triedFile
        mediaUrl = candidate
        break
      }
      if (!tried.ok) refused ??= tried.status
      await tried.body?.cancel().catch(() => {})
    }
    if (!found) {
      throw new MediaUploadError(
        refused
          ? linkStatusProblem(refused)
          : 'The image on that page is not a JPEG, PNG or WebP file. Save it and upload it, or link straight to the file.'
      )
    }
    response = found
  }

  const type = file.type
  if (!type) {
    await response.body?.cancel().catch(() => {})
    throw new MediaUploadError(NOT_MEDIA)
  }
  return { response, type, mediaUrl, fileName: file.fileName }
}

/**
 * Fetches media someone shared as a link (openLinkedMedia) and keeps it as
 * an upload, reading no more than the size cap.
 */
export async function uploadFromLink(
  accountId: string,
  link: string
): Promise<UploadSummary & { previewUrl: string }> {
  if (!canStoreUploads()) throw new MediaUploadError(NO_STORAGE)
  const { response, type, fileName } = await openLinkedMedia(link)
  const max = UPLOAD_MAX_BYTES[type.kind]
  const { bytes, truncated } = await readBodyCapped(response, max)
  const problem = validateUploadFile({
    type: type.mediaType,
    size: truncated ? max + 1 : bytes.length
  })
  if (problem) throw new MediaUploadError(problem)
  const value = await storeUpload(accountId, {
    buffer: Buffer.from(bytes),
    mediaType: type.mediaType,
    extension: type.extension
  }).catch(err => {
    // The storage's own size limit can be below the app's (see rules.ts).
    const status = (err as { $metadata?: { httpStatusCode?: number } })
      ?.$metadata?.httpStatusCode
    if (status === 413 || (err as Error)?.name === 'EntityTooLarge') {
      throw new MediaUploadError(STORAGE_TOO_LARGE)
    }
    throw err
  })
  return {
    uploadId: uploadIdOf(value),
    kind: type.kind,
    mediaType: type.mediaType,
    byteSize: bytes.length,
    fileName: cleanFileName(fileName || fileNameFromUrl(link)),
    // A share link or a page opens no image or video itself: preview the kept copy.
    previewUrl: await viewableImageUrl(value)
  }
}

/** An upload of this identity's, as stored: refused when missing, of a wrong type or too big. */
export async function loadUpload(accountId: string, uploadId: string) {
  const value = uploadValueOf(accountId, uploadId)
  if (!value)
    throw new MediaUploadError(
      'That upload was not found. Upload the file again.'
    )
  const extension = uploadId.slice(uploadId.lastIndexOf('.') + 1)
  const stat = await statStoredFile(value)
  if (!stat)
    throw new MediaUploadError(
      'That upload was not found. Upload the file again.'
    )
  // The extension was set from the type the upload link was signed for,
  // which the bucket refuses any other type under.
  const type = uploadTypeByExtension(extension)
  if (!type) {
    throw new MediaUploadError(
      'That file type cannot be posted. Upload a JPEG, PNG, WebP, MP4 or MOV file.'
    )
  }
  const problem = validateUploadFile({
    type: type.mediaType,
    size: stat.byteSize
  })
  if (problem) throw new MediaUploadError(problem)
  return { value, ...type, byteSize: stat.byteSize }
}

/** What is known about an uploaded file, shown with the posts. */
export interface UploadFacts {
  kind: UploadKind
  width: number | null
  height: number | null
  durationSeconds: number | null
  byteSize: number
}

export interface AnalyzeResult {
  media: UploadFacts
  analysis: MediaAnalysis
  posts: MediaPostDraft[]
  /** Publication-ready structured output per platform. */
  structuredPosts: StructuredMediaPost[]
  /** Why the video may not suit a platform, by platform. */
  warnings: Partial<Record<PlatformId, string>>
}

/** The formats to write for: each platform asked for that takes this kind of media. */
export function targetsFor(kind: UploadKind, platforms: readonly PlatformId[]) {
  return platforms
    .map(platform => ({ platform, formatId: uploadFormatOf(kind, platform) }))
    .filter(
      (t): t is { platform: PlatformId; formatId: FormatId } =>
        t.formatId !== null
    )
}

/**
 * How much of a video's speech is transcribed for its posts: enough for its
 * message, and inside the route's time limit with the frames and the writing.
 */
const MEDIA_POST_TRANSCRIBE_SECONDS = 15 * 60

/**
 * What is said in an uploaded video, for its posts: a product video's
 * voice-over usually says why each feature matters, which its frames alone
 * do not. Null when it has no sound or MEDIA_POST_TRANSCRIBE is off; empty
 * with a note when there is no gateway or it could not be heard (the post is
 * then written from the frames, as before). Charged to the identity's posts.
 */
async function hearVideo(
  accountId: string,
  file: string,
  info: { hasAudio: boolean; durationSeconds: number | null },
  signal?: AbortSignal
): Promise<HeardVideo | null> {
  if (!info.hasAudio || env.MEDIA_POST_TRANSCRIBE === 'off') return null
  if (!canTranscribe()) {
    return {
      text: '',
      note: 'Not transcribed: transcription needs the AI gateway (AI_GATEWAY_API_KEY).',
      usage: EMPTY_USAGE
    }
  }
  const heard = await withAiSpend({ source: 'posts', accountId }, () =>
    transcribeVideo(
      file,
      {
        durationSeconds: info.durationSeconds,
        maxSeconds: MEDIA_POST_TRANSCRIBE_SECONDS
      },
      signal
    )
  )
  if (heard.note) console.info(`Hearing an uploaded video: ${heard.note}`)
  return heard
}

/**
 * The AI looks at the upload (and hears a video's speech) and writes a post
 * per platform. Charged to the identity's post editing. Throws
 * MediaUploadError for a file it cannot read.
 */

export async function analyzeUpload(
  accountId: string,
  input: {
    uploadId: string
    platforms: PlatformId[]
    notes: string
    /** The goal the posts serve; null for none (see ./goal). */
    goalId: string | null
    /** The skills picked (SkillChoice); null for the "always on" ones. */
    skillIds?: SkillChoice
  },
  abortSignal?: AbortSignal
): Promise<AnalyzeResult> {
  const upload = await loadUpload(accountId, input.uploadId)
  const targets = targetsFor(upload.kind, input.platforms)
  if (targets.length === 0) {
    throw new MediaUploadError(
      upload.kind === 'video'
        ? 'Pick at least one platform that takes videos.'
        : 'Pick at least one platform that takes images.'
    )
  }

  // The author's details load while the media is read.
  const context = loadMediaContext(accountId, input.goalId, input.skillIds ?? null)
  context.catch(() => {})

  let facts: UploadFacts
  let pictures: Awaited<ReturnType<typeof inspectVideo>>['frames'][number]['picture'][]
  let frameTimes: number[] | undefined
  let hasAudio = false
  let heard: HeardVideo | null = null
  let precomputedUnderstanding:
    | { analysis: MediaAnalysis; searchTopics: string[] }
    | undefined
  const notesKey = hashNotes(input.notes)
  if (upload.kind === 'image') {
    const image = await inspectImage(await loadStoredBytes(upload.value))
    if (!image)
      throw new MediaUploadError(
        'The image could not be read. The file may be corrupt.'
      )
    if (Math.min(image.width, image.height) < UPLOAD_IMAGE_MIN_EDGE) {
      throw new MediaUploadError(
        `The image is too small (${image.width}×${image.height}). Use one at least ${UPLOAD_IMAGE_MIN_EDGE}px on each side.`
      )
    }
    facts = {
      kind: 'image',
      width: image.width,
      height: image.height,
      durationSeconds: null,
      byteSize: upload.byteSize
    }
    pictures = [image.picture]
  } else {
    const cached = await loadUploadAnalysisCache(
      accountId,
      input.uploadId,
      upload.value
    ).catch((): Awaited<ReturnType<typeof loadUploadAnalysisCache>> => ({
      artifacts: null,
      pictures: null,
      understandingByNotes: {}
    }))
    const cachedUnderstanding = cached.understandingByNotes[notesKey]

    if (cached.artifacts && (cachedUnderstanding || cached.pictures)) {
      facts = {
        kind: 'video',
        width: cached.artifacts.width,
        height: cached.artifacts.height,
        durationSeconds: cached.artifacts.durationSeconds,
        byteSize: upload.byteSize
      }
      pictures = cached.pictures ?? []
      frameTimes = cached.artifacts.frameTimes
      hasAudio = cached.artifacts.hasAudio
      heard = {
        text: cached.artifacts.transcript,
        note: cached.artifacts.transcriptNote,
        usage: EMPTY_USAGE
      }
      if (cachedUnderstanding) {
        precomputedUnderstanding = {
          analysis: cachedUnderstanding.analysis,
          searchTopics: cachedUnderstanding.searchTopics
        }
      }
    } else {
      const download = await downloadToTemp(upload.value, abortSignal)
      try {
        // Its speech is transcribed while its frames are taken: the posts are
        // written from what it says as well as what it shows.
        const info = await probeVideo(download.file, abortSignal)
        const [video, transcript] = await Promise.all([
          inspectVideo(download.file, abortSignal),
          cached.artifacts
            ? Promise.resolve({
                text: cached.artifacts.transcript,
                note: cached.artifacts.transcriptNote,
                usage: EMPTY_USAGE
              })
            : hearVideo(accountId, download.file, info, abortSignal)
        ])
        heard = transcript
        facts = {
          kind: 'video',
          width: video.width,
          height: video.height,
          durationSeconds: video.durationSeconds,
          byteSize: upload.byteSize
        }
        pictures = video.frames.map(f => f.picture)
        frameTimes = video.frames.map(f => f.atSeconds)
        hasAudio = video.hasAudio
      } catch (err) {
        if (err instanceof UnreadableMediaError)
          throw new MediaUploadError(err.message)
        throw err
      } finally {
        await download.remove()
      }
    }
  }

  const ctx = await context
  const result = await withAiSpend({ source: 'posts', accountId }, () =>
    writeMediaPosts({
      ctx,
      media: {
        kind: facts.kind,
        width: facts.width,
        height: facts.height,
        durationSeconds: facts.durationSeconds,
        hasAudio,
        frameTimes,
        transcript: heard?.text ?? '',
        transcriptNote: heard?.note ?? ''
      },
      pictures,
      targets,
      notes: input.notes,
      precomputedUnderstanding,
      abortSignal
    })
  )

  if (facts.kind === 'video') {
    await saveUploadAnalysisCache({
      accountId,
      uploadId: input.uploadId,
      uploadValue: upload.value,
      artifacts: {
        width: facts.width,
        height: facts.height,
        durationSeconds: facts.durationSeconds,
        byteSize: facts.byteSize,
        hasAudio,
        frameTimes: frameTimes ?? [],
        transcript: heard?.text ?? '',
        transcriptNote: heard?.note ?? ''
      },
      ...(pictures.length > 0 ? { pictures } : {}),
      notesKey,
      understanding: {
        analysis: result.analysis,
        searchTopics: result.searchTopics ?? [],
        updatedAt: Date.now()
      }
    }).catch(() => {})
  }

  const warnings: AnalyzeResult['warnings'] = {}
  if (facts.kind === 'video') {
    for (const { platform } of targets) {
      const warning = videoWarning(platform, facts)
      if (warning) warnings[platform] = warning
    }
  }
  return {
    media: facts,
    analysis: result.analysis,
    posts: result.posts,
    structuredPosts: result.structuredPosts,
    warnings
  }
}

export interface CreatedMediaPost {
  platform: PlatformId
  draftId: string
}

/**
 * Makes the posts: one per draft, each with its own copy of the uploaded
 * file as its image (post_media) or its video (post_videos), approved when
 * the user is publishing or scheduling them now. The upload itself is
 * deleted once every post has its copy.
 */
export async function createPostsFromUpload(
  accountId: string,
  input: {
    uploadId: string
    fileName: string | null
    summary: string
    /** What the AI saw in the media, kept for Regenerate; null when not sent. */
    analysis?: MediaAnalysis | null
    /** The author's notes, kept for Regenerate. */
    notes?: string
    /** The goal the posts serve (null: none), kept for Regenerate. */
    goalId?: string | null
    posts: MediaPostDraft[]
    approved: boolean
    /**
     * The skills the posts were written with (SkillChoice, as the writing
     * was asked for): saved on each post as "Written with".
     */
    skillIds?: SkillChoice
    /**
     * The size and length the look at it found (analyzeUpload), as the
     * browser sends them back: shown with the post, never used to publish
     * it, so they are not read again (that would deploy ffmpeg with the page).
     */
    media: {
      width: number | null
      height: number | null
      durationSeconds: number | null
    }
  }
): Promise<CreatedMediaPost[]> {
  const upload = await loadUpload(accountId, input.uploadId)
  const size = (n: number | null) =>
    n !== null && Number.isFinite(n) && n > 0
      ? Math.min(Math.round(n), 100_000)
      : null
  const width = size(input.media.width)
  const height = size(input.media.height)
  const image = upload.kind === 'image' ? { width, height } : null
  const video =
    upload.kind === 'video'
      ? { width, height, durationSeconds: size(input.media.durationSeconds) }
      : null

  // As the writing had them (loadMediaContext): with the picked goal's own.
  const skills = await loadChosenSkills(
    accountId,
    input.skillIds ?? null,
    typeof input.goalId === 'string' ? [input.goalId] : []
  )
  const created: CreatedMediaPost[] = []
  const now = new Date()
  for (const post of input.posts) {
    const formatId = uploadFormatOf(upload.kind, post.platform)
    if (!formatId) continue
    const draft = { ...post, formatId }
    const columns = draftColumnsOf(draft)
    const isScript = FORMATS[formatId].structure === 'script'
    const draftId = randomUUID()
    const fileUrl = await copyStoredFileToDraft(upload.value, draftId, upload)
    const text = {
      hook: columns.hook,
      body: columns.body,
      cta: columns.cta,
      hashtags: columns.hashtags,
      payload: columns.payload
    }
    try {
      await db.transaction(async tx => {
        await tx.insert(postDraftsTable).values({
          id: draftId,
          accountId,
          platform: post.platform,
          formatId,
          formatVersion: FORMATS[formatId].version,
          hook: columns.hook,
          body: columns.body,
          originalHook: columns.hook,
          originalBody: columns.body,
          cta: columns.cta,
          firstComment: columns.firstComment,
          hashtags: columns.hashtags,
          charCount:
            formatId === DEFAULT_FORMAT
              ? postCharCount(text)
              : formatCharCount(formatId, text),
          payload: {
            ...columns.payload,
            upload: {
              kind: upload.kind,
              fileName: input.fileName,
              summary: input.summary.slice(0, 1000),
              ...storedAnalysisFields({
                analysis: input.analysis ?? null,
                notes: input.notes ?? '',
                goalId: input.goalId
              })
            }
          },
          // A Short is a video by its format; every other post says so.
          mediaFormat:
            upload.kind === 'image' ? 'image' : isScript ? null : 'video',
          skillsUsed: skillsUsedFor(skills, {
            contentTypes: ['post'],
            platforms: [post.platform]
          }),
          status: input.approved ? 'approved' : 'draft',
          approvedAt: input.approved ? now : null
        })
        if (image) {
          await tx.insert(postMediaTable).values({
            draftId,
            version: 1,
            status: 'active',
            mode: 'upload',
            imageUrl: fileUrl,
            altText: draft.altText.trim() || null,
            metadata: {
              source: REVIEWER_UPLOAD_SOURCE,
              fallbackApplied: false,
              width: image.width,
              height: image.height,
              fileName: input.fileName
            }
          })
        }
        if (video) {
          await tx.insert(postVideosTable).values({
            draftId,
            version: 1,
            status: 'ready',
            provider: UPLOADED_VIDEO_PROVIDER,
            modelId: UPLOADED_VIDEO_MODEL_ID,
            prompt: '',
            aspectRatio:
              video.width && video.height
                ? aspectRatioOf(video.width, video.height)
                : 'unknown',
            width: video.width ?? 0,
            height: video.height ?? 0,
            durationSeconds: Math.round(video.durationSeconds ?? 0),
            videoUrl: fileUrl,
            mediaType: upload.mediaType,
            byteSize: upload.byteSize,
            metadata: { source: 'upload', fileName: input.fileName },
            completedAt: now
          })
        }
      })
    } catch (err) {
      await deleteStoredImages([fileUrl])
      throw err
    }
    created.push({ platform: post.platform, draftId })
  }

  if (created.length === input.posts.length) {
    await deleteStoredImages([upload.value])
    await clearUploadAnalysisCache(accountId, input.uploadId, upload.value)
  }
  return created
}
