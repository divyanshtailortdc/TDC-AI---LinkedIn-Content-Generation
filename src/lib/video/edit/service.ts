import 'server-only'

import { db } from '@/db'
import { postDraftsTable } from '@/db/schema'
import {
  DEFAULT_FORMAT,
  formatCharCount,
  FORMATS,
  type FormatId
} from '@/lib/formats'
import type { PlatformId } from '@/lib/platforms'
import { postCharCount } from '@/lib/post-text'
import { randomUUID } from 'node:crypto'
import { writeMediaPosts, type MediaAnalysis } from '~/lib/ai/skills/media-post'
import { withAiSpend } from '~/lib/ai/spend'
import { skillsUsedFor, type SkillChoice } from '~/lib/skill-library'
import { loadChosenSkills } from '~/lib/skill-library/server'
import { draftColumnsOf, type MediaPostDraft } from '~/lib/media-upload/drafts'
import {
  inspectImage,
  inspectVideo,
  UnreadableMediaError,
  type ModelImage
} from '~/lib/media-upload/inspect'
import {
  MUSIC_MAX_BYTES,
  musicTypeByExtension,
  musicTypeOf,
  SHORT_VIDEO_MAX_FILES,
  SHORT_VIDEO_MAX_TOTAL_BYTES,
  UPLOAD_IMAGE_MIN_EDGE,
  uploadFormatOf,
  validateMusicFile,
  videoWarning
} from '~/lib/media-upload/rules'
import {
  downloadToTemp,
  loadUpload,
  MediaUploadError
} from '~/lib/media-upload/service'
import { loadMediaContext } from '~/lib/media-upload/goal'
import { storedAnalysisFields } from '~/lib/media-upload/stored-analysis'
import {
  canStoreUploads,
  copyStoredFileToDraft,
  createUploadTarget,
  deleteStoredImages,
  loadStoredBytes,
  statStoredFile,
  uploadIdOf,
  uploadValueOf
} from '~/lib/media/image-store'
import { startEditedVideo } from './edited-video'
import {
  buildDefaultPlan,
  type ShownFrame,
  type SourceHolds,
  type SourceSpeech
} from './moments'
import {
  ASPECT_SIZE,
  aspectsFor,
  cleanPlan,
  defaultAspectFor,
  EDIT_ASPECTS,
  planProblem,
  planSeconds,
  regeneratedPlan,
  TARGET_SECONDS,
  type CustomMusic,
  type EditAspect,
  type EditPlan,
  type EditSource
} from './plan'

/**
 * Short video, on the server: several uploaded clips and photos are looked
 * at together (one model call, the same one Create from media makes, which
 * also picks the video's moments), and the posts are made, each with its own
 * copy of the files and its own edit, rendered in the background
 * (./edited-video.ts). Uploads go to the bucket as Create from media's do
 * (../../media-upload/service.ts startUpload).
 */

const NO_STORAGE =
  'Uploading media needs file storage, which is not set up on this server (STORAGE_BUCKET).'

/** Pictures shown to the model for all the files together: as many as for one long video. */
const FRAME_BUDGET = 16

/** A file of the set, as the browser names it. */
export interface ShortVideoFileInput {
  uploadId: string
  fileName: string | null
}

export interface ShortVideoAnalysis {
  /** Each file, as an edit's source; its ref is the upload's id for the browser. */
  sources: EditSource[]
  analysis: MediaAnalysis
  posts: MediaPostDraft[]
  /** The first edit, in the first platform's shape. */
  plan: EditPlan
  warnings: Partial<Record<PlatformId, string>>
}

/** Frames for each video: a share of the budget by size, at least two each. */
function frameShares(
  files: Array<{ kind: 'image' | 'video'; byteSize: number }>
): number[] {
  const images = files.filter(f => f.kind === 'image').length
  const videoBytes = files
    .filter(f => f.kind === 'video')
    .reduce((sum, f) => sum + f.byteSize, 0)
  const budget = Math.max(FRAME_BUDGET - images, 0)
  return files.map(f =>
    f.kind === 'image'
      ? 1
      : Math.max(2, Math.round((budget * f.byteSize) / Math.max(1, videoBytes)))
  )
}

/**
 * Looks at every file (photos as they are, clips as frames where they hold
 * still) and has the model write a post per platform and pick the video's
 * moments, in one call. Nothing is stored. Throws MediaUploadError for a
 * file it cannot read.
 */
