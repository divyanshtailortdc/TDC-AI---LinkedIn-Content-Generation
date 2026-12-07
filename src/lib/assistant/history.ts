import type { UIMessage } from 'ai'

/**
 * What Robin's chat accepts from the browser and sends to the model. The
 * browser keeps the conversation and sends all of it with every message, so
 * the server cleans it (user messages are text only, nothing claims to be
 * the system) and keeps only the newest part of a long chat, which bounds
 * what one message can cost.
 */
export const ASSISTANT_HISTORY_LIMITS = {
  /** Messages a request may carry; more is refused, not trimmed. */
  maxMessages: 120,
  /** Messages sent to the model: the newest ones. */
  keptMessages: 24,
  /** Characters of the kept messages (as JSON), tool results included. */
  keptChars: 120_000,
  /** Characters of one user message; longer ones are cut. */
  maxUserChars: 4_000
} as const

type Part = UIMessage['parts'][number]

const ANSWER_PARTS = new Set(['text', 'reasoning', 'step-start'])
/** A tool call that ran, failed, or was declined: it has a result to send. */
const FINISHED_TOOL_STATES = new Set([
  'output-available',
  'output-error',
  'output-denied'
])

const isToolPart = (part: Part): part is Part & { state: string } =>
  part.type.startsWith('tool-')

/**
 * What the browser may send. No system messages; user messages are text
 * only. An answer keeps its text, reasoning and tool calls; before the
 * newest message, only the tool calls that finished (one stopped half-way,
 * an approval or a pick card left unanswered when the user asked something
 * else, has no result and would break the conversation).
 */
export function cleanAssistantMessages(messages: UIMessage[]): UIMessage[] {
  return messages.flatMap((message, index): UIMessage[] => {
    if (message.role === 'system') return []
    if (message.role === 'assistant') {
      const newest = index === messages.length - 1
      const parts = message.parts.filter(part =>
        isToolPart(part)
          ? newest || FINISHED_TOOL_STATES.has(part.state)
          : ANSWER_PARTS.has(part.type)
      )
      return parts.length ? [{ ...message, parts }] : []
    }
    const parts = message.parts.flatMap(part =>
      part.type === 'text'
        ? [
            {
              type: 'text' as const,
              text: part.text.slice(0, ASSISTANT_HISTORY_LIMITS.maxUserChars)
            }
          ]
        : []
    )
    return parts.length ? [{ id: message.id, role: 'user', parts }] : []
  })
}

/**
 * The newest messages within the limits, starting at a user message. The
 * latest user message and everything after it are always kept, so a long
 * answer still gets its follow-up (an approval, say) through.
 */
export function trimAssistantHistory(
  messages: UIMessage[],
  limits: { keptMessages: number; keptChars: number } = ASSISTANT_HISTORY_LIMITS
): UIMessage[] {
  const lastUser = messages.findLastIndex(m => m.role === 'user')
  if (lastUser < 0) return []
  let start = messages.length
  let chars = 0
  while (start > 0) {
    const size = JSON.stringify(messages[start - 1]).length
    if (
      start <= lastUser &&
      (messages.length - start + 1 > limits.keptMessages ||
        chars + size > limits.keptChars)
    )
      break
    chars += size
    start -= 1
  }
  while (start < lastUser && messages[start]!.role !== 'user') start += 1
  return messages.slice(start)
}
