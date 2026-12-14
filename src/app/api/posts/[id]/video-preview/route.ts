import { requireIdentityId } from '@/lib/identity'
import { getSessionUser } from '@/lib/session'
import { isUuid } from '~/lib/ids'
import { loadVideoPreviewUrl } from '~/lib/video/preview'

/**
 * A signed link to a post's newest ready video, for its card on the Posts
 * list to show a frame of. Loaded only as the card scrolls into view, and
 * read-only (src/lib/video/preview.ts).
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const fail = (status: number, error: string) =>
    Response.json({ success: false, error }, { status })
  if (!(await getSessionUser())) return fail(401, 'Please sign in again.')
  const { id } = await params
  if (!isUuid(id)) return fail(400, 'Invalid post identifier.')
  let accountId: string
  try {
    accountId = await requireIdentityId()
  } catch {
    return fail(403, 'Set up your identity first.')
  }
  try {
    const videoUrl = await loadVideoPreviewUrl(accountId, id)
    if (!videoUrl) return fail(404, 'This post has no video yet.')
    return Response.json(
      { success: true, videoUrl },
      { headers: { 'Cache-Control': 'private, no-store' } }
    )
  } catch (err) {
    console.error('Could not load a video preview:', err)
    return fail(500, 'The video could not be loaded.')
  }
}
