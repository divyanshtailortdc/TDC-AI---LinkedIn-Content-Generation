import 'server-only'

import { runSkill } from '../../run-skill'
import type { CallUsage } from '../../usage'
import {
  buildPerformanceLessonsPrompt,
  PERFORMANCE_LESSONS_INSTRUCTIONS
} from './prompt'
import { PerformanceLessonsSchema, type PerformanceLessonsOutput } from './schema'

export type { PromptPost } from './prompt'

/** A dozen posts at most; a slow answer is tried again on the next pass. */
const PERFORMANCE_TIMEOUT_MS = 90_000

/**
 * Skill: a platform's best and weakest posts in, a summary and lessons out.
 * Throws SkillError when the call fails; the previous lessons then stay.
 */
export async function drawPerformanceLessons(
  input: Parameters<typeof buildPerformanceLessonsPrompt>[0],
  options: { abortSignal?: AbortSignal } = {}
): Promise<{ output: PerformanceLessonsOutput; usage: CallUsage; modelId: string }> {
  const { output, usage, modelId } = await runSkill({
    stage: 'performance',
    instructions: PERFORMANCE_LESSONS_INSTRUCTIONS,
    prompt: buildPerformanceLessonsPrompt(input),
    schema: PerformanceLessonsSchema,
    timeoutMs: PERFORMANCE_TIMEOUT_MS,
    abortSignal: options.abortSignal
  })
  return { output, usage, modelId }
}
