import { isTextUIPart, isToolUIPart, type UIMessage } from 'ai'

export type AgentRoutingStage = 'agent_fast' | 'agent_chat'

const WRITE_OR_REASONING_PATTERN =
  /\b(write|rewrite|edit|draft|create|make|generate|suggest|propose|plan|publish|schedule|approve|reject|delete|cancel|improve|reword|shorten|expand|hook|thread|carousel|video|short|reel|research|ideate|strategy|strategize|why|compare|analyze|brainstorm|audit|fix)\b/i

const FAST_READ_OR_STATUS_PATTERN =
  /\b(status|list|show|what|how many|count|check|goals|ideas|posts|drafts|calendar|runs?|budget|spend|connections?|connected|overview|knowledge|docs?|documents?)\b/i

function extractLastUserText(messages: readonly UIMessage[]): {
  index: number
  text: string
} | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]!
    if (message.role !== 'user') continue
    const text = message.parts
      .filter(isTextUIPart)
      .map(p => p.text.trim())
      .filter(Boolean)
      .join(' ')
    return { index: i, text }
  }
  return null
}

function hasTrailingApprovalResponse(
  messages: readonly UIMessage[],
  lastUserIndex: number
): boolean {
  for (let i = messages.length - 1; i > lastUserIndex; i -= 1) {
    const message = messages[i]!
    if (message.role !== 'assistant') continue
    if (
      message.parts.some(
        part => isToolUIPart(part) && part.state === 'approval-responded'
      )
    ) {
      return true
    }
  }
  return false
}

/**
 * Deterministically routes low-complexity status lookups and post-approval
 * confirmation turns to `agent_fast` (Haiku), reserving `agent_chat` (Sonnet)
 * for strategy, planning, rewriting, and multi-step content workflows.
 */
export function classifyAgentTurnModel(
  messages: readonly UIMessage[]
): AgentRoutingStage {
  if (messages.length === 0) return 'agent_fast'

  const lastUser = extractLastUserText(messages)
  if (!lastUser) {
    return hasTrailingApprovalResponse(messages, -1)
      ? 'agent_fast'
      : 'agent_chat'
  }

  // User just clicked Approve/Reject on a pending critical tool call; execute
  // and summarize the outcome on the fast model.
  if (hasTrailingApprovalResponse(messages, lastUser.index)) {
    return 'agent_fast'
  }

  const text = lastUser.text.trim()
  if (!text || text.length > 140) {
    return 'agent_chat'
  }

  if (WRITE_OR_REASONING_PATTERN.test(text)) {
    return 'agent_chat'
  }

  if (FAST_READ_OR_STATUS_PATTERN.test(text)) {
    return 'agent_fast'
  }

  return 'agent_chat'
}
