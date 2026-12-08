import { requireIdentityId } from '@/lib/identity'
import { publicErrorMessage } from '@/lib/public-error'
import { PostLockedError } from '@/lib/publishing/post-lock'
import { getSessionUser } from '@/lib/session'
import { z } from 'zod'
import { isUuid } from '~/lib/ids'
import { MediaUploadError } from '~/lib/media-upload/service'
import { deleteStoredImages } from '~/lib/media/image-store'
import {
  getEditedVideoState,
  regenerateEditedVideo,
  saveEditedVideo
} from '~/lib/video/edit/edited-video'
import { loadMusicUpload, musicForDraft } from '~/lib/video/edit/service'

/**
 * A post's short video edited from the user's files (src/lib/video/edit).
 *
 * GET: where it stands, and its edit: the post page polls it while the
 * video is being made, which is made after the answer when nothing is
 * making it.
 *
 * POST { plan, music? }: renders the edit as changed on the post page, with
 * new music the user uploaded for it, if any. Returns at once.
 *
 * POST { regenerate: true }: makes the video again from its current edit,
 * rendered anew with the latest layout (regenerateEditedVideo).
 *
 * Route handlers rather than server actions: the browser runs actions one at
 * a time, so a poll would wait behind every edit on the page. Rendering runs
 * after the response in this function; next.config.ts deploys ffmpeg, the
 * typefaces and the music with it.
 */

export const maxDuration = 300

const fail = (status: number, error: string, extra?: Record<string, unknown>) =>
  Response.json({ success: false, error, ...extra }, { status })

const noStore = { 'Cache-Control': 'private, no-store' }

async function authorize(
  params: Promise<{ id: string }>
): Promise<{ id: string; accountId: string } | Response> {
  if (!(await getSessionUser())) return fail(401, 'Please sign in again.')
  const { id } = await params
  if (!isUuid(id)) return fail(400, 'Invalid post identifier.')
  try {
    return { id, accountId: await requireIdentityId() }
  } catch {
    return fail(403, 'Set up your identity first.')
  }
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await authorize(params)
  if (auth instanceof Response) return auth
  try {
    const state = await getEditedVideoState(auth.accountId, auth.id)
    if (!state) return fail(404, 'This post has no edited video.')
    return Response.json({ success: true, state }, { headers: noStore })
  } catch (err) {
    console.error('Could not load an edited video:', err)
    return fail(500, publicErrorMessage(err, 'The video could not be loaded.'))
  }
}

const bodySchema = z.object({
  regenerate: z.literal(true).optional(),
  plan: z.unknown(),
  music: z
    .object({
      uploadId: z.string().max(100),
      fileName: z
        .string()
        .max(500)
        .nullish()
        .transform(v => v ?? null)
    })
    .nullish()
})

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await authorize(params)
  if (auth instanceof Response) return auth
  let json: unknown
  try {
    json = await request.json()
  } catch {
    return fail(400, 'Request body must be valid JSON.')
  }
  const parsed = bodySchema.safeParse(json)
  if (!parsed.success)
    return fail(400, parsed.error.issues[0]?.message || 'Invalid request.')

  let uploadedMusic: string | null = null
  try {
    let music = null
    // Regenerate keeps the edit's own music.
    if (parsed.data.music && !parsed.data.regenerate) {
      const upload = await loadMusicUpload(
        auth.accountId,
        parsed.data.music.uploadId
      )
      uploadedMusic = upload.value
      music = await musicForDraft(
        upload,
        auth.id,
        parsed.data.music.fileName?.slice(0, 200) ?? null
      )
    }
    const outcome = parsed.data.regenerate
      ? await regenerateEditedVideo({
          accountId: auth.accountId,
          draftId: auth.id
        })
      : await saveEditedVideo({
          accountId: auth.accountId,
          draftId: auth.id,
          plan: parsed.data.plan,
          music
        })
    switch (outcome.status) {
      case 'started':
        return Response.json({ success: true })
      case 'not_found':
        return fail(404, 'This post has no edited video.')
      case 'already_running':
        return fail(
          409,
          'The video is already being made. Wait for it, then edit again.',
          {
            alreadyRunning: true
          }
        )
      case 'failed':
        return fail(400, outcome.error)
    }
  } catch (err) {
    if (err instanceof PostLockedError) return fail(409, err.message)
    if (err instanceof MediaUploadError) return fail(400, err.message)
    console.error('Could not start an edited video:', err)
    return fail(502, publicErrorMessage(err, 'The video could not be started.'))
  } finally {
    // The post keeps its own copy; the upload is let go.
    if (uploadedMusic) await deleteStoredImages([uploadedMusic]).catch(() => {})
  }
}
