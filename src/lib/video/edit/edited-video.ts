import 'server-only'

import { db } from '@/db'
import { postDraftsTable, postVideosTable, type PostVideo } from '@/db/schema'
import { isPlatformId, type PlatformId } from '@/lib/platforms'
import { assertPostChangeable } from '@/lib/publishing/post-lock'
import { and, desc, eq, isNull, lt, or, sql } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { loadBrandTheme } from '~/lib/ai/context'
import { isUniqueViolation } from '~/lib/db-errors'
import { readSpeech } from '~/lib/media-upload/inspect'
import { downloadToTemp } from '~/lib/media-upload/service'
import { loadCanvasFonts } from '~/lib/media/canvas/fonts'
import {
  copyStoredFileToDraft,
  loadStoredBytes,
  storeDraftFile,
  viewableImageUrl
} from '~/lib/media/image-store'
import { EDITOR_MODEL_ID, EDITOR_PROVIDER } from '../models'
import {
  canRecordHere,
  fail,
  GENERATION_TIMEOUT_MS,
  inBackground,
  markReady,
  MAX_RENDER_ATTEMPTS,
  RENDER_LEASE_MS,
  unavailableReason,
  viewOf,
  type VideoView
} from '../post-video'
import { findFfmpeg } from '../render/binaries'
import { renderCaption, type CaptionTheme } from './captions'
import { narratedCut, type SourceSpeech } from './moments'
import { musicTrackOf, musicTrackPath } from './music'
import {
  ASPECT_SIZE,
  aspectsFor,
  captionColors,
  cleanPlan,
  parseEditPlan,
  planKey,
  planProblem,
  planSeconds,
  regeneratedPlan,
  type CaptionColors,
  type CustomMusic,
  type EditAspect,
  type EditPlan
} from './plan'
import { renderEdit } from './render'

/**
 * A post's short video edited from the user's own files (Create from media
 * → Short video): started when the posts are made, and again whenever the
 * reviewer changes the edit on the post page. It shares the recorder's row
 * and lifecycle (post_videos, ../post-video.ts): the row is inserted as
 * `generating` with the plan as its prompt (one per post at a time, by the
 * unique index), rendered after the response by whoever claims it first (a
 * lease on last_checked_at), and made the post's video when ready, the one
 * before kept until then.
 *
 * Posts made together from the same files with the same edit (the 9:16
 * Reel, Short and Facebook Reel of one upload) render once: the first
 * stores the file, the others copy it (metadata.renderKey). Regenerate
 * never copies: it is asked for because the video should come out new.
 */

/**
 * Part of every render key: raised whenever the renderer's output changes
 * (where words sit, when they show), so an edit is not copied from a video
 * the old renderer made.
 */
const RENDER_VERSION = 4

/** Renders started in this process, one at a time: each takes the CPU. */
let queue: Promise<unknown> = Promise.resolve()
function oneAtATime<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task)
  queue = run.catch(() => {})
  return run
}

type EditedDraft = {
  id: string
  accountId: string
  platform: PlatformId
  hook: string
  payload: Record<string, unknown> | null
  postedAt: Date | null
}

/** The post, when it is this identity's (any identity's, without one). */
async function loadDraft(
  draftId: string,
  accountId?: string
): Promise<EditedDraft | null> {
  const [draft] = await db
    .select({
      id: postDraftsTable.id,
      accountId: postDraftsTable.accountId,
      platform: postDraftsTable.platform,
      hook: postDraftsTable.hook,
      payload: postDraftsTable.payload,
      postedAt: postDraftsTable.postedAt
    })
    .from(postDraftsTable)
    .where(
      accountId
        ? and(
            eq(postDraftsTable.id, draftId),
            eq(postDraftsTable.accountId, accountId)
          )
        : eq(postDraftsTable.id, draftId)
    )
    .limit(1)
  if (!draft || !isPlatformId(draft.platform)) return null
  return { ...draft, platform: draft.platform }
}

/** "launch-day-instagram-v2.mp4". */
function fileNameFor(draft: EditedDraft, version: number): string {
  const slug = draft.hook
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '')
  return `${slug || 'short-video'}-${draft.platform}-v${version}.mp4`
}

