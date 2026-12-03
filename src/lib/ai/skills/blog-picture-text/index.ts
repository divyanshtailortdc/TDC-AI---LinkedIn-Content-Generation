import 'server-only'

import { runSkill } from '../../run-skill'
import type { CallUsage } from '../../usage'
import { buildPictureTextPrompt, cleanPictureText, PICTURE_TEXT_INSTRUCTIONS } from './prompt'
import { PictureTextSchema, type PictureText, type PictureTextInput } from './schema'

export type * from './schema'

/** The author waits on this after an upload; a slow answer is not waited for. */
const PICTURE_TEXT_TIMEOUT_MS = 40_000

/**
 * Skill: a picture the author uploaded for a blog in; what it shows, its alt
 * text and a caption out. Throws SkillError when the call fails; callers
 * then keep the author's note or the alt text the picture had.
 */
export async function writePictureText(
  input: PictureTextInput
): Promise<{ text: PictureText; usage: CallUsage }> {
  const { output, usage } = await runSkill({
    stage: 'blog_picture_text',
    instructions: PICTURE_TEXT_INSTRUCTIONS,
    prompt: buildPictureTextPrompt(input),
    images: [{ data: input.image, mediaType: input.mediaType }],
    schema: PictureTextSchema,
    timeoutMs: PICTURE_TEXT_TIMEOUT_MS,
    maxRetries: 1,
    abortSignal: input.abortSignal
  })
  return { text: cleanPictureText(output), usage }
}
