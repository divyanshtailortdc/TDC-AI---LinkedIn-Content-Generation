import {
  getToolName,
  isToolUIPart,
  lastAssistantMessageIsCompleteWithApprovalResponses,
  type UIMessage
} from 'ai'
import { isClientTool } from './tool-names'

/**
 * When Robin's chat sends the conversation back without the user typing:
 * after the user answers an approval card, or after a card the browser
 * answers (pickIdeas, waitForPosts) has its result. Only then: the AI SDK's
 * own lastAssistantMessageIsCompleteWithToolCalls is also true after a reply
 * that ended on server tools (the step limit), which would send again and
 * again by itself.
 */
export function shouldContinue({
  messages
}: {
  messages: UIMessage[]
}): boolean {
  if (lastAssistantMessageIsCompleteWithApprovalResponses({ messages }))
    return true
  const last = messages.at(-1)
  if (!last || last.role !== 'assistant') return false
  const stepStart = last.parts.findLastIndex(part => part.type === 'step-start')
  const tools = last.parts.slice(stepStart + 1).filter(isToolUIPart)
  return (
    tools.some(
      part =>
        isClientTool(getToolName(part)) && part.state === 'output-available'
    ) &&
    tools.every(
      part =>
        (part.state === 'output-available' && part.preliminary !== true) ||
        part.state === 'output-error' ||
        part.state === 'output-denied'
    )
  )
}