export type StartEditOutcome =
  | { status: 'started'; videoId: string }
  | { status: 'already_running' }
  | { status: 'failed'; error: string }

/**
 * Starts rendering a plan for a post. The plan's sources and music must be
 * this post's own copies (its storage prefix), as made by
 * createShortVideoPosts or kept from the post's last edit.
 */
export async function startEditedVideo(options: {
  draftId: string
  plan: EditPlan
  /** 'regenerate' renders anew, never copying an earlier video. */
  trigger: 'created' | 'reviewer' | 'regenerate'
}): Promise<StartEditOutcome> {
  const problem = planProblem(options.plan) ?? unavailableReason()
  if (problem) return { status: 'failed', error: problem }
  const { width, height } = ASPECT_SIZE[options.plan.aspect]
  let rowId: string
  try {
    const [row] = await db
      .insert(postVideosTable)
      .values({
        draftId: options.draftId,
        version: sql`(select coalesce(max(${postVideosTable.version}), 0) + 1 from ${postVideosTable} where ${postVideosTable.draftId} = ${options.draftId})`,
        status: 'generating',
        provider: EDITOR_PROVIDER,
        modelId: EDITOR_MODEL_ID,
        prompt: JSON.stringify(options.plan),
        aspectRatio: options.plan.aspect,
        width,
        height,
        durationSeconds: Math.max(1, Math.round(planSeconds(options.plan))),
        mediaType: 'video/mp4',
        metadata: {
          method: 'editor',
          trigger: options.trigger,
          renderKey: `${RENDER_VERSION}:${planKey(options.plan)}`
        }
      })
      .returning({ id: postVideosTable.id })
    rowId = row!.id
  } catch (err) {
    if (isUniqueViolation(err)) return { status: 'already_running' }
    throw err
  }
  inBackground(async () => {
    const [row] = await db
      .select()
      .from(postVideosTable)
      .where(eq(postVideosTable.id, rowId))
      .limit(1)
    if (row) await advanceEditedVideo(row)
  })
  return { status: 'started', videoId: rowId }
}

/** A ready render of the same edit for another post of the same identity, to copy. */
async function sameRender(row: PostVideo, accountId: string) {
  const key = row.metadata?.renderKey
  if (typeof key !== 'string') return null
  const [match] = await db
    .select({
      videoUrl: postVideosTable.videoUrl,
      byteSize: postVideosTable.byteSize,
      durationSeconds: postVideosTable.durationSeconds
    })
    .from(postVideosTable)
    .innerJoin(postDraftsTable, eq(postDraftsTable.id, postVideosTable.draftId))
    .where(
      and(
        eq(postDraftsTable.accountId, accountId),
        eq(postVideosTable.provider, EDITOR_PROVIDER),
        sql`${postVideosTable.status} in ('ready', 'superseded')`,
        sql`${postVideosTable.metadata}->>'renderKey' = ${key}`,
        sql`${postVideosTable.videoUrl} is not null`
      )
    )
    .orderBy(desc(postVideosTable.completedAt))
    .limit(1)
  return match ?? null
}

/** The words-on-screen look, from the brand. */
async function captionThemeFor(accountId: string): Promise<CaptionTheme> {
  const brand = await loadBrandTheme(accountId)
  const fonts = await loadCanvasFonts(brand)
  return {
    fonts: fonts.fonts,
    family: fonts.heading,
    weight: fonts.headingWeight === 800 ? 800 : 700,
    ...captionColors(brand)
  }
}

/** A file the plan uses, on disk: a video as stored, a photo upright as JPEG. */
async function openSource(
  workDir: string,
  source: EditPlan['sources'][number]
): Promise<{ file: string; remove: () => Promise<void> }> {
  if (source.kind === 'video') return downloadToTemp(source.ref)
  const file = path.join(workDir, `photo-${source.id}.jpg`)
  // ffmpeg ignores a photo's EXIF turn: sharp applies it.
  const upright = await sharp(await loadStoredBytes(source.ref), {
    failOn: 'none'
  })
    .rotate()
    .resize({
      width: 2400,
      height: 2400,
      fit: 'inside',
      withoutEnlargement: true
    })
    .flatten({ background: '#000000' })
    .jpeg({ quality: 90 })
    .toBuffer()
  await writeFile(file, upright)
  return { file, remove: () => rm(file, { force: true }) }
}

