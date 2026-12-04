import 'server-only'

import type { BlogKind } from '@/lib/blogs/types'
import type { BlogVideoReference } from '@/lib/blogs/video'
import type { ModelImage } from '~/lib/media-upload/inspect'
import { runSkill, SkillError } from '../../run-skill'
import type { CallUsage } from '../../usage'
import { toVideoReference } from './guard'
import { BLOG_VIDEO_INSTRUCTIONS, buildBlogVideoPrompt } from './prompt'
import { BlogVideoSchema } from './schema'

/** The user waits on this, after the frames and the transcript are read. */
export const BLOG_VIDEO_TIMEOUT_MS = 150_000

/**
 * Skill: a video's frames and transcript in; what it shows and says, point
 * by point, with the topic and style a piece written from it would have,
 * out (held to the transcript by ./guard). Throws SkillError when the model
 * cannot be reached or finds nothing to write from.
 */
export async function readBlogVideo(input: {
  kind: BlogKind
  fileName: string
  durationSeconds: number | null
  frames: Array<{ atSeconds: number; picture: ModelImage }>
  hasAudio: boolean
  transcript: string
  transcriptNote: string
  notes: string
  abortSignal?: AbortSignal
}): Promise<{ reference: BlogVideoReference; usage: CallUsage }> {
  const { output, usage } = await runSkill({
    stage: 'blog_video',
    instructions: BLOG_VIDEO_INSTRUCTIONS,
    prompt: buildBlogVideoPrompt({
      ...input,
      frameTimes: input.frames.map(f => f.atSeconds)
    }),
    images: input.frames.map(f => f.picture),
    schema: BlogVideoSchema,
    timeoutMs: BLOG_VIDEO_TIMEOUT_MS,
    maxRetries: 1,
    abortSignal: input.abortSignal
  })
  const reference = toVideoReference(output, input)
  if (!reference.summary && reference.points.length === 0) {
    throw new SkillError('The model found nothing in the video to write from.', 'failed', {
      usage
    })
  }
  return { reference, usage }
}