export async function analyzeShortVideo(
  accountId: string,
  input: {
    files: ShortVideoFileInput[]
    platforms: PlatformId[]
    notes: string
    /** The goal the posts serve; null for none (media-upload/goal). */
    goalId: string | null
    /** The skills picked (SkillChoice); null for the "always on" ones. */
    skillIds?: SkillChoice
  },
  abortSignal?: AbortSignal
): Promise<ShortVideoAnalysis> {
  const ids = [...new Set(input.files.map(f => f.uploadId))]
  if (ids.length === 0)
    throw new MediaUploadError('Add at least one photo or video clip.')
  if (ids.length > SHORT_VIDEO_MAX_FILES) {
    throw new MediaUploadError(
      `Use at most ${SHORT_VIDEO_MAX_FILES} files for one short video.`
    )
  }
  const uploads = await Promise.all(ids.map(id => loadUpload(accountId, id)))
  const total = uploads.reduce((sum, u) => sum + u.byteSize, 0)
  if (total > SHORT_VIDEO_MAX_TOTAL_BYTES) {
    throw new MediaUploadError(
      'These files are too large together for one short video. Use fewer or smaller files.'
    )
  }
  const targets = input.platforms
    .map(platform => ({
      platform,
      formatId: uploadFormatOf('video', platform)
    }))
    .filter(
      (t): t is { platform: PlatformId; formatId: FormatId } =>
        t.formatId !== null
    )
  if (targets.length === 0)
    throw new MediaUploadError('Pick at least one platform that takes videos.')

  const context = loadMediaContext(accountId, input.goalId, input.skillIds ?? null)
  context.catch(() => {})

  const shares = frameShares(uploads)
  const pictures: ModelImage[] = []
  const frames: ShownFrame[] = []
  const holds: SourceHolds[] = []
  const speech: SourceSpeech[] = []
  const sources: EditSource[] = []
  // One at a time: a clip is downloaded, read and let go before the next.
  for (const [i, upload] of uploads.entries()) {
    abortSignal?.throwIfAborted()
    const id = `s${i + 1}`
    const fileName =
      input.files.find(f => f.uploadId === ids[i])?.fileName?.slice(0, 200) ??
      null
    if (upload.kind === 'image') {
      const image = await inspectImage(await loadStoredBytes(upload.value))
      if (!image)
        throw new MediaUploadError(
          `${fileName ?? `Photo ${i + 1}`} could not be read. The file may be corrupt.`
        )
      if (Math.min(image.width, image.height) < UPLOAD_IMAGE_MIN_EDGE) {
        throw new MediaUploadError(
          `${fileName ?? `Photo ${i + 1}`} is too small (${image.width}×${image.height}). Use photos at least ${UPLOAD_IMAGE_MIN_EDGE}px on each side.`
        )
      }
      pictures.push(image.picture)
      frames.push({ sourceId: id, atSeconds: 0 })
      sources.push({
        id,
        kind: 'image',
        ref: ids[i]!,
        origin: '',
        fileName,
        width: image.width,
        height: image.height,
        durationSeconds: null,
        hasAudio: false
      })
      continue
    }
    const download = await downloadToTemp(upload.value, abortSignal)
    try {
      const video = await inspectVideo(download.file, abortSignal, {
        frames: shares[i],
        pauses: true
      })
      if (video.narrated) speech.push({ sourceId: id, pauses: video.pauses })
      for (const frame of video.frames) {
        pictures.push(frame.picture)
        frames.push({ sourceId: id, atSeconds: frame.atSeconds })
      }
      holds.push({ sourceId: id, holds: video.holds })
      sources.push({
        id,
        kind: 'video',
        ref: ids[i]!,
        origin: '',
        fileName,
        width: video.width,
        height: video.height,
        durationSeconds: video.durationSeconds,
        hasAudio: video.hasAudio
      })
    } catch (err) {
      if (err instanceof UnreadableMediaError) {
        throw new MediaUploadError(
          `${fileName ?? `Clip ${i + 1}`}: ${err.message}`
        )
      }
      throw err
    } finally {
      await download.remove()
    }
  }

  const ctx = await context
  const fileNumber = new Map(sources.map((s, i) => [s.id, i + 1]))
  const result = await withAiSpend({ source: 'posts', accountId }, () =>
    writeMediaPosts({
      ctx,
      media: {
        kind: 'video',
        width: null,
        height: null,
        durationSeconds: null,
        hasAudio: sources.some(s => s.hasAudio),
        set: {
          files: sources.map(s => ({
            kind: s.kind,
            width: s.width,
            height: s.height,
            durationSeconds: s.durationSeconds,
            hasAudio: s.hasAudio,
            narrated: speech.some(x => x.sourceId === s.id)
          })),
          frames: frames.map(f => {
            const source = sources.find(s => s.id === f.sourceId)
            return {
              file: fileNumber.get(f.sourceId)!,
              atSeconds: source?.kind === 'video' ? f.atSeconds : null
            }
          })
        },
        reel: { targetSeconds: TARGET_SECONDS }
      },
      pictures,
      targets,
      notes: input.notes,
      abortSignal
    })
  )

  const plan = buildDefaultPlan({
    sources,
    frames,
    holds,
    speech,
    reel: result.reel
      ? {
          moments: result.reel.moments,
          music: result.reel.music,
          ownWords: result.reel.ownWords
        }
      : null,
    analysis: result.analysis,
    // The tallest shape a picked platform needs, as the editor first shows
    // it: a wide clip is then fitted, not cut to its middle, for a Reel.
    aspect:
      EDIT_ASPECTS.find(a =>
        targets.some(t => defaultAspectFor(t.platform) === a)
      ) ?? defaultAspectFor(targets[0]!.platform)
  })

  const warnings: ShortVideoAnalysis['warnings'] = {}
  for (const { platform } of targets) {
    const size = ASPECT_SIZE[defaultAspectFor(platform)]
    const warning = videoWarning(platform, {
      durationSeconds: planSeconds(plan),
      ...size
    })
    if (warning) warnings[platform] = warning
  }
  return {
    sources,
    analysis: result.analysis,
    posts: result.posts,
    plan,
    warnings
  }
}