/** The plan's music on disk, or null (with why, when it was asked for). */
async function musicFileFor(
  plan: EditPlan,
  workDir: string
): Promise<{ file: string | null; custom: boolean; warning: string | null }> {
  if (plan.music.volume <= 0) return { file: null, custom: false, warning: null }
  if (plan.music.custom) {
    try {
      const ext = path.extname(plan.music.custom.ref) || '.m4a'
      const file = path.join(workDir, `music${ext}`)
      await writeFile(file, await loadStoredBytes(plan.music.custom.ref))
      return { file, custom: true, warning: null }
    } catch (err) {
      console.warn('Could not load the custom music:', err)
      return {
        file: null,
        custom: false,
        warning: 'Your music could not be loaded, so the video has none.'
      }
    }
  }
  const track = musicTrackOf(plan.music.trackId)
  if (!track) return { file: null, custom: false, warning: null }
  const file = path.join(process.cwd(), musicTrackPath(track.id))
  try {
    await access(file)
    return { file, custom: false, warning: null }
  } catch {
    return {
      file: null,
      custom: false,
      warning: `The music "${track.label}" is not on this server, so the video has none.`
    }
  }
}

/**
 * Renders one edited video, once: claimed with a lease so a page poll and
 * the job pass never render it twice, given up after a few tries or half an
 * hour. Never throws.
 */
export async function advanceEditedVideo(row: PostVideo): Promise<void> {
  try {
    await renderClaimed(row)
  } catch (err) {
    console.error(`Could not render edited video ${row.id}:`, err)
    const reason = err instanceof Error && err.message ? err.message : ''
    await fail(
      row.id,
      `The video could not be made${reason ? `: ${reason}` : '.'}`
    )
  }
}

async function renderClaimed(row: PostVideo): Promise<void> {
  const now = Date.now()
  if (row.status !== 'generating') return
  if (now - row.createdAt.getTime() > GENERATION_TIMEOUT_MS) {
    await fail(row.id, 'The video took too long to make. Try again.')
    return
  }
  if (!(await canRecordHere())) return
  const [claimed] = await db
    .update(postVideosTable)
    .set({
      lastCheckedAt: new Date(),
      metadata: sql`${postVideosTable.metadata} || jsonb_build_object('renderAttempts', coalesce((${postVideosTable.metadata}->>'renderAttempts')::int, 0) + 1)`,
      updatedAt: new Date()
    })
    .where(
      and(
        eq(postVideosTable.id, row.id),
        eq(postVideosTable.status, 'generating'),
        or(
          isNull(postVideosTable.lastCheckedAt),
          lt(postVideosTable.lastCheckedAt, new Date(now - RENDER_LEASE_MS))
        )
      )
    )
    .returning({ metadata: postVideosTable.metadata })
  if (!claimed) return
  if (Number(claimed.metadata.renderAttempts) > MAX_RENDER_ATTEMPTS) {
    await fail(row.id, 'The video could not be made. Try again.')
    return
  }
  const plan = parseEditPlan(row.prompt)
  if (!plan) {
    await fail(
      row.id,
      'The edit could not be read. Edit the video and make it again.'
    )
    return
  }
  const draft = await loadDraft(row.draftId)
  if (!draft) return

  await oneAtATime(async () => {
    // The same edit already made for a sibling post: copied, not rendered.
    const same =
      row.metadata?.trigger === 'regenerate'
        ? null
        : await sameRender(row, draft.accountId)
    if (same?.videoUrl) {
      const videoUrl = await copyStoredFileToDraft(same.videoUrl, draft.id, {
        mediaType: 'video/mp4',
        extension: 'mp4'
      })
      await markReady(row, draft.id, {
        videoUrl,
        mediaType: 'video/mp4',
        byteSize: same.byteSize ?? 0,
        durationSeconds: same.durationSeconds,
        metadata: { ...claimed.metadata, copiedFrom: 'same-edit' }
      })
      return
    }

    const ffmpeg = await findFfmpeg()
    const workDir = path.join(tmpdir(), `edit-${randomUUID()}`)
    await mkdir(workDir, { recursive: true })
    const started = Date.now()
    try {
      const theme = await captionThemeFor(draft.accountId)
      const music = await musicFileFor(plan, workDir)
      const rendered = await renderEdit({
        plan,
        ffmpeg,
        workDir,
        openSource: source => openSource(workDir, source),
        caption: (text, box) =>
          renderCaption(text, plan.aspect, plan.captionStyle, theme, box),
        musicFile: music.file,
        musicIsCustom: music.custom
      })
      const bytes = await readFile(rendered.file)
      const videoUrl = await storeDraftFile(draft.id, {
        buffer: bytes,
        mediaType: 'video/mp4',
        extension: 'mp4'
      })
      await markReady(row, draft.id, {
        videoUrl,
        mediaType: 'video/mp4',
        byteSize: bytes.length,
        durationSeconds: Math.max(1, Math.round(rendered.seconds)),
        metadata: {
          ...claimed.metadata,
          renderMs: Date.now() - started,
          warnings: [music.warning].filter(Boolean)
        }
      })
    } finally {
      await rm(workDir, { recursive: true, force: true })
    }
  })
}

