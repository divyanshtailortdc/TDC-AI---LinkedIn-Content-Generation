import { requireIdentityId } from '@/lib/identity'
import { PLATFORM_IDS, type PlatformId } from '@/lib/platforms'
import { getSessionUser } from '@/lib/session'
import { z } from 'zod'
import { jobErrorMessage, startShortVideoJob } from '~/lib/media-upload/jobs'
import {
  SHORT_VIDEO_MAX_FILES,
  UPLOAD_NOTES_MAX_CHARS
} from '~/lib/media-upload/rules'
import { MediaUploadError } from '~/lib/media-upload/service'
import { cleanSkillChoice } from '~/lib/skill-library'

/**
 * Short video, step two: starts the AI looking at every uploaded clip and
 * photo together, writing a post for each platform picked and picking the
 * video's moments, and answers at once with the job
 * (src/lib/media-upload/jobs.ts). The planning runs after the answer, in
 * this function, so it carries on when the user leaves the page; the page
 * follows it at /api/media-posts/jobs and gets the first edit to change.
 * Nothing is saved as a post here. next.config.ts deploys ffmpeg with it.
 */

export const maxDuration = 300

const bodySchema = z.object({
  files: z
    .array(
      z.object({
        uploadId: z.string().max(100),
        fileName: z
          .string()
          .max(500)
          .nullish()
          .transform(v => v ?? null)
      })
    )
    .min(1, 'Add at least one photo or video clip.')
    .max(SHORT_VIDEO_MAX_FILES, `Use at most ${SHORT_VIDEO_MAX_FILES} files.`),
  platforms: z
    .array(z.enum(PLATFORM_IDS as unknown as [PlatformId, ...PlatformId[]]))
    .min(1, 'Pick at least one platform.')
    .max(PLATFORM_IDS.length),
  notes: z
    .string()
    .max(
      UPLOAD_NOTES_MAX_CHARS,
      `Keep the notes under ${UPLOAD_NOTES_MAX_CHARS} characters.`
    )
    .default(''),
  /** The goal the posts serve (src/lib/media-upload/goal.ts); none when left out. */
  goalId: z
    .string()
    .uuid('That goal was not found. Pick another one.')
    .nullish()
    .transform(v => v ?? null),
  /** The skills picked (SkillChoice): ids, or null for the "always on" ones. */
  skillIds: z
    .array(z.string().max(100))
    .max(100)
    .nullish()
    .transform(v => cleanSkillChoice(v ?? null))
})

const fail = (status: number, error: string) =>
  Response.json({ success: false, error }, { status })

export async function POST(request: Request) {
  if (!(await getSessionUser())) return fail(401, 'Please sign in again.')
  let accountId: string
  try {
    accountId = await requireIdentityId()
  } catch {
    return fail(403, 'Set up your identity first.')
  }
  let json: unknown
  try {
    json = await request.json()
  } catch {
    return fail(400, 'Request body must be valid JSON.')
  }
  const parsed = bodySchema.safeParse(json)
  if (!parsed.success)
    return fail(400, parsed.error.issues[0]?.message || 'Invalid request.')

  try {
    const job = await startShortVideoJob(accountId, {
      ...parsed.data,
      platforms: [...new Set(parsed.data.platforms)]
    })
    return Response.json({ success: true, job }, { status: 202 })
  } catch (err) {
    if (err instanceof MediaUploadError) return fail(400, err.message)
    console.error('Could not start planning a short video:', err)
    return fail(
      502,
      jobErrorMessage(err, 'The short video could not be planned. Try again.')
    )
  }
}
