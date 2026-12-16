import 'server-only'

import { db } from '@/db'
import { mediaPostJobsTable, type MediaPostJob } from '@/db/schema'
import { PLATFORM_IDS, type PlatformId } from '@/lib/platforms'
import { publicErrorMessage } from '@/lib/public-error'
import { and, desc, eq, isNull, lt, sql } from 'drizzle-orm'
import { after } from 'next/server'
import { z } from 'zod'
import { SkillError } from '~/lib/ai/run-skill'
import { cleanSkillChoice, type SkillChoice } from '~/lib/skill-library'
import { uploadValueOf, viewableImageUrl } from '~/lib/media/image-store'
import {
  cleanPlan,
  EDIT_ASPECTS,
  type CustomMusic,
  type EditAspect,
  type EditPlan
} from '~/lib/video/edit/plan'
import {
  analyzeShortVideo,
  type ShortVideoAnalysis
} from '~/lib/video/edit/service'
import type { MediaPostDraft } from './drafts'
import { isOwnGoal } from './goal'
import {
  SHORT_VIDEO_MAX_FILES,
  SHORT_VIDEO_MAX_TOTAL_BYTES,
  uploadFormatOf,
  type UploadKind
} from './rules'
import {
  analyzeUpload,
  loadUpload,
  MediaUploadError,
  targetsFor,
  type AnalyzeResult
} from './service'

/**
 * Create from media's writing, and Short video's planning, as jobs
 * (media_post_jobs): started by a request that answers at once, run after
 * it (`after()`), so they carry on when the user leaves the page, which
 * follows them and picks them up again on return. Until the posts are
 * saved, the job also keeps them (and a short video's edit) as the user
 * changes them. One open job per identity and kind: writing again,
 * starting over or saving closes it.
 *
 * A running job beats every few seconds; one whose process died (a deploy,
 * a dev server restart, the platform's time limit) stops beating and is
 * failed when next read. A job stopped or closed elsewhere is noticed at
 * the next beat, and its model call and ffmpeg cancelled.
 */

export type MediaJobKind = MediaPostJob['kind']
export type MediaPostJobStatus = MediaPostJob['status']

/** What Create from media asked of a job, as stored. */
interface PostJobInput {
  uploadId: string
  fileName: string | null
  kind: UploadKind
  mediaType: string
  byteSize: number
  platforms: PlatformId[]
  notes: string
  /** The goal picked (./goal); null for none, absent on jobs from before. */
  goalId?: string | null
  /** The skills picked (SkillChoice); null or absent for the "always on" ones. */
  skillIds?: SkillChoice
}

/** What Short video asked of a job, as stored. */
interface ShortVideoJobInput {
  files: Array<{
    uploadId: string
    fileName: string | null
    kind: UploadKind
    byteSize: number
  }>
  platforms: PlatformId[]
  notes: string
  /** The goal picked (./goal); null for none, absent on jobs from before. */
  goalId?: string | null
  /** The skills picked (SkillChoice); null or absent for the "always on" ones. */
  skillIds?: SkillChoice
}

/** The posts (and a short video's edit) as the user last left them. */
interface JobEdits {
  drafts: Partial<Record<PlatformId, MediaPostDraft>>
  platforms: PlatformId[]
  /** False when carried over from the writing before, under this one's result. */
  applied: boolean
  /** Short video: the edit, the shape per platform, the user's own music. */
  plan?: unknown
  aspects?: Partial<Record<PlatformId, EditAspect>>
  music?: { uploadId: string; fileName: string | null } | null
}

interface JobViewBase {
  id: string
  status: MediaPostJobStatus
  startedAt: string
  platforms: PlatformId[]
  notes: string
  /** The goal the posts are written for; null for none. */
  goalId: string | null
  /** The skills picked for the writing; null for the "always on" ones. */
  skillIds: SkillChoice
  /** The posts to show: the result, with the user's edits over it. */
  drafts: Partial<Record<PlatformId, MediaPostDraft>> | null
  /** The platforms ticked when the user last edited, else those asked for. */
  selected: PlatformId[]
  error: string | null
}