/** What the post page shows of an edited video, and the edit to change. */
export interface EditedVideoState {
  platform: PlatformId
  /** The shapes this platform takes. */
  aspects: readonly EditAspect[]
  /** The newest edit, with where its files are left out. */
  plan: EditPlan
  /** Each source, to play in the editor: a signed link by source id. */
  sourceUrls: Record<string, string>
  /** The user's own music, to play in the editor. */
  customMusicUrl: string | null
  /** The words on screen's colours, from the brand, for the preview. */
  captionColors: CaptionColors
  running: VideoView | null
  ready: VideoView | null
  failed: VideoView | null
  /** Published or marked posted: no new edit. */
  locked: string | null
  unavailable: string | null
}

/** A plan for the browser: where the files are is the server's to know. */
export function publicPlan(plan: EditPlan): EditPlan {
  return {
    ...plan,
    sources: plan.sources.map(s => ({ ...s, ref: '', origin: '' })),
    music: {
      ...plan.music,
      custom: plan.music.custom
        ? { ref: '', origin: '', name: plan.music.custom.name }
        : null
    }
  }
}

/** A post's edited videos, newest first. */
const recentRows = (draftId: string) =>
  db
    .select()
    .from(postVideosTable)
    .where(
      and(
        eq(postVideosTable.draftId, draftId),
        eq(postVideosTable.provider, EDITOR_PROVIDER),
        sql`${postVideosTable.status} <> 'superseded'`
      )
    )
    .orderBy(desc(postVideosTable.version))
    .limit(5)

/** The newest edit of the post, from its newest row of any status. */
async function currentPlan(draftId: string): Promise<EditPlan | null> {
  const [row] = await db
    .select({ prompt: postVideosTable.prompt })
    .from(postVideosTable)
    .where(
      and(
        eq(postVideosTable.draftId, draftId),
        eq(postVideosTable.provider, EDITOR_PROVIDER)
      )
    )
    .orderBy(desc(postVideosTable.version))
    .limit(1)
  return parseEditPlan(row?.prompt)
}

/**
 * Where a post's edited video stands, with its edit. One not yet rendered
 * is rendered after this answer. Null when the post is not this identity's
 * or has no edited video.
 */
export async function getEditedVideoState(
  accountId: string,
  draftId: string
): Promise<EditedVideoState | null> {
  const draft = await loadDraft(draftId, accountId)
  if (!draft) return null
  const rows = await recentRows(draftId)
  const plan = await currentPlan(draftId)
  if (!plan) return null

  const running = rows.find(r => r.status === 'generating')
  if (running) inBackground(() => advanceEditedVideo(running))

  let locked: string | null = null
  try {
    await assertPostChangeable(draft)
  } catch (err) {
    locked =
      err instanceof Error ? err.message : 'This post can no longer change.'
  }
  const ready = rows.find(r => r.status === 'ready')
  const newest = rows[0]
  const failed =
    newest?.status === 'failed' && (!ready || newest.version > ready.version)
      ? newest
      : undefined

  const sourceUrls: Record<string, string> = {}
  for (const source of plan.sources) {
    sourceUrls[source.id] = await viewableImageUrl(source.ref)
  }
  return {
    platform: draft.platform,
    aspects: aspectsFor(draft.platform),
    plan: publicPlan(plan),
    sourceUrls,
    customMusicUrl: plan.music.custom
      ? await viewableImageUrl(plan.music.custom.ref)
      : null,
    captionColors: captionColors(await loadBrandTheme(accountId)),
    running: running
      ? await viewOf(running, fileNameFor(draft, running.version))
      : null,
    ready: ready
      ? await viewOf(ready, fileNameFor(draft, ready.version))
      : null,
    failed: failed
      ? await viewOf(failed, fileNameFor(draft, failed.version))
      : null,
    locked,
    unavailable: unavailableReason()
  }
}

