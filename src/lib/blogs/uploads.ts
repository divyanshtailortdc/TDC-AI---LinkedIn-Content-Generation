import sharp from 'sharp'
import { BLOG_UPLOAD } from './types'

/**
 * Pictures the author uploads for a blog: the featured image or a section
 * picture, chosen on the New blog form or in the editor. Each is read with
 * sharp (which also proves it is an image), turned upright by its EXIF
 * orientation, kept within BLOG_UPLOAD.maxSide without being cropped or
 * enlarged, and stored as WebP like the made ones, with its metadata
 * (camera, location) dropped.
 *
 * No `server-only` import, so tests can read pictures without a server.
 */

/** A message the page can show as it is. */
export class BlogUploadError extends Error {}

/** WebP at this quality keeps a 2000 px photo near 250-500 KB. */
const UPLOAD_WEBP_QUALITY = 84

export type ReadPicture = {
  buffer: Buffer
  mediaType: 'image/webp'
  width: number
  height: number
}

/** The File values a form carries under `name`, in order. */
export function formFiles(form: FormData, name: string): File[] {
  return form
    .getAll(name)
    .filter(
      (value): value is File =>
        typeof value === 'object' && value !== null && 'arrayBuffer' in value && value.size > 0
    )
}

/** The text a form carries under `name`, trimmed and cut to `max`. */
export function formText(form: FormData, name: string, max: number): string {
  const value = form.get(name)
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max).trim() : ''
}

/**
 * An uploaded picture checked and made ready to store, or a BlogUploadError
 * saying what is wrong with it.
 */
export async function readUploadedPicture(file: {
  data: Uint8Array
  mediaType: string
  name?: string
}): Promise<ReadPicture> {
  const what = file.name?.trim() || 'The picture'
  if (!(BLOG_UPLOAD.types as readonly string[]).includes(file.mediaType)) {
    throw new BlogUploadError(`${what} is not a JPEG, PNG or WebP image.`)
  }
  if (file.data.byteLength > BLOG_UPLOAD.maxBytes) {
    throw new BlogUploadError(
      `${what} is larger than ${Math.round(BLOG_UPLOAD.maxBytes / 1024 / 1024)} MB.`
    )
  }
  try {
    const { data, info } = await sharp(file.data, { failOn: 'error' })
      .rotate()
      .resize({
        width: BLOG_UPLOAD.maxSide,
        height: BLOG_UPLOAD.maxSide,
        fit: 'inside',
        withoutEnlargement: true
      })
      .webp({ quality: UPLOAD_WEBP_QUALITY })
      .toBuffer({ resolveWithObject: true })
    if (Math.max(info.width, info.height) < BLOG_UPLOAD.minSide) {
      throw new BlogUploadError(
        `${what} is too small (${info.width}×${info.height}). Use one at least ${BLOG_UPLOAD.minSide} pixels across.`
      )
    }
    return { buffer: data, mediaType: 'image/webp', width: info.width, height: info.height }
  } catch (error) {
    if (error instanceof BlogUploadError) throw error
    throw new BlogUploadError(`${what} could not be read as an image.`)
  }
}

/** The one picture a form carries under `name`, read; a BlogUploadError when there is none. */
export async function readFormPicture(form: FormData, name = 'image'): Promise<ReadPicture> {
  const [file] = formFiles(form, name)
  if (!file) throw new BlogUploadError('Choose a picture to upload.')
  return readUploadedPicture({
    data: new Uint8Array(await file.arrayBuffer()),
    mediaType: file.type,
    name: file.name
  })
}
