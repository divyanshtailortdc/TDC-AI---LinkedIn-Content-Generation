import { requireIdentityId } from '@/lib/identity'
import { publicErrorMessage } from '@/lib/public-error'
import { getSessionUser } from '@/lib/session'
import { currentMediaPostJob } from '~/lib/media-upload/jobs'

/**
 * The identity's open job of a kind (src/lib/media-upload/jobs.ts), or
 * null: what Create from media (?kind=post, the default) or Short video
 * (?kind=short_video) picks up again when the user comes back to it.
 */

const fail = (status: number, error: string) =>
  Response.json({ success: false, error }, { status })

const noStore = { 'Cache-Control': 'private, no-store' }

export async function GET(request: Request) {
  if (!(await getSessionUser())) return fail(401, 'Please sign in again.')
  const kind = new URL(request.url).searchParams.get('kind') ?? 'post'
  if (kind !== 'post' && kind !== 'short_video') return fail(400, 'Unknown kind.')
  let accountId: string
  try {
    accountId = await requireIdentityId()
  } catch {
    return fail(403, 'Set up your identity first.')
  }
  try {
    const job = await currentMediaPostJob(accountId, kind)
    return Response.json({ success: true, job }, { headers: noStore })
  } catch (err) {
    console.error('Could not load the media post job:', err)
    return fail(500, publicErrorMessage(err, 'The writing could not be loaded.'))
  }
}
