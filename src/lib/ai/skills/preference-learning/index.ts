import 'server-only'

import { runSkill } from '../../run-skill'
import type { CallUsage } from '../../usage'
import {
  buildPreferenceLearningPrompt,
  PREFERENCE_LEARNING_INSTRUCTIONS
} from './prompt'
import { PreferenceLearningSchema, type PreferenceLearningOutput } from './schema'

export type { PromptPreference, PromptSignal } from './prompt'

/** A batch of feedback is small; a slow answer is retried on the next pass. */
const LEARNING_TIMEOUT_MS = 90_000

/**
 * Skill: a batch of an author's feedback in, judgments and proposed writing
 * preferences out. Throws SkillError when the call fails; the feedback then
 * waits for the next pass.
 */
export async function learnPreferences(
  input: Parameters<typeof buildPreferenceLearningPrompt>[0],
  options: { abortSignal?: AbortSignal } = {}
): Promise<{ output: PreferenceLearningOutput; usage: CallUsage; modelId: string }> {
  const { output, usage, modelId } = await runSkill({
    stage: 'learning',
    instructions: PREFERENCE_LEARNING_INSTRUCTIONS,
    prompt: buildPreferenceLearningPrompt(input),
    schema: PreferenceLearningSchema,
    timeoutMs: LEARNING_TIMEOUT_MS,
    abortSignal: options.abortSignal
  })
  return { output, usage, modelId }
}
