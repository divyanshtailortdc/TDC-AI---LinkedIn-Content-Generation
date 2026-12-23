import 'server-only'

import { runSkill } from '../../run-skill'
import type { CallUsage } from '../../usage'
import { buildChatSummaryPrompt, CHAT_SUMMARY_INSTRUCTIONS } from './prompt'
import { ChatSummarySchema } from './schema'

/** A few thousand words in, a few hundred out, after the reply is sent. */
const SUMMARY_TIMEOUT_MS = 60_000

/**
 * Skill: a chat's notes so far and the next part of it in, the updated
 * notes out. Throws SkillError when the call fails; the chat then goes on
 * with its newest messages only, and the next turn tries again.
 */
export async function writeChatNotes(
  input: Parameters<typeof buildChatSummaryPrompt>[0]
): Promise<{ notes: string; usage: CallUsage; modelId: string }> {
  const { output, usage, modelId } = await runSkill({
    stage: 'assistant_summary',
    instructions: CHAT_SUMMARY_INSTRUCTIONS,
    prompt: buildChatSummaryPrompt(input),
    schema: ChatSummarySchema,
    timeoutMs: SUMMARY_TIMEOUT_MS
  })
  return { notes: output.notes, usage, modelId }
}
