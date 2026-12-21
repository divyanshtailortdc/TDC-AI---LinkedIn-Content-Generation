import 'server-only'

import {
  renderAudienceBlock,
  renderGoalsBlock,
  renderIdentityBlock,
  type GenerationContext
} from '../../context-blocks'
import { runSkill } from '../../run-skill'
import type { PlatformId } from '@/lib/formats'
import { cleanFileIdeas, type CleanedFileIdeas, type GuardFile } from './guard'
import { buildPrompt, INSTRUCTIONS } from './prompt'
import { FileIdeasSchema } from './schema'

export type { CleanedFileIdeas, FileIdea, GuardFile } from './guard'

/** The user waits in the chat; a long PDF takes a while to read. */
const MODEL_TIMEOUT_MS = 150_000

export interface IdeationFile extends GuardFile {
  /** What the model reads: the PDF, or the image made smaller. */
  data: Uint8Array
  mediaType: string
}

/**
 * Skill: files the user attached (PDFs, images) in, ideas for this author's
 * posts out, each with facts quoted from the files and checked against them
 * (./guard.ts). Throws SkillError when the model cannot be reached.
 */
export async function ideasFromFiles(input: {
  ctx: GenerationContext
  files: IdeationFile[]
  platforms: PlatformId[]
  count: number
  request: string
  carouselPossible: boolean
}): Promise<CleanedFileIdeas> {
  const { ctx } = input
  const { output } = await runSkill({
    stage: 'file_ideation',
    instructions: INSTRUCTIONS,
    prompt: buildPrompt({
      ctx,
      files: input.files,
      platforms: input.platforms,
      count: input.count,
      request: input.request,
      carouselPossible: input.carouselPossible
    }),
    images: input.files.map(f => ({ data: f.data, mediaType: f.mediaType })),
    schema: FileIdeasSchema,
    timeoutMs: MODEL_TIMEOUT_MS,
    maxRetries: 1
  })
  return cleanFileIdeas(output, {
    files: input.files,
    goals: ctx.selectedGoals,
    count: input.count,
    carouselPossible: input.carouselPossible,
    authorText: [
      renderIdentityBlock(ctx),
      renderAudienceBlock(ctx),
      renderGoalsBlock(ctx.selectedGoals, input.platforms)
    ].join('\n')
  })
}
