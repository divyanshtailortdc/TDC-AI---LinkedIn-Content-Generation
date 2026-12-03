import { requireIdentityId } from '@/lib/identity'
import { publicErrorMessage } from '@/lib/public-error'
import { getSessionUser } from '@/lib/session'
import { BLOG_KINDS } from '@/lib/blogs/types'
import { BLOG_VIDEO_LIMITS } from '@/lib/blogs/video'
import { z } from 'zod'
import { SkillError } from '~/lib/ai/run-skill'
import { readVideoForBlog } from '~/lib/media-upload/blog-video'
import { MediaUploadError } from '~/lib/media-upload/service'

/**
 * A blog or article from a video: the video the New blog form uploaded (see
 * /api/media-posts/upload) is read, its frames looked at and its speech
 * transcribed, and what it shows and says comes back for the brief. Nothing
 * is stored but the spend.
 *
 * A route handler so it can be stopped: when the browser aborts, ffmpeg,
 * the transcription and the model call are cancelled. next.config.ts
 * deploys ffmpeg with it.
 */

export const maxDuration = 300

const bodySchema = z.object({
  uploadId: z.string().max(100),
  kind: z.enum(BLOG_KINDS).default('blog'),
  fileName: z
    .string()
    .max(500)
    .default('')
    .transform(name => name.replace(/[\u0000-\u001f]/g, '').trim().slice(0, BLOG_VIDEO_LIMITS.fileName)),
  notes: z
    .string()
    .max(
      BLOG_VIDEO_LIMITS.notes,
      `Keep the notes under ${BLOG_VIDEO_LIMITS.notes.toLocaleString('en-US')} characters.`
    )
    .default('')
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
    const { reference, usage } = await readVideoForBlog(
      accountId,
      parsed.data,
      request.signal
    )
    return Response.json({
      success: true,
      video: reference,
      costUsd: usage.costUsd
    })
  } catch (err) {
    if (request.signal.aborted) return fail(499, 'Stopped.')
    if (err instanceof MediaUploadError) return fail(400, err.message)
    if (err instanceof SkillError) {
      if (err.reason === 'spend_limit') return fail(429, err.message)
      if (err.reason === 'not_configured')
        return fail(503, 'AI is not set up on this server.')
      if (err.reason === 'timeout') {
        return fail(504, 'The AI took too long to read the video. Try again.')
      }
    }
    console.error('Could not read a video for a blog:', err)
    return fail(
      502,
      publicErrorMessage(err, 'The video could not be read. Try again.')
    )
  }
}
