import 'server-only'

import { runSkill } from '@/lib/ai/run-skill'
import {
  buildIdeaPrompt,
  buildPostPrompt,
  IDEA_INSTRUCTIONS,
  POST_INSTRUCTIONS,
  type IdeaGapPromptInput,
  type PostGapPromptInput
} from './prompt'
import {
  IdeaGapModelSchema,
  PostGapModelSchema,
  type IdeaGapModelOutput,
  type PostGapModelOutput
} from './schema'

export type { IdeaGapPromptInput, PostGapPromptInput } from './prompt'

const TIMEOUT_MS = 90_000

/**
 * Skill: the Content Gap Finder for one finished post. Runs only when the
 * user presses "Find content gaps"; never part of drafting.
 */
export async function analyzePostGaps(
  input: PostGapPromptInput & { abortSignal?: AbortSignal }
): Promise<{ output: PostGapModelOutput; modelUsed: string }> {
  const result = await runSkill({
    stage: 'post_editing',
    instructions: POST_INSTRUCTIONS,
    prompt: buildPostPrompt(input),
    schema: PostGapModelSchema,
    timeoutMs: TIMEOUT_MS,
    maxRetries: 1,
    abortSignal: input.abortSignal,
    recordAs: 'content_gaps'
  })
  return {
    output: result.output,
    modelUsed: `${result.providerName} (${result.modelId})`
  }
}

/** Skill: the Content Gap Finder for one idea, before it is written. */
export async function analyzeIdeaGaps(
  input: IdeaGapPromptInput & { abortSignal?: AbortSignal }
): Promise<{ output: IdeaGapModelOutput; modelUsed: string }> {
  const result = await runSkill({
    stage: 'goal_review',
    instructions: IDEA_INSTRUCTIONS,
    prompt: buildIdeaPrompt(input),
    schema: IdeaGapModelSchema,
    timeoutMs: TIMEOUT_MS,
    maxRetries: 1,
    abortSignal: input.abortSignal,
    recordAs: 'content_gaps'
  })
  return {
    output: result.output,
    modelUsed: `${result.providerName} (${result.modelId})`
  }
}
