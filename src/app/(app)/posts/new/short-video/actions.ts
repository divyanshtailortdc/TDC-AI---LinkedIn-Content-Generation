'use server'

import { requireIdentityId } from '@/lib/identity'
import { PLATFORM_IDS, type PlatformId } from '@/lib/platforms'
import { requireUser } from '@/lib/session'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { refreshPostChecks } from '~/lib/carousel/service'
import { captionOf, type MediaPostDraft } from '~/lib/media-upload/drafts'
import {
  SHORT_VIDEO_MAX_FILES,
  UPLOAD_NOTES_MAX_CHARS,
  uploadFormatOf
} from '~/lib/media-upload/rules'
import { MediaUploadError } from '~/lib/media-upload/service'
import { closeMediaPostJob } from '~/lib/media-upload/jobs'
import { parseMediaAnalysis } from '~/lib/media-upload/stored-analysis'
import { cleanSkillChoice } from '~/lib/skill-library'
import { EDIT_ASPECTS, type EditSource } from '~/lib/video/edit/plan'
import {
  createShortVideoPosts,
  type CreatedShortVideoPost
} from '~/lib/video/edit/service'

/**
 * Short video, the last step: makes a post per platform with the edit as
 * the user left it, each saved as a draft with its video started. The
 * video is watched, changed if need be, and approved on the post.
 */

const text = (max: number) => z.string().max(max).default('')
const platformId = z.enum(
  PLATFORM_IDS as unknown as [PlatformId, ...PlatformId[]]
)

const postSchema = z.object({
  platform: platformId,
  hook: text(5000),
  body: text(20_000),
  cta: text(2000),
  hashtags: z.array(z.string().max(100)).max(30).default([]),
  firstComment: text(5000),
  title: text(200),
  altText: text(1000)
})

const sourceSchema = z.object({
  id: z.string().regex(/^s\d{1,2}$/),
  kind: z.enum(['image', 'video']),
  /** The upload's id. */
  ref: z.string().max(100),
  fileName: z.string().max(500).nullable().default(null),
  width: z.number().nullable(),
  height: z.number().nullable(),
  durationSeconds: z.number().nullable(),
  hasAudio: z.boolean()
})

const inputSchema = z.object({
  sources: z.array(sourceSchema).min(1).max(SHORT_VIDEO_MAX_FILES),
  plan: z.unknown(),
  aspects: z.record(z.string(), z.enum(EDIT_ASPECTS)).default({}),
  music: z
    .object({
      uploadId: z.string().max(100),
      fileName: z.string().max(500).nullable()
    })
    .nullable()
    .default(null),
  summary: text(2000),
  analysis: z.unknown().optional(),
  notes: text(UPLOAD_NOTES_MAX_CHARS),
  /** The goal the posts serve, kept so Regenerate serves it too; null for none. */
  goalId: z.string().uuid().nullable().default(null),
  posts: z
    .array(postSchema)
    .min(1, 'Pick at least one platform.')
    .max(PLATFORM_IDS.length),
  // The planning these posts came from, closed once they are saved.
  jobId: z.string().uuid().optional(),
  /** The skills the posts were written with (SkillChoice), for "Written with". */
  skillIds: z
    .array(z.string().max(100))
    .max(100)
    .nullish()
    .transform(v => cleanSkillChoice(v ?? null))
})

export type CreateShortVideoInput = z.input<typeof inputSchema>

type Result =
  | { success: true; results: CreatedShortVideoPost[] }
  | {
      success: false
      error: string
      problems?: Partial<Record<PlatformId, string>>
    }

export async function createShortVideo(
  raw: CreateShortVideoInput
): Promise<Result> {
  await requireUser()
  const parsed = inputSchema.safeParse(raw)
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message || 'Invalid request.'
    }
  }
  const input = parsed.data
  let accountId: string
  try {
    accountId = await requireIdentityId()
  } catch {
    return { success: false, error: 'Set up your identity first.' }
  }

  const seen = new Set<PlatformId>()
  const drafts: MediaPostDraft[] = []
  const problems: Partial<Record<PlatformId, string>> = {}
  for (const post of input.posts) {
    const formatId = uploadFormatOf('video', post.platform)
    if (!formatId || seen.has(post.platform)) continue
    seen.add(post.platform)
    const draft = { ...post, formatId }
    if (!captionOf(draft)) problems[post.platform] = 'Write the caption first.'
    drafts.push(draft)
  }
  if (drafts.length === 0)
    return { success: false, error: 'Pick at least one platform.' }
  if (Object.keys(problems).length > 0) {
    return {
      success: false,
      error: 'Fix the posts marked below first.',
      problems
    }
  }

  let created: CreatedShortVideoPost[]
  try {
    created = await createShortVideoPosts(accountId, {
      sources: input.sources.map((s): EditSource => ({
        ...s,
        origin: '',
        fileName: s.fileName?.slice(0, 200) ?? null
      })),
      plan: input.plan,
      aspects: input.aspects as Partial<
        Record<PlatformId, (typeof EDIT_ASPECTS)[number]>
      >,
      music: input.music,
      summary: input.summary,
      analysis: parseMediaAnalysis(input.analysis),
      notes: input.notes,
      goalId: input.goalId,
      posts: drafts,
      skillIds: input.skillIds
    })
  } catch (err) {
    if (err instanceof MediaUploadError)
      return { success: false, error: err.message }
    console.error('Could not create short video posts:', err)
    return {
      success: false,
      error: 'The posts could not be created. Please try again.'
    }
  }

  await Promise.all(
    created.map(({ draftId }) =>
      refreshPostChecks(draftId).catch(err =>
        console.warn(`Could not check post ${draftId}:`, err)
      )
    )
  )
  if (input.jobId)
    await closeMediaPostJob(accountId, input.jobId).catch(err =>
      console.warn('Could not close the short video job:', err)
    )
  revalidatePath('/posts')
  return { success: true, results: created }
}
