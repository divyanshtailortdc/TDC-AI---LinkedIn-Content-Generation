import 'server-only'

import { loadImageBytes } from '@/lib/media/image-store'
import { SkillError } from '../run-skill'
import { writePictureText, type PictureText } from '../skills/blog-picture-text'
import { EMPTY_USAGE, type CallUsage } from '../usage'

/**
 * Words for a picture the author uploaded for a blog (its description, alt
 * text and caption), read by a vision model from the stored picture. `text`
 * is null when the picture cannot be read or the call fails: the caller then
 * keeps the author's note or the words the picture had. A spending limit
 * is not swallowed: the caller says so.
 */
export async function describeUploadedPicture(input: {
  /** The stored picture (a `storage://` key or a data URL), or its bytes. */
  picture: string | { buffer: Buffer; mediaType: string }
  title: string
  role: 'featured' | 'section'
  section?: string
  note?: string
  abortSignal?: AbortSignal
}): Promise<{ text: PictureText | null; usage: CallUsage }> {
  try {
    const bytes =
      typeof input.picture === 'string' ? await loadImageBytes(input.picture) : input.picture
    if (!bytes) return { text: null, usage: EMPTY_USAGE }
    const { text, usage } = await writePictureText({
      image: new Uint8Array(bytes.buffer),
      mediaType: bytes.mediaType,
      title: input.title,
      role: input.role,
      section: input.section,
      note: input.note,
      abortSignal: input.abortSignal
    })
    return { text, usage }
  } catch (error) {
    if (error instanceof SkillError && error.reason === 'spend_limit') throw error
    if (!(error instanceof SkillError && error.reason === 'not_configured')) {
      console.warn('Could not describe an uploaded blog picture:', error)
    }
    return { text: null, usage: error instanceof SkillError ? error.usage : EMPTY_USAGE }
  }
}