/**
 * The reviewer's new edit of a post's video: held to the post's own files
 * and the shapes its platform takes, then rendered. `music` is new music
 * the user uploaded for it (already copied to the post), when there is.
 * Throws PostLockedError for a post that went out.
 */
export async function saveEditedVideo(options: {
  accountId: string
  draftId: string
  plan: unknown
  music?: CustomMusic | null
}): Promise<StartEditOutcome | { status: 'not_found' }> {
  const draft = await loadDraft(options.draftId, options.accountId)
  if (!draft) return { status: 'not_found' }
  await assertPostChangeable(draft)
  const current = await currentPlan(draft.id)
  if (!current) return { status: 'not_found' }
  const plan = cleanPlan(options.plan, current.sources, {
    customMusic: options.music ?? current.music.custom
  })
  // New music replaces the old: a plan that asked for custom music gets it.
  if (options.music && !plan.music.custom)
    plan.music = { ...plan.music, trackId: null, custom: options.music }
  if (!aspectsFor(draft.platform).includes(plan.aspect)) {
    plan.aspect = aspectsFor(draft.platform)[0]!
  }
  return startEditedVideo({ draftId: draft.id, plan, trigger: 'reviewer' })
}

/** Whether the reviewer ever changed the post's edit on the post page. */
async function editedByReviewer(draftId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: postVideosTable.id })
    .from(postVideosTable)
    .where(
      and(
        eq(postVideosTable.draftId, draftId),
        eq(postVideosTable.provider, EDITOR_PROVIDER),
        sql`${postVideosTable.metadata}->>'trigger' = 'reviewer'`
      )
    )
    .limit(1)
  return Boolean(row)
}

/** The plan's clips someone speaks over, each read once from the post's copy. */
async function speechOf(plan: EditPlan): Promise<SourceSpeech[]> {
  const speech: SourceSpeech[] = []
  for (const source of plan.sources) {
    if (source.kind !== 'video' || !source.hasAudio) continue
    if (!plan.segments.some(s => s.sourceId === source.id)) continue
    const download = await downloadToTemp(source.ref)
    try {
      const read = await readSpeech(
        download.file,
        source.durationSeconds ?? 0
      )
      if (read?.narrated) speech.push({ sourceId: source.id, pauses: read.pauses })
    } catch (err) {
      // Only shapes the edit: the clip is then cut as before.
      console.warn(`Could not read the sound of ${source.id}:`, err)
    } finally {
      await download.remove()
    }
  }
  return speech
}

/**
 * Makes the post's video again from its current edit, rendered anew (the
 * latest renderer, the brand's current fonts and colours), with the frame
 * filled as a new plan would (regeneratedPlan). An edit the reviewer never
 * changed is also cut as a new one would be over a clip someone speaks
 * over (narratedCut: whole phrases, in order, one hook title, no music).
 * The video before stays until the new one is ready. Throws
 * PostLockedError for a post that went out.
 */
export async function regenerateEditedVideo(options: {
  accountId: string
  draftId: string
}): Promise<StartEditOutcome | { status: 'not_found' }> {
  const draft = await loadDraft(options.draftId, options.accountId)
  if (!draft) return { status: 'not_found' }
  await assertPostChangeable(draft)
  const current = await currentPlan(draft.id)
  if (!current) return { status: 'not_found' }
  let plan = regeneratedPlan(current)
  if (!(await editedByReviewer(draft.id))) {
    const speech = await speechOf(plan)
    if (speech.length > 0) plan = narratedCut(plan, speech)
  }
  return startEditedVideo({
    draftId: draft.id,
    plan,
    trigger: 'regenerate'
  })
}
