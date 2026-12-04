'use server'

import { db } from '@/db'
import type { Blog } from '@/db/schema'
import { isAICapable } from '@/lib/ai'
import { docSections } from '@/lib/blogs/doc'
import { uploadedBlogImage } from '@/lib/blogs/form-pictures'
import {
  addSectionImage,
  findIdentityBlog,
  replaceSectionImage,
  setFeaturedImage,
  type SaveOutcome
} from '@/lib/blogs/store'
import { isGenerationStale, type BlogImageView } from '@/lib/blogs/types'
import { formText, readFormPicture } from '@/lib/blogs/uploads'
import { requireIdentityId } from '@/lib/identity'
import { deleteStoredImages, storeBlogImage, viewableImageUrl } from '@/lib/media/image-store'
import { requireUser } from '@/lib/session'
import { after } from 'next/server'
import { describeUploadedPicture } from '~/lib/ai/pipeline/blog-pictures'
import type { PictureText } from '~/lib/ai/skills/blog-picture-text'
import { withAiSpend } from '~/lib/ai/spend'
import { EMPTY_USAGE, type CallUsage } from '~/lib/ai/usage'
import { editorBlogOf, type BlogEditorBlog } from './blogs-data'

/**
 * The author's own pictures on a blog's page: one uploaded as the featured
 * image, in place of a section picture, or added to the text at the cursor.
 * Each is read and stored like a made picture (src/lib/blogs/uploads.ts),
 * and a vision model writes its alt text and caption while the author
 * waits (a few cents; without AI, or when it fails, they are left empty for
 * the author to fill in). Only the active identity's blogs, never while a
 * generation runs.
 */

type Failure = { success: false; error: string }

const NOT_FOUND =
  'This blog was not found. It may have been deleted, or belong to another identity.'
const GENERATING = 'This blog is being written. Wait for it to finish, then try again.'
const GONE = 'That picture is not in the text any more. Reload to see it as it is.'
const NO_FILE = 'Choose a picture to upload.'

const fail = (error: unknown): Failure => ({
  success: false,
  error: error instanceof Error && error.message ? error.message : 'The picture could not be uploaded.'
})

const outcomeError = (reason: Exclude<SaveOutcome, { ok: true }>['reason']) =>
  reason === 'generating'
    ? GENERATING
    : reason === 'conflict'
      ? GONE
      : NOT_FOUND

/** The identity's blog an upload goes to, or why it cannot take one now. */
async function uploadTarget(
  blogId: string
): Promise<{ error: string } | { error?: undefined; accountId: string; blog: Blog }> {
  const accountId = await requireIdentityId()
  const blog = await findIdentityBlog(db, accountId, blogId)
  if (!blog) return { error: NOT_FOUND }
  if (blog.generationStatus === 'generating' && !isGenerationStale(blog)) {
    return { error: GENERATING }
  }
  return { accountId, blog }
}

/**
 * Alt text, a caption and what it shows for an uploaded picture: null
 * without AI, or when the call fails or the spending limit is reached. The
 * upload is kept either way.
 */
async function wordsFor(
  accountId: string,
  input: Omit<Parameters<typeof describeUploadedPicture>[0], 'abortSignal'>
): Promise<{ text: PictureText | null; usage: CallUsage }> {
  if (!isAICapable) return { text: null, usage: EMPTY_USAGE }
  return withAiSpend({ source: 'blogs', accountId }, () => describeUploadedPicture(input)).catch(
    error => {
      console.warn('No words for an uploaded blog picture:', error)
      return { text: null, usage: EMPTY_USAGE }
    }
  )
}

/**
 * Puts the author's picture (the form's `image`) in as the featured image,
 * with alt text and a caption written for it; the one it replaces stays
 * among the versions.
 */
