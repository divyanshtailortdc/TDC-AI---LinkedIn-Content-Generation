import { db } from '@/db'
import { postDraftsTable, postMediaTable } from '@/db/schema'
import { and, eq } from 'drizzle-orm'
import { createHash } from 'node:crypto'
import sharp from 'sharp'
import { decodeImageDataUrl } from './brand-logo'
import { isStoredImage, loadStoredBytes, viewableImageUrl } from './image-store'

/**
 * A post image's value as saved (a stored object, a data URL or a link).
 * Null when the media has no image or is not this account's: it is joined to
 * the draft so one account cannot read another's images by id.
 */
export async function loadMediaImageValue(
  accountId: string,
  mediaId: string
): Promise<string | null> {
  const [media] = await db
    .select({ imageUrl: postMediaTable.imageUrl })
    .from(postMediaTable)
    .innerJoin(postDraftsTable, eq(postMediaTable.draftId, postDraftsTable.id))
    .where(
      and(eq(postMediaTable.id, mediaId), eq(postDraftsTable.accountId, accountId))
    )
    .limit(1)
  return media?.imageUrl || null
}

/**
 * A post image the browser can show: a signed link for a stored image, the
 * value itself otherwise.
 *
 * The review queue loads it only for the open post (see GET /api/media/[id]):
 * shipping every post's image with the page put megabytes into it.
 */
export async function loadMediaImageUrl(
  accountId: string,
  mediaId: string
): Promise<string | null> {
  const value = await loadMediaImageValue(accountId, mediaId)
  return value ? viewableImageUrl(value) : null
}

/** A thumbnail's width in pixels: a Posts card at twice its size. */
export const THUMBNAIL_WIDTH = 480

/**
 * A short fingerprint of the image's saved value. A stored image gets a new
 * key whenever it changes (image-store.ts), so a thumbnail link carrying it
 * can be cached for good.
 */
export const imageVersionOf = (value: string) =>
  createHash('sha256').update(value).digest('base64url').slice(0, 12)

/**
 * The small copy's link (GET /api/media/[id]/thumb), for an image whose bytes
 * are ours (stored, or a data URL); null for a link to another site, which
 * the server never fetches.
 */
export function thumbnailUrlOf(mediaId: string, value: string): string | null {
  if (!value.startsWith('data:') && !isStoredImage(value)) return null
  return `/api/media/${mediaId}/thumb?v=${imageVersionOf(value)}`
}

/** The image made small for a card: WebP, THUMBNAIL_WIDTH wide at most. */
export async function renderThumbnail(value: string): Promise<Buffer | null> {
  const bytes = value.startsWith('data:')
    ? decodeImageDataUrl(value)?.buffer
    : isStoredImage(value)
      ? await loadStoredBytes(value)
      : null
  if (!bytes) return null
  return sharp(bytes)
    .rotate()
    .resize({ width: THUMBNAIL_WIDTH, withoutEnlargement: true })
    .webp({ quality: 74 })
    .toBuffer()
}