/** A Create from media job as the page sees it. */
export interface MediaPostJobView extends JobViewBase {
  upload: {
    uploadId: string
    kind: UploadKind
    mediaType: string
    byteSize: number
    fileName: string | null
  }
  /** A link to show the uploaded file again. */
  previewUrl: string | null
  result: AnalyzeResult | null
}

/** A Short video job as the page sees it. */
export interface ShortVideoJobView extends JobViewBase {
  /** Each file, with a link to show and play it again. */
  files: Array<ShortVideoJobInput['files'][number] & { url: string | null }>
  result: ShortVideoAnalysis | null
  /** The edit as the user left it, else as planned; null until done. */
  plan: EditPlan | null
  aspects: Partial<Record<PlatformId, EditAspect>>
  music: { uploadId: string; fileName: string | null; url: string } | null
}

/** How often a running job says it is alive, and checks it should go on. */
const HEARTBEAT_MS = 5_000
/** A running job silent this long is dead. */
export const JOB_STALE_MS = 45_000
/** Jobs older than this are deleted when the identity starts another. */
const JOB_KEPT_MS = 7 * 24 * 60 * 60_000

const DIED =
  'The work stopped before it finished (the server restarted or ran out of time). Start it again.'

/**
 * Jobs this process is running, by id, to stop at once rather than at the
 * next beat: on globalThis, as each route is bundled on its own in dev.
 */
const running: Map<string, AbortController> = ((
  globalThis as { __mediaPostJobs?: Map<string, AbortController> }
).__mediaPostJobs ??= new Map())

const t = mediaPostJobsTable

/** Work after the response, kept alive by the platform; inline outside a request (tests, scripts). */
function inBackground(task: () => Promise<void>) {
  const run = () =>
    task().catch(err => console.error('A media post job failed:', err))
  try {
    after(run)
  } catch {
    void run()
  }
}

/** What the user is told when the work fails. */
export function jobErrorMessage(
  err: unknown,
  fallback = 'The posts could not be written. Try again.'
): string {
  if (err instanceof MediaUploadError) return err.message
  if (err instanceof SkillError) {
    if (err.reason === 'spend_limit') return err.message
    if (err.reason === 'not_configured') return 'AI is not set up on this server.'
    if (err.reason === 'timeout') return 'The AI took too long to answer. Try again.'
  }
  return publicErrorMessage(err, fallback)
}

const platformId = z.enum(PLATFORM_IDS as unknown as [PlatformId, ...PlatformId[]])

const draftSchema = z.object({
  platform: platformId,
  formatId: z.string().max(60).optional(),
  hook: z.string().max(5000).default(''),
  body: z.string().max(20_000).default(''),
  cta: z.string().max(2000).default(''),
  hashtags: z.array(z.string().max(100)).max(30).default([]),
  firstComment: z.string().max(5000).default(''),
  title: z.string().max(200).default(''),
  altText: z.string().max(1000).default('')
})

/** The posts, platform ticks and (short video) edit the page sends as the user changes them. */
export const jobEditsSchema = z.object({
  drafts: z.array(draftSchema).max(PLATFORM_IDS.length),
  platforms: z.array(platformId).max(PLATFORM_IDS.length),
  plan: z.unknown().optional(),
  aspects: z.record(z.string(), z.enum(EDIT_ASPECTS)).optional(),
  music: z
    .object({ uploadId: z.string().max(100), fileName: z.string().max(500).nullable() })
    .nullable()
    .optional()
})

/** Drafts by platform, each in the format this kind of media goes out in. */
function draftsByPlatform(
  kind: UploadKind,
  drafts: ReadonlyArray<Omit<MediaPostDraft, 'formatId'> & { formatId?: string }>
): Partial<Record<PlatformId, MediaPostDraft>> {
  const out: Partial<Record<PlatformId, MediaPostDraft>> = {}
  for (const draft of drafts) {
    const formatId = uploadFormatOf(kind, draft.platform)
    if (formatId) out[draft.platform] = { ...draft, formatId }
  }
  return out
}

