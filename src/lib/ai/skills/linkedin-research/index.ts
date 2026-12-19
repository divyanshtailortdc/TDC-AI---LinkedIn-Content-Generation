import 'server-only'

import { runSkill } from '@/lib/ai/run-skill'
import { buildPrompt, INSTRUCTIONS, type BuildLinkedInResearchPromptInput } from './prompt'
import {
  LinkedInResearchBriefSchema,
  type LinkedInResearchBriefOutput
} from './schema'

export type { BuildLinkedInResearchPromptInput } from './prompt'
export type { LinkedInResearchBriefOutput } from './schema'

const SYNTHESIS_TIMEOUT_MS = 120_000

/**
 * Skill: synthesizes retrieved LinkedIn research sources (and optional
 * verified page excerpts + People Also Ask questions + Knowledge Base context)
 * into a structured identity-specific brief with strict evidence labels.
 */
export async function synthesizeLinkedInBrief(
  input: BuildLinkedInResearchPromptInput & { abortSignal?: AbortSignal }
): Promise<{
  output: LinkedInResearchBriefOutput
  modelUsed: string
}> {
  const result = await runSkill({
    stage: 'research',
    instructions: INSTRUCTIONS,
    prompt: buildPrompt(input),
    schema: LinkedInResearchBriefSchema,
    timeoutMs: SYNTHESIS_TIMEOUT_MS,
    maxRetries: 1,
    abortSignal: input.abortSignal
  })

  return {
    output: result.output,
    modelUsed: `${result.providerName} (${result.modelId})`
  }
}