export async function uploadFeaturedImage(
  blogId: string,
  form: FormData
): Promise<{ success: true; blog: BlogEditorBlog; described: boolean } | Failure> {
  await requireUser()
  try {
    if (!(form instanceof FormData)) return { success: false, error: NO_FILE }
    const target = await uploadTarget(blogId)
    if (target.error !== undefined) return { success: false, error: target.error }
    const { accountId, blog } = target
    const picture = await readFormPicture(form)
    const [src, words] = await Promise.all([
      storeBlogImage(picture, blog.id),
      wordsFor(accountId, { picture, title: blog.title || blog.brief.topic, role: 'featured' })
    ])
    const outcome = await setFeaturedImage(db, {
      accountId,
      blogId: blog.id,
      image: {
        status: 'ready',
        src,
        alt: words.text?.alt ?? '',
        caption: words.text?.caption ?? '',
        width: picture.width,
        height: picture.height,
        mediaType: picture.mediaType,
        model: null,
        prompt: '',
        createdAt: new Date().toISOString(),
        origin: 'upload'
      },
      usage: words.usage
    })
    if (!outcome.ok) {
      after(() => deleteStoredImages([src]))
      return { success: false, error: outcomeError(outcome.reason) }
    }
    return { success: true, blog: await editorBlogOf(outcome.blog), described: Boolean(words.text?.alt) }
  } catch (err) {
    return fail(err)
  }
}

/**
 * Puts the author's picture (the form's `image`) in place of the section
 * picture `imageId` the saved text shows, with alt text and a caption
 * written for it; the text it replaces stays among the versions.
 */
export async function uploadSectionImage(
  blogId: string,
  form: FormData
): Promise<{ success: true; blog: BlogEditorBlog; described: boolean } | Failure> {
  await requireUser()
  try {
    if (!(form instanceof FormData)) return { success: false, error: NO_FILE }
    const imageId = formText(form, 'imageId', 64)
    const target = await uploadTarget(blogId)
    if (target.error !== undefined) return { success: false, error: target.error }
    const { accountId, blog } = target
    const section = docSections(blog.content).find(s =>
      s.blocks.some(block => block.type === 'image' && block.attrs.imageId === imageId)
    )
    if (!imageId || !section) return { success: false, error: GONE }
    const picture = await readFormPicture(form)
    const [src, words] = await Promise.all([
      storeBlogImage(picture, blog.id),
      wordsFor(accountId, {
        picture,
        title: blog.title || blog.brief.topic,
        role: 'section',
        section: section.heading ?? ''
      })
    ])
    const outcome = await replaceSectionImage(db, {
      accountId,
      blogId: blog.id,
      imageId,
      image: uploadedBlogImage(src, picture, words.text?.description ?? ''),
      text: { alt: words.text?.alt ?? '', caption: words.text?.caption ?? '' },
      usage: words.usage
    })
    if (!outcome.ok) {
      after(() => deleteStoredImages([src]))
      return { success: false, error: outcomeError(outcome.reason) }
    }
    return { success: true, blog: await editorBlogOf(outcome.blog), described: Boolean(words.text?.alt) }
  } catch (err) {
    return fail(err)
  }
}

/**
 * Adds the author's picture (the form's `image`) to the blog for the editor
 * to place in its text at the cursor; `section` is the heading the cursor
 * is under, for the caption. The saved text is not changed: the picture is
 * in it once the author saves.
 */
export async function addUploadedPicture(
  blogId: string,
  form: FormData
): Promise<
  | { success: true; picture: { id: string; view: BlogImageView; alt: string; caption: string } }
  | Failure
> {
  await requireUser()
  try {
    if (!(form instanceof FormData)) return { success: false, error: NO_FILE }
    const target = await uploadTarget(blogId)
    if (target.error !== undefined) return { success: false, error: target.error }
    const { accountId, blog } = target
    const picture = await readFormPicture(form)
    const [src, words] = await Promise.all([
      storeBlogImage(picture, blog.id),
      wordsFor(accountId, {
        picture,
        title: blog.title || blog.brief.topic,
        role: 'section',
        section: formText(form, 'section', 200)
      })
    ])
    const image = uploadedBlogImage(src, picture, words.text?.description ?? '')
    const outcome = await addSectionImage(db, { accountId, blogId: blog.id, image, usage: words.usage })
    if (!outcome.ok) {
      after(() => deleteStoredImages([src]))
      return { success: false, error: outcomeError(outcome.reason) }
    }
    return {
      success: true,
      picture: {
        id: image.id,
        view: { src: await viewableImageUrl(src), width: image.width, height: image.height },
        alt: words.text?.alt ?? '',
        caption: words.text?.caption ?? ''
      }
    }
  } catch (err) {
    return fail(err)
  }
}