/** The kind of media a job's posts go out with. */
const mediaKindOf = (job: MediaPostJob): UploadKind =>
  job.kind === 'short_video'
    ? 'video'
    : (job.input as unknown as PostJobInput).kind

/** The posts a job's result wrote, by platform. */
function resultDrafts(job: MediaPostJob) {
  const result = job.result as unknown as { posts: MediaPostDraft[] } | null
  return result ? draftsByPlatform(mediaKindOf(job), result.posts) : null
}

/** The posts to show: what the job wrote, with the user's edits over it. */
function draftsOf(job: MediaPostJob) {
  const edits = job.edits as unknown as JobEdits | null
  const fromResult = resultDrafts(job)
  if (!edits) return fromResult
  return edits.applied || !fromResult
    ? edits.drafts
    : { ...edits.drafts, ...fromResult }
}

/** The uploads a job was made from, to tell a writing again of the same media. */
const uploadsOf = (job: MediaPostJob): string =>
  job.kind === 'short_video'
    ? (job.input as unknown as ShortVideoJobInput).files
        .map(f => f.uploadId)
        .join(',')
    : (job.input as unknown as PostJobInput).uploadId

/** A running job that stopped beating is failed; anything else as it is. */
async function settled(job: MediaPostJob): Promise<MediaPostJob> {
  if (job.status !== 'running' || Date.now() - job.updatedAt.getTime() < JOB_STALE_MS)
    return job
  const now = new Date()
  const [failed] = await db
    .update(t)
    .set({ status: 'failed', error: DIED, completedAt: now, updatedAt: now })
    .where(and(eq(t.id, job.id), eq(t.status, 'running')))
    .returning()
  return failed ?? job
}

/** A link to an upload of the identity's, or null. */
async function linkTo(accountId: string, uploadId: string): Promise<string | null> {
  const value = uploadValueOf(accountId, uploadId)
  return value ? viewableImageUrl(value).catch(() => null) : null
}

function baseViewOf(job: MediaPostJob): JobViewBase {
  const input = job.input as unknown as {
    platforms: PlatformId[]
    notes: string
    goalId?: string | null
    skillIds?: unknown
  }
  const edits = job.edits as unknown as JobEdits | null
  return {
    id: job.id,
    status: job.status,
    startedAt: job.createdAt.toISOString(),
    platforms: input.platforms,
    notes: input.notes,
    goalId: input.goalId ?? null,
    skillIds: cleanSkillChoice(input.skillIds),
    drafts: draftsOf(job),
    selected: edits?.applied ? edits.platforms : input.platforms,
    error: job.error
  }
}

async function postViewOf(accountId: string, job: MediaPostJob): Promise<MediaPostJobView> {
  const input = job.input as unknown as PostJobInput
  return {
    ...baseViewOf(job),
    upload: {
      uploadId: input.uploadId,
      kind: input.kind,
      mediaType: input.mediaType,
      byteSize: input.byteSize,
      fileName: input.fileName
    },
    previewUrl: await linkTo(accountId, input.uploadId),
    result: (job.result as unknown as AnalyzeResult | null) ?? null
  }
}

async function shortVideoViewOf(
  accountId: string,
  job: MediaPostJob
): Promise<ShortVideoJobView> {
  const input = job.input as unknown as ShortVideoJobInput
  const result = (job.result as unknown as ShortVideoAnalysis | null) ?? null
  const edits = job.edits as unknown as JobEdits | null
  const files = await Promise.all(
    input.files.map(async f => ({ ...f, url: await linkTo(accountId, f.uploadId) }))
  )
  const musicUrl = edits?.applied && edits.music
    ? await linkTo(accountId, edits.music.uploadId)
    : null
  const music =
    edits?.applied && edits.music && musicUrl ? { ...edits.music, url: musicUrl } : null
  // The edit as the user left it, held to the files the job knows; a custom
  // track only while its upload is still there.
  let plan: EditPlan | null = result?.plan ?? null
  if (result && edits?.applied && edits.plan) {
    const custom = music
      ? ((edits.plan as { music?: { custom?: CustomMusic | null } }).music?.custom ?? null)
      : null
    plan = cleanPlan(edits.plan, result.sources, { customMusic: custom })
  }
  return {
    ...baseViewOf(job),
    files,
    result,
    plan,
    aspects: (edits?.applied ? edits.aspects : undefined) ?? {},
    music
  }
}

