import { requireIdentityId } from '@/lib/identity'
import { publicErrorMessage } from '@/lib/public-error'
import { getSessionUser } from '@/lib/session'
import { z } from 'zod'
import { isUuid } from '~/lib/ids'
import {
  closeMediaPostJob,
  getMediaPostJob,
  jobEditsSchema,
  saveMediaPostJobEdits,
  stopMediaPostJob
} from '~/lib/media-upload/jobs'

/**
 * One of Create from media's jobs (src/lib/media-upload/jobs.ts).
 *
 * GET: where it stands, and once done what it wrote: the page polls it.
 * POST { action: 'stop' }: stops the writing; its model call is cancelled.
 * POST { action: 'close' }: the user started over; a running job stops too.
 * PATCH { drafts, platforms }: the posts as the user edits them, kept so
 * they are there on return.
 *
 * Route handlers rather than server actions: the browser runs actions one
 * at a time, so a poll would wait behind every save on the page.
 */

const fail = (status: number, error: string) =>
  Response.json({ success: false, error }, { status })

const noStore = { 'Cache-Control': 'private, no-store' }

/** The job's id and the identity's, once the session is checked (by the caller, first). */
async function authorize(
  params: Promise<{ id: string }>
): Promise<{ id: string; accountId: string } | Response> {
  const { id } = await params
  if (!isUuid(id)) return fail(400, 'Invalid job identifier.')
  try {
    return { id, accountId: await requireIdentityId() }
  } catch {
    return fail(403, 'Set up your identity first.')
  }
}

async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json()
  } catch {
    return undefined
  }
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  if (!(await getSessionUser())) return fail(401, 'Please sign in again.')
  const auth = await authorize(params)
  if (auth instanceof Response) return auth
  try {
    const job = await getMediaPostJob(auth.accountId, auth.id)
    if (!job) return fail(404, 'That writing was not found.')
    return Response.json({ success: true, job }, { headers: noStore })
  } catch (err) {
    console.error('Could not load a media post job:', err)
    return fail(500, publicErrorMessage(err, 'The writing could not be loaded.'))
  }
}

const actionSchema = z.object({ action: z.enum(['stop', 'close']) })

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  if (!(await getSessionUser())) return fail(401, 'Please sign in again.')
  const auth = await authorize(params)
  if (auth instanceof Response) return auth
  const parsed = actionSchema.safeParse(await readJson(request))
  if (!parsed.success) return fail(400, 'Say what to do: stop or close.')
  try {
    if (parsed.data.action === 'stop') {
      await stopMediaPostJob(auth.accountId, auth.id)
    } else {
      await closeMediaPostJob(auth.accountId, auth.id)
    }
    return Response.json({ success: true })
  } catch (err) {
    console.error('Could not change a media post job:', err)
    return fail(500, publicErrorMessage(err, 'That did not work. Try again.'))
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  if (!(await getSessionUser())) return fail(401, 'Please sign in again.')
  const auth = await authorize(params)
  if (auth instanceof Response) return auth
  const parsed = jobEditsSchema.safeParse(await readJson(request))
  if (!parsed.success)
    return fail(400, parsed.error.issues[0]?.message || 'Invalid request.')
  try {
    const saved = await saveMediaPostJobEdits(auth.accountId, auth.id, parsed.data)
    return Response.json({ success: true, saved })
  } catch (err) {
    console.error('Could not keep edits to media posts:', err)
    return fail(500, publicErrorMessage(err, 'The edits could not be kept.'))
  }
}
