import { requireIdentityId } from '@/lib/identity'
import { getSessionUser } from '@/lib/session'
import type { NextRequest } from 'next/server'
import { isUuid } from '~/lib/ids'
import { viewableImageUrl } from '~/lib/media/image-store'
import {
  imageVersionOf,
  loadMediaImageValue,
  renderThumbnail
} from '~/lib/media/media-image'

/**
 * A post image made small (WebP, 480px wide), for the cards on Posts: the
 * full picture is often 1-2 MB, for a box about 230px wide. Linked by
 * GET /api/media/[id] as `thumbUrl`, with the image's version in `v`, so the
 * browser keeps it for good and a changed image gets a new link.
 *
 * When it cannot be made, the browser is sent to the full picture instead.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  if (!(await getSessionUser())) return new Response(null, { status: 401 })

  const { id } = await params
  if (!isUuid(id)) return new Response(null, { status: 400 })

  let accountId: string
  try {
    accountId = await requireIdentityId()
  } catch {
    return new Response(null, { status: 403 })
  }

  const value = await loadMediaImageValue(accountId, id).catch(() => null)
  if (!value) return new Response(null, { status: 404 })

  try {
    const thumbnail = await renderThumbnail(value)
    if (thumbnail) {
      // An older link (the image changed since) still gets the current
      // picture, but is not kept.
      const current = request.nextUrl.searchParams.get('v') === imageVersionOf(value)
      return new Response(new Uint8Array(thumbnail), {
        headers: {
          'Content-Type': 'image/webp',
          'Cache-Control': current
            ? 'private, max-age=31536000, immutable'
            : 'private, no-cache'
        }
      })
    }
  } catch (err) {
    console.error('Could not make a thumbnail of post image', id, err)
  }
  // A link to another site, or a picture sharp could not read. An inline
  // (data URL) picture has nowhere to send the browser.
  if (value.startsWith('data:')) return new Response(null, { status: 404 })
  return Response.redirect(await viewableImageUrl(value), 302)
}