/** A job as its page sees it. */
async function viewOf(accountId: string, job: MediaPostJob) {
  return job.kind === 'short_video'
    ? shortVideoViewOf(accountId, job)
    : postViewOf(accountId, job)
}

/** Runs a job to its end: the result, the reason it failed, or nothing when stopped. */
async function runJob(
  job: MediaPostJob,
  work: (signal: AbortSignal) => Promise<unknown>,
  failure: string
): Promise<void> {
  const controller = new AbortController()
  running.set(job.id, controller)
  // Alive, and still wanted: a job stopped, closed or replaced stops here.
  const beat = setInterval(() => {
    db.update(t)
      .set({ updatedAt: new Date() })
      .where(and(eq(t.id, job.id), eq(t.status, 'running'), isNull(t.closedAt)))
      .returning({ id: t.id })
      .then(alive => {
        if (alive.length === 0) controller.abort()
      })
      .catch(err => console.error('Media post job heartbeat failed:', err))
  }, HEARTBEAT_MS)
  try {
    const result = await work(controller.signal)
    const now = new Date()
    await db
      .update(t)
      .set({
        status: 'done',
        result: result as Record<string, unknown>,
        completedAt: now,
        updatedAt: now
      })
      .where(and(eq(t.id, job.id), eq(t.status, 'running')))
  } catch (err) {
    // Stopped, closed or replaced: whoever did it already said so.
    if (controller.signal.aborted) return
    if (!(err instanceof MediaUploadError)) {
      console.error(`Media post job ${job.id} (${job.kind}) failed:`, err)
    }
    const now = new Date()
    await db
      .update(t)
      .set({
        status: 'failed',
        error: jobErrorMessage(err, failure),
        completedAt: now,
        updatedAt: now
      })
      .where(and(eq(t.id, job.id), eq(t.status, 'running')))
  } finally {
    clearInterval(beat)
    running.delete(job.id)
  }
}

/**
 * A new running job of this kind for the identity. Its open job of the same
 * kind before it is stopped and closed; the posts edited there carry over,
 * under what this one writes, when it was made from the same media. Jobs
 * older than a week go.
 */
async function openJob(
  accountId: string,
  kind: MediaJobKind,
  input: PostJobInput | ShortVideoJobInput
): Promise<MediaPostJob> {
  const now = new Date()
  const { job, replaced } = await db.transaction(async tx => {
    await tx
      .delete(t)
      .where(
        and(
          eq(t.accountId, accountId),
          lt(t.createdAt, new Date(now.getTime() - JOB_KEPT_MS))
        )
      )
    const before = await tx
      .update(t)
      .set({
        status: sql`case when ${t.status} = 'running' then 'stopped' else ${t.status} end`,
        closedAt: now,
        updatedAt: now
      })
      .where(and(eq(t.accountId, accountId), eq(t.kind, kind), isNull(t.closedAt)))
      .returning()
    const last = before.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0]
    const uploads =
      'files' in input ? input.files.map(f => f.uploadId).join(',') : input.uploadId
    const carried = last && uploadsOf(last) === uploads ? draftsOf(last) : null
    const [created] = await tx
      .insert(t)
      .values({
        accountId,
        kind,
        status: 'running',
        input: input as unknown as Record<string, unknown>,
        edits: carried
          ? ({
              drafts: carried,
              platforms: input.platforms,
              applied: false
            } satisfies JobEdits as unknown as Record<string, unknown>)
          : null
      })
      .returning()
    return { job: created!, replaced: before.map(b => b.id) }
  })
  // Replaced: one this process runs stops now, another at its next beat.
  for (const id of replaced) running.get(id)?.abort()
  return job
}

