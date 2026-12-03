import 'server-only'

import { randomUUID } from 'node:crypto'
import { storeBlogImage } from '@/lib/media/image-store'
import { BlogUploadError, formFiles, formText, readUploadedPicture, type ReadPicture } from './uploads'
import { BLOG_UPLOAD, type BlogImage, type FeaturedImage } from './types'

/**
 * The author's own pictures sent with the New blog form: a featured image
 * (`featured`, with `featuredNote`) and up to BLOG_UPLOAD.formPictures for
 * the text (`picture`, each with a `pictureNote` in the same order). The
 * form's other fields come as JSON in `input`.
 */

export type FormPictures = {
  featured: { picture: ReadPicture; note: string } | null
  pictures: Array<{ picture: ReadPicture; note: string }>
}

/** The form's text fields, sent as JSON beside its pictures; null when unreadable. */
export function formInput(form: FormData): unknown {
  const value = form.get('input')
  try {
    return typeof value === 'string' ? JSON.parse(value) : null
  } catch {
    return null
  }
}

/** The form's pictures, read and checked; a BlogUploadError says what is wrong. */
export async function readFormPictures(form: FormData): Promise<FormPictures> {
  const read = (file: File) =>
    file.arrayBuffer().then(data =>
      readUploadedPicture({ data: new Uint8Array(data), mediaType: file.type, name: file.name })
    )
  const [featuredFile] = formFiles(form, 'featured')
  const files = formFiles(form, 'picture')
  if (files.length > BLOG_UPLOAD.formPictures) {
    throw new BlogUploadError(`Add at most ${BLOG_UPLOAD.formPictures} pictures for the text.`)
  }
  const notes = form.getAll('pictureNote')
  const note = (value: unknown) =>
    typeof value === 'string'
      ? value.replace(/\s+/g, ' ').trim().slice(0, BLOG_UPLOAD.note).trim()
      : ''
  const [featured, ...pictures] = await Promise.all([
    featuredFile ? read(featuredFile) : Promise.resolve(null),
    ...files.map(read)
  ])
  return {
    featured: featured
      ? { picture: featured, note: formText(form, 'featuredNote', BLOG_UPLOAD.note) }
      : null,
    pictures: pictures.map((picture, i) => ({ picture: picture!, note: note(notes[i]) }))
  }
}

export const hasFormPictures = (form: FormPictures | null): form is FormPictures =>
  Boolean(form && (form.featured || form.pictures.length > 0))

/**
 * The form's pictures stored under the new blog's prefix, as the blog keeps
 * them: the featured image ready, with the author's note as its alt text
 * until the generation writes its words; the others in the picture list,
 * with the note as what they show. `stored` lists every stored value, to
 * delete when the blog is not created after all.
 */
export async function storeFormPictures(
  blogId: string,
  form: FormPictures,
  now: Date = new Date()
): Promise<{ featuredImage: FeaturedImage | null; images: BlogImage[]; stored: string[] }> {
  const createdAt = now.toISOString()
  const [featuredSrc, ...srcs] = await Promise.all([
    form.featured ? storeBlogImage(form.featured.picture, blogId) : Promise.resolve(null),
    ...form.pictures.map(({ picture }) => storeBlogImage(picture, blogId))
  ])
  const featuredImage: FeaturedImage | null =
    form.featured && featuredSrc
      ? {
          status: 'ready',
          src: featuredSrc,
          alt: form.featured.note,
          caption: '',
          width: form.featured.picture.width,
          height: form.featured.picture.height,
          mediaType: form.featured.picture.mediaType,
          model: null,
          prompt: '',
          createdAt,
          origin: 'upload'
        }
      : null
  const images = form.pictures.map(({ picture, note }, i) =>
    uploadedBlogImage(srcs[i]!, picture, note, now)
  )
  return {
    featuredImage,
    images,
    stored: [featuredSrc, ...srcs].filter((src): src is string => Boolean(src))
  }
}

/** An uploaded picture as the blog's list keeps it; `concept` says what it shows. */
export function uploadedBlogImage(
  src: string,
  picture: Pick<ReadPicture, 'width' | 'height' | 'mediaType'>,
  concept: string,
  now: Date = new Date()
): BlogImage {
  return {
    id: randomUUID(),
    src,
    width: picture.width,
    height: picture.height,
    mediaType: picture.mediaType,
    model: null,
    prompt: '',
    concept,
    createdAt: now.toISOString(),
    origin: 'upload'
  }
}