/** A place in the bucket for the browser to put a music file. */
export async function startMusicUpload(
  accountId: string,
  file: { mediaType: string; size: number; fileName?: string | null }
): Promise<{
  uploadId: string
  uploadUrl: string
  mediaType: string
  fileName: string | null
}> {
  if (!canStoreUploads()) throw new MediaUploadError(NO_STORAGE)
  const problem = validateMusicFile({ type: file.mediaType, size: file.size })
  if (problem) throw new MediaUploadError(problem)
  const type = musicTypeOf(file.mediaType)!
  const target = await createUploadTarget(accountId, type)
  return {
    uploadId: uploadIdOf(target.value),
    uploadUrl: target.uploadUrl,
    mediaType: type.mediaType,
    fileName:
      file.fileName
        ?.replace(/[\u0000-\u001f]/g, '')
        .trim()
        .slice(0, 200) || null
  }
}

/** A music upload of this identity's, as stored. */
export async function loadMusicUpload(accountId: string, uploadId: string) {
  const value = uploadValueOf(accountId, uploadId)
  const type = musicTypeByExtension(
    uploadId.slice(uploadId.lastIndexOf('.') + 1)
  )
  const stat = value && type ? await statStoredFile(value) : null
  if (!value || !type || !stat) {
    throw new MediaUploadError(
      'That music file was not found. Upload it again.'
    )
  }
  if (stat.byteSize > MUSIC_MAX_BYTES)
    throw new MediaUploadError('That music file is too large.')
  return { value, ...type }
}

/** Copies an uploaded music file to a post: the post's own custom music. */
export async function musicForDraft(
  music: { value: string; mediaType: string; extension: string },
  draftId: string,
  name: string | null
): Promise<CustomMusic> {
  const ref = await copyStoredFileToDraft(music.value, draftId, music)
  return { ref, origin: music.value, name }
}

export interface CreatedShortVideoPost {
  platform: PlatformId
  draftId: string
  /** Why its video did not start, when it did not; the post is kept. */
  videoError: string | null
}

/**
 * Makes the posts of a short video: one per platform, each with its own
 * copies of the files and the music, its edit in that platform's shape, and
 * its video started. Saved as drafts: the video is reviewed on the post
 * before it is approved. The uploads are deleted once every post has them.
 */
