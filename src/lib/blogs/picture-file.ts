import { BLOG_UPLOAD } from './types'

/**
 * Picking and preparing the author's own pictures in the browser, before
 * they are sent to the server (src/lib/blogs/uploads.ts reads them there).
 * Browser-only: nothing here runs on the server.
 */

export const PICTURE_ACCEPT = BLOG_UPLOAD.types.join(',')

/** Why the file cannot be used, or null when it is a picture we take. */
export function pictureFileProblem(file: File): string | null {
  return (BLOG_UPLOAD.types as readonly string[]).includes(file.type)
    ? null
    : `${file.name} is not a JPEG, PNG or WebP image.`
}

/**
 * Opens the file chooser for one picture; resolves with the file, or null
 * when the author closes it without choosing. Call it from a click.
 */
export function choosePictureFile(): Promise<File | null> {
  return new Promise(resolve => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = PICTURE_ACCEPT
    input.hidden = true
    // In the page while it is open: some browsers ignore a detached input.
    document.body.append(input)
    const done = (file: File | null) => {
      input.remove()
      resolve(file)
    }
    input.addEventListener('change', () => done(input.files?.[0] ?? null), { once: true })
    input.addEventListener('cancel', () => done(null), { once: true })
    input.click()
  })
}

/**
 * The picture shrunk to BLOG_UPLOAD.maxSide as a JPEG of at most
 * `maxBytes`, so it fits one request; transparent parts go white. A picture
 * already small enough is sent as it is. Throws when it cannot be read.
 */
export async function shrinkPicture(
  file: File,
  maxBytes: number = BLOG_UPLOAD.maxBytes
): Promise<File> {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  try {
    const longest = Math.max(bitmap.width, bitmap.height)
    if (longest <= BLOG_UPLOAD.maxSide && file.size <= maxBytes) return file
    const base = file.name.replace(/\.\w+$/, '') || 'picture'
    // Smaller and softer until it fits: most photos fit at the first step.
    const steps: Array<[number, number]> = [
      [BLOG_UPLOAD.maxSide, 0.86],
      [BLOG_UPLOAD.maxSide, 0.74],
      [1600, 0.74],
      [1200, 0.7]
    ]
    let blob: Blob | null = null
    for (const [side, quality] of steps) {
      const scale = Math.min(1, side / longest)
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(bitmap.width * scale))
      canvas.height = Math.max(1, Math.round(bitmap.height * scale))
      const context = canvas.getContext('2d')
      if (!context) break
      context.fillStyle = '#ffffff'
      context.fillRect(0, 0, canvas.width, canvas.height)
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', quality))
      if (blob && blob.size <= maxBytes) break
    }
    if (!blob) throw new Error(`${file.name} could not be read as an image.`)
    return new File([blob], `${base}.jpg`, { type: 'image/jpeg' })
  } finally {
    bitmap.close()
  }
}

/** A picture checked and shrunk for upload, or the reason it cannot be used. */
export async function preparePicture(
  file: File,
  maxBytes?: number
): Promise<{ file: File } | { error: string }> {
  const problem = pictureFileProblem(file)
  if (problem) return { error: problem }
  try {
    return { file: await shrinkPicture(file, maxBytes) }
  } catch {
    return { error: `${file.name} could not be read as an image.` }
  }
}
