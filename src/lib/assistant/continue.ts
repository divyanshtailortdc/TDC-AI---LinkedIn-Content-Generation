import {
  getToolName,
  isToolUIPart,
  lastAssistantMessageIsCompleteWithApprovalResponses,
  type UIMessage
} from 'ai'
import { isClientTool } from './tool-registry'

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

/**
 * Whether Robin's last answer stopped after its tools instead of with an
 * answer: it reached the most steps one reply may take (or was stopped), its
 * last step's tools all finished, and nothing waits on a card. The chat
 * offers Continue then, which sends the conversation back as it is.
 */
export function endedOnTools({ messages }: { messages: UIMessage[] }): boolean {
  const last = messages.at(-1)
  if (!last || last.role !== 'assistant') return false
  if (shouldContinue({ messages })) return false
  const stepStart = last.parts.findLastIndex(part => part.type === 'step-start')
  const step = last.parts.slice(stepStart + 1)
  const tools = step.filter(isToolUIPart)
  if (tools.length === 0) return false
  const lastTool = step.findLastIndex(isToolUIPart)
  const textAfter = step
    .slice(lastTool + 1)
    .some(part => part.type === 'text' && part.text.trim() !== '')
  return (
    !textAfter &&
    tools.every(
      part =>
        !isClientTool(getToolName(part)) &&
        ((part.state === 'output-available' && part.preliminary !== true) ||
          part.state === 'output-error' ||
          part.state === 'output-denied')
    )
  )
}