export async function createShortVideoPosts(
  accountId: string,
  input: {
    /** The edit's sources as the browser has them: ref is the upload id. */
    sources: EditSource[]
    plan: unknown
    /** Each platform's shape; a platform's best when missing or not taken. */
    aspects: Partial<Record<PlatformId, EditAspect>>
    music: { uploadId: string; fileName: string | null } | null
    summary: string
    analysis: MediaAnalysis | null
    notes: string
    /** The goal the posts serve (null: none), kept for Regenerate. */
    goalId?: string | null
    posts: MediaPostDraft[]
    /**
     * The skills the posts and the edit were planned with (SkillChoice):
     * saved on each post as "Written with".
     */
    skillIds?: SkillChoice
  }
): Promise<CreatedShortVideoPost[]> {
  if (
    input.sources.length === 0 ||
    input.sources.length > SHORT_VIDEO_MAX_FILES
  ) {
    throw new MediaUploadError('Add between one and ten files.')
  }
  // Every file is this identity's upload, its kind as stored.
  const uploads = await Promise.all(
    input.sources.map(async source => ({
      source,
      upload: await loadUpload(accountId, source.ref)
    }))
  )
  const music = input.music
    ? await loadMusicUpload(accountId, input.music.uploadId)
    : null
  // Checked once, before anything is copied: every post gets this edit.
  const problem = planProblem(
    cleanPlan(
      input.plan,
      uploads.map(({ source, upload }) => ({ ...source, kind: upload.kind }))
    )
  )
  if (problem) throw new MediaUploadError(problem)
  const fileNames = input.sources
    .map(s => s.fileName)
    .filter(Boolean) as string[]
  const fileName =
    input.sources.length === 1
      ? (fileNames[0] ?? null)
      : `${input.sources.length} files${fileNames[0] ? ` (${fileNames[0]}…)` : ''}`

  // As the writing had them (loadMediaContext): with the picked goal's own.
  const skills = await loadChosenSkills(
    accountId,
    input.skillIds ?? null,
    typeof input.goalId === 'string' ? [input.goalId] : []
  )
  const created: CreatedShortVideoPost[] = []
  for (const post of input.posts) {
    const formatId = uploadFormatOf('video', post.platform)
    if (!formatId) continue
    const draftId = randomUUID()
    const copies: string[] = []
    try {
      const sources: EditSource[] = []
      for (const { source, upload } of uploads) {
        const ref = await copyStoredFileToDraft(upload.value, draftId, upload)
        copies.push(ref)
        sources.push({
          ...source,
          kind: upload.kind,
          ref,
          origin: upload.value,
          fileName: source.fileName?.slice(0, 200) ?? null
        })
      }
      const customMusic = music
        ? await musicForDraft(music, draftId, input.music?.fileName ?? null)
        : null
      if (customMusic) copies.push(customMusic.ref)
      const edited = cleanPlan(input.plan, sources, { customMusic })
      const wanted = input.aspects[post.platform]
      const aspect =
        wanted && aspectsFor(post.platform).includes(wanted)
          ? wanted
          : defaultAspectFor(post.platform)
      // A shape the edit was not previewed in: 'fill' that crops it too
      // much becomes 'zoom', as a new plan for that shape would have it.
      const plan =
        aspect === edited.aspect
          ? edited
          : regeneratedPlan({ ...edited, aspect })

      const draft = { ...post, formatId }
      const columns = draftColumnsOf(draft)
      const isScript = FORMATS[formatId].structure === 'script'
      const text = {
        hook: columns.hook,
        body: columns.body,
        cta: columns.cta,
        hashtags: columns.hashtags,
        payload: columns.payload
      }
      await db.insert(postDraftsTable).values({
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
            kind: 'video',
            edited: true,
            fileName,
            summary: input.summary.slice(0, 1000),
            ...storedAnalysisFields({
              analysis: input.analysis,
              notes: input.notes,
              goalId: input.goalId
            })
          }
        },
        // A Short is a video by its format; every other post says so.
        mediaFormat: isScript ? null : 'video',
        // Its text, and the edit its moments were planned in.
        skillsUsed: skillsUsedFor(skills, {
          contentTypes: ['post', 'video'],
          platforms: [post.platform]
        }),
        status: 'draft'
      })
      let videoError: string | null = null
      try {
        const started = await startEditedVideo({
          draftId,
          plan,
          trigger: 'created'
        })
        if (started.status === 'failed') videoError = started.error
      } catch (err) {
        console.error(`Could not start the video of post ${draftId}:`, err)
        videoError = 'The video could not be started. Open the post to make it.'
      }
      created.push({ platform: post.platform, draftId, videoError })
    } catch (err) {
      await deleteStoredImages(copies)
      throw err
    }
  }

  if (created.length === input.posts.length) {
    await deleteStoredImages([
      ...uploads.map(u => u.upload.value),
      ...(music ? [music.value] : [])
    ])
  }
  return created
}