/** Refuses a goal that is not the identity's (deleted meanwhile, or another's). */
async function assertOwnGoal(accountId: string, goalId: string | null) {
  if (goalId && !(await isOwnGoal(accountId, goalId))) {
    throw new MediaUploadError('That goal was not found. Pick another one.')
  }
}

/**
 * Starts writing posts from an upload (Create from media), and answers at
 * once. Refuses an upload it cannot use (MediaUploadError) before starting.
 */
export async function startMediaPostJob(
  accountId: string,
  request: {
    uploadId: string
    fileName: string | null
    platforms: PlatformId[]
    notes: string
    goalId: string | null
    skillIds?: SkillChoice
  }
): Promise<MediaPostJobView> {
  await assertOwnGoal(accountId, request.goalId)
  const upload = await loadUpload(accountId, request.uploadId)
  if (targetsFor(upload.kind, request.platforms).length === 0) {
    throw new MediaUploadError(
      upload.kind === 'video'
        ? 'Pick at least one platform that takes videos.'
        : 'Pick at least one platform that takes images.'
    )
  }
  const input: PostJobInput = {
    uploadId: request.uploadId,
    fileName: request.fileName,
    kind: upload.kind,
    mediaType: upload.mediaType,
    byteSize: upload.byteSize,
    platforms: request.platforms,
    notes: request.notes,
    goalId: request.goalId,
    skillIds: request.skillIds ?? null
  }
  const job = await openJob(accountId, 'post', input)
  inBackground(() =>
    runJob(
      job,
      signal =>
        analyzeUpload(
          accountId,
          {
            uploadId: input.uploadId,
            platforms: input.platforms,
            notes: input.notes,
            goalId: request.goalId,
            skillIds: input.skillIds ?? null
          },
          signal
        ),
      'The posts could not be written. Try again.'
    )
  )
  return postViewOf(accountId, job)
}

/**
 * Starts planning a short video from several uploads, and answers at once.
 * Refuses files it cannot use (MediaUploadError) before starting.
 */
export async function startShortVideoJob(
  accountId: string,
  request: {
    files: Array<{ uploadId: string; fileName: string | null }>
    platforms: PlatformId[]
    notes: string
    goalId: string | null
    skillIds?: SkillChoice
  }
): Promise<ShortVideoJobView> {
  await assertOwnGoal(accountId, request.goalId)
  const ids = [...new Set(request.files.map(f => f.uploadId))]
  if (ids.length === 0) throw new MediaUploadError('Add at least one photo or video clip.')
  if (ids.length > SHORT_VIDEO_MAX_FILES) {
    throw new MediaUploadError(
      `Use at most ${SHORT_VIDEO_MAX_FILES} files for one short video.`
    )
  }
  const uploads = await Promise.all(ids.map(id => loadUpload(accountId, id)))
  if (uploads.reduce((sum, u) => sum + u.byteSize, 0) > SHORT_VIDEO_MAX_TOTAL_BYTES) {
    throw new MediaUploadError(
      'These files are too large together for one short video. Use fewer or smaller files.'
    )
  }
  if (targetsFor('video', request.platforms).length === 0)
    throw new MediaUploadError('Pick at least one platform that takes videos.')
  const files = ids.map((uploadId, i) => ({
    uploadId,
    fileName:
      request.files.find(f => f.uploadId === uploadId)?.fileName?.slice(0, 200) ?? null,
    kind: uploads[i]!.kind,
    byteSize: uploads[i]!.byteSize
  }))
  const input: ShortVideoJobInput = {
    files,
    platforms: request.platforms,
    notes: request.notes,
    goalId: request.goalId,
    skillIds: request.skillIds ?? null
  }
  const job = await openJob(accountId, 'short_video', input)
  inBackground(() =>
    runJob(
      job,
      signal =>
        analyzeShortVideo(
          accountId,
          {
            files: files.map(f => ({ uploadId: f.uploadId, fileName: f.fileName })),
            platforms: input.platforms,
            notes: input.notes,
            goalId: request.goalId,
            skillIds: input.skillIds ?? null
          },
          signal
        ),
      'The short video could not be planned. Try again.'
    )
  )
  return shortVideoViewOf(accountId, job)
}

