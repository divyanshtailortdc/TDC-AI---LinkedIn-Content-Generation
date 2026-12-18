import 'server-only'

import type { FormatId } from '@/lib/formats'
import type { GenerationContext } from '../../context-blocks'
import { runSkill, SkillError } from '../../run-skill'
import { EMPTY_USAGE, type CallUsage } from '../../usage'
import { rejectionOf, type EditableText } from './guard'
import { buildPrompt, INSTRUCTIONS } from './prompt'
import { MergeEditSchema } from './schema'

export type { EditableText } from './guard'

/** A short edit while the user waits on Generate; past this, the post stands. */
const EDIT_TIMEOUT_MS = 45_000

/**
 * Skill: the last edit of a post written from picked versions, on any
 * platform. It cuts what the post says twice and joins what is left, and
 * comes back null when it fails or its text breaks a rule a cut cannot
 * (./guard): the post then stays as it was written. Never throws, apart
 * from an aborted request; its spend is returned either way.
 */
export async function editMergedPost(input: {
  ctx: GenerationContext
  formatId: FormatId
  text: { hook: string; body: string; cta?: string | null }
  abortSignal?: AbortSignal
}): Promise<{ text: EditableText | null; usage: CallUsage }> {
  const before: EditableText = {
    hook: input.text.hook,
    body: input.text.body,
    cta: input.text.cta ?? ''
  }
  try {
    const { output, usage } = await runSkill({
      stage: 'post_editing',
      instructions: INSTRUCTIONS,
      prompt: buildPrompt(input.ctx, input.formatId, before),
      schema: MergeEditSchema,
      timeoutMs: EDIT_TIMEOUT_MS,
      maxRetries: 0,
      abortSignal: input.abortSignal
    })
    const after: EditableText = {
      hook: output.hook.trim(),
      body: output.body.trim(),
      cta: output.cta.trim()
    }
    const rejected = rejectionOf(input.formatId, before, after)
    if (rejected) {
      console.warn(`The edit of the merged post was not used: ${rejected}.`)
      return { text: null, usage }
    }
    return { text: after, usage }
  } catch (err) {
    if (input.abortSignal?.aborted) throw err
    console.warn('Editing the merged post failed; keeping it as written:', err)
    return { text: null, usage: err instanceof SkillError ? err.usage : EMPTY_USAGE }
  }
}