/** The identity's open job of a kind (newest), or null. */
export async function currentMediaPostJob(
  accountId: string,
  kind: 'post'
): Promise<MediaPostJobView | null>
export async function currentMediaPostJob(
  accountId: string,
  kind: 'short_video'
): Promise<ShortVideoJobView | null>
export async function currentMediaPostJob(
  accountId: string,
  kind: MediaJobKind
): Promise<MediaPostJobView | ShortVideoJobView | null>
export async function currentMediaPostJob(
  accountId: string,
  kind: MediaJobKind
): Promise<MediaPostJobView | ShortVideoJobView | null> {
  const [job] = await db
    .select()
    .from(t)
    .where(and(eq(t.accountId, accountId), eq(t.kind, kind), isNull(t.closedAt)))
    .orderBy(desc(t.createdAt))
    .limit(1)
  return job ? viewOf(accountId, await settled(job)) : null
}

/** One of the identity's jobs, of either kind, or null. */
export async function getMediaPostJob(
  accountId: string,
  id: string
): Promise<MediaPostJobView | ShortVideoJobView | null> {
  const [job] = await db
    .select()
    .from(t)
    .where(and(eq(t.id, id), eq(t.accountId, accountId)))
  return job ? viewOf(accountId, await settled(job)) : null
}

/** Stops a running job; its model call is cancelled. False when it was not running. */
export async function stopMediaPostJob(accountId: string, id: string): Promise<boolean> {
  const now = new Date()
  const stopped = await db
    .update(t)
    .set({ status: 'stopped', completedAt: now, updatedAt: now })
    .where(and(eq(t.id, id), eq(t.accountId, accountId), eq(t.status, 'running')))
    .returning({ id: t.id })
  running.get(id)?.abort()
  return stopped.length > 0
}

/**
 * Closes a job: its posts were saved, or the user started over. A running
 * one is stopped too.
 */
export async function closeMediaPostJob(accountId: string, id: string): Promise<void> {
  const now = new Date()
  await db
    .update(t)
    .set({
      status: sql`case when ${t.status} = 'running' then 'stopped' else ${t.status} end`,
      closedAt: now,
      updatedAt: now
    })
    .where(and(eq(t.id, id), eq(t.accountId, accountId), isNull(t.closedAt)))
  running.get(id)?.abort()
}

/**
 * Keeps the posts (and a short video's edit) as the user changes them, on
 * a finished open job, so they are there on return. False when the job is
 * closed or not done.
 */
export async function saveMediaPostJobEdits(
  accountId: string,
  id: string,
  edits: z.infer<typeof jobEditsSchema>
): Promise<boolean> {
  const [job] = await db
    .select()
    .from(t)
    .where(and(eq(t.id, id), eq(t.accountId, accountId)))
  if (!job) return false
  const value: JobEdits = {
    drafts: draftsByPlatform(mediaKindOf(job), edits.drafts),
    platforms: edits.platforms,
    applied: true,
    ...(job.kind === 'short_video'
      ? {
          plan: edits.plan ?? null,
          aspects: (edits.aspects ?? {}) as Partial<Record<PlatformId, EditAspect>>,
          music: edits.music ?? null
        }
      : {})
  }
  const saved = await db
    .update(t)
    .set({ edits: value as unknown as Record<string, unknown> })
    .where(
      and(
        eq(t.id, id),
        eq(t.accountId, accountId),
        eq(t.status, 'done'),
        isNull(t.closedAt)
      )
    )
    .returning({ id: t.id })
  return saved.length > 0
}
