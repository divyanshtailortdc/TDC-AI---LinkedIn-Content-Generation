import { getToolName, isToolUIPart, type UIMessage } from 'ai'
import { CHAT_FILE_LIMITS, chatFileOf, chatFilePart } from './chat-files'
import {
  isClientTool,
  MAX_BATCH_POSTS,
  MAX_CHANGE_CHARS,
  toolSpec
} from './tool-registry'

/**
 * What Kavi's model sees of a chat, and what the browser may change in it.
 * The server keeps the conversation (./chats.ts); the browser sends only its
 * newest message: a question, or the last answer with a card answered.
 * User messages are text and attached files, nothing claims to be the system, old tool
 * results are shortened, and only the newest part of a long chat is sent,
 * which bounds what one message can cost. What falls out of it is in the
 * chat's summary (./summary.ts).
 */
export const ASSISTANT_HISTORY_LIMITS = {
  /** Saved messages read for one turn: the newest since the summary. */
  loadedMessages: 200,
  /** Messages sent to the model: the newest ones. */
  keptMessages: 24,
  /** Characters of the kept messages (as JSON), tool results included. */
  keptChars: 120_000,
  /** Characters of one user message; longer ones are cut. */
  maxUserChars: 4_000,
  /** Reading tools' results from before this many questions are left out. */
  fullResultTurns: 2,
  /** ...that line moving this many questions at a time (compactToolOutputs). */
  leftOutStep: 3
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
 * The chat as the model may see it. No system messages; user messages are
 * their text and the files they attached (references to this chat's
 * uploads, see ./chat-files.ts; any other file is dropped). An answer keeps its text, reasoning and tool calls; before the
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
    let files = 0
    const parts = message.parts.flatMap((part): Part[] => {
      if (part.type === 'text')
        return [
          {
            type: 'text',
            text: part.text.slice(0, ASSISTANT_HISTORY_LIMITS.maxUserChars)
          }
        ]
      const file = chatFileOf(part)
      if (!file || files >= CHAT_FILE_LIMITS.perMessage) return []
      files += 1
      return [
        chatFilePart({
          fileId: file.fileId,
          mediaType: file.type.mediaType,
          filename: file.filename
        })
      ]
    })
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

export type ChatFileLoader = (
  fileId: string
) => Promise<
  { ok: true; mediaType: string; data: string } | { ok: false; error: string }
>

/**
 * The messages as the model reads them: the files attached to the newest
 * `turns` questions, read (each through `load`), newest first while they fit
 * in `maxChars` (base64; the model's request has a size limit). Older files,
 * and those that do not fit, become a note: a file goes to the model whole
 * on every turn it is shown. A file that cannot be read becomes a note
 * saying so. Only for the model: the saved chat keeps the references.
 */
export async function withChatFiles(
  messages: UIMessage[],
  load: ChatFileLoader,
  limits: { turns: number; maxChars: number } = {
    turns: CHAT_FILE_LIMITS.shownTurns,
    maxChars: CHAT_FILE_LIMITS.shownChars
  }
): Promise<UIMessage[]> {
  const questions = messages.flatMap((m, i) => (m.role === 'user' ? [i] : []))
  const cutoff =
    questions.length > limits.turns
      ? questions[questions.length - limits.turns]!
      : 0
  const out = messages.map(m => ({ ...m, parts: [...m.parts] }))
  // The files that may be shown, read at once rather than one after another;
  // the loop below still gives the newest the room.
  const reads = new Map<string, ReturnType<ChatFileLoader>>()
  for (const message of out.slice(cutoff)) {
    if (message.role !== 'user') continue
    for (const part of message.parts) {
      const file = chatFileOf(part)
      if (!file || reads.has(file.fileId)) continue
      const read = load(file.fileId)
      // One left unread for lack of room must not fail unseen.
      read.catch(() => undefined)
      reads.set(file.fileId, read)
    }
  }
  let chars = 0
  // Newest first, one at a time: the newest files get the room.
  for (let m = out.length - 1; m >= 0; m -= 1) {
    const message = out[m]!
    if (message.role !== 'user') continue
    for (let p = message.parts.length - 1; p >= 0; p -= 1) {
      const file = chatFileOf(message.parts[p])
      if (!file) continue
      const name = JSON.stringify(file.filename)
      const leftOut: Part = {
        type: 'text',
        text: `[The user attached the file ${name} earlier. It is no longer shown to save space: if you need it again, ask them to attach it again.]`
      }
      if (m < cutoff || chars >= limits.maxChars) {
        message.parts[p] = leftOut
        continue
      }
      const loaded = await (reads.get(file.fileId) ?? load(file.fileId))
      if (!loaded.ok) {
        message.parts[p] = {
          type: 'text',
          text: `[The user attached the file ${name}, but it could not be read: ${loaded.error}]`
        }
        continue
      }
      if (chars + loaded.data.length > limits.maxChars) {
        message.parts[p] = leftOut
        continue
      }
      chars += loaded.data.length
      message.parts[p] = {
        type: 'file',
        mediaType: loaded.mediaType,
        filename: file.filename,
        url: `data:${loaded.mediaType};base64,${loaded.data}`
      }
    }
  }
  return out
}

/** What an older reading tool's result becomes: the call stays, its bulk goes. */
export const LEFT_OUT_RESULT = {
  leftOut:
    'An older result, left out to save space. Call the tool again if you need it.'
} as const

/**
 * Reading tools' results (search hits, pages, lists) from before the last
 * `turns` questions, left out: they are the bulk of a long chat, and the
 * model can look again. Kept: what changed something, what the user chose
 * on a card, and loadSkill's steps.
 *
 * With a `step`, the line moves that many questions at a time: the last
 * `turns` to `turns + step - 1` questions keep their results. Leaving a
 * result out changes the conversation from there on, so the model's cache
 * of it ends there and the rest is sent again at the price of a cache write;
 * moved every turn, every turn paid that for its last few turns.
 */
export function compactToolOutputs(
  messages: UIMessage[],
  turns: number = ASSISTANT_HISTORY_LIMITS.fullResultTurns,
  step = 1
): UIMessage[] {
  const questions = messages.flatMap((m, i) => (m.role === 'user' ? [i] : []))
  const older = Math.max(0, questions.length - turns)
  const leftOut = older - (older % Math.max(1, step))
  const cutoff = leftOut > 0 ? questions[leftOut]! : 0
  return messages.map((message, index) => {
    if (index >= cutoff || message.role !== 'assistant') return message
    return {
      ...message,
      parts: message.parts.map(part =>
        isToolUIPart(part) &&
        part.state === 'output-available' &&
        isCompactable(getToolName(part))
          ? ({ ...part, output: LEFT_OUT_RESULT } as Part)
          : part
      )
    }
  })
}

function isCompactable(name: string): boolean {
  const spec = toolSpec(name)
  return (
    spec?.risk === 'read' && spec.answeredBy === undefined && name !== 'loadSkill'
  )
}

/** The longest reason an approval card can send: its choices, as JSON. */
const MAX_REASON_CHARS = MAX_BATCH_POSTS * (MAX_CHANGE_CHARS + 100) + 1_000

/**
 * The newest answer as the server saved it, with what the browser may add:
 * a card's result for a call the browser answers that is still waiting, and
 * the user's answer to an approval card the server asked (same approval id;
 * the server's signature is kept). Anything else the browser's copy says
 * (other results, changed inputs, new calls) is ignored.
 */
export function mergeAnswer(stored: UIMessage, incoming: UIMessage): UIMessage {
  const answers = new Map(
    incoming.parts.filter(isToolUIPart).map(p => [p.toolCallId, p])
  )
  return {
    ...stored,
    parts: stored.parts.map(part => {
      if (!isToolUIPart(part)) return part
      const answer = answers.get(part.toolCallId)
      const name = getToolName(part)
      if (!answer || getToolName(answer) !== name) return part
      if (
        part.state === 'input-available' &&
        isClientTool(name) &&
        answer.state === 'output-available'
      )
        return {
          ...part,
          state: 'output-available',
          output: answer.output
        } as Part
      if (
        part.state === 'approval-requested' &&
        answer.state === 'approval-responded' &&
        answer.approval.id === part.approval.id
      )
        return {
          ...part,
          state: 'approval-responded',
          approval: {
            ...part.approval,
            approved: answer.approval.approved,
            ...(answer.approval.reason
              ? { reason: answer.approval.reason.slice(0, MAX_REASON_CHARS) }
              : {})
          }
        } as Part
      return part
    })
  }
}

/**
 * The cards the browser answered in this request (pickIdeas, waitForPosts,
 * waitForRevisions): calls the saved answer still waited on that the merged
 * one has a result for. Answers from earlier requests are not repeated.
 */
export function newCardAnswers(
  stored: UIMessage,
  merged: UIMessage
): Array<{ toolName: string; toolCallId: string; input: unknown; output: unknown }> {
  const waiting = new Set(
    stored.parts
      .filter(
        p =>
          isToolUIPart(p) &&
          p.state === 'input-available' &&
          isClientTool(getToolName(p))
      )
      .map(p => (isToolUIPart(p) ? p.toolCallId : ''))
  )
  return merged.parts.flatMap(part =>
    isToolUIPart(part) &&
    part.state === 'output-available' &&
    waiting.has(part.toolCallId)
      ? [
          {
            toolName: getToolName(part),
            toolCallId: part.toolCallId,
            input: part.input,
            output: part.output
          }
        ]
      : []
  )
}

export interface ApprovalAnswer {
  toolName: string
  toolCallId: string
  input: unknown
  reason?: string
}

/** The approval cards answered in this message: approved, and declined. */
export function approvalAnswers(message: UIMessage): {
  approved: Map<string, string | undefined>
  declined: ApprovalAnswer[]
} {
  const approved = new Map<string, string | undefined>()
  const declined: ApprovalAnswer[] = []
  for (const part of message.parts) {
    if (!isToolUIPart(part) || part.state !== 'approval-responded') continue
    if (part.approval.approved)
      approved.set(part.toolCallId, part.approval.reason)
    else
      declined.push({
        toolName: getToolName(part),
        toolCallId: part.toolCallId,
        input: part.input,
        reason: part.approval.reason
      })
  }
  return { approved, declined }
}

/**
 * An answer as it is saved: without tool calls that never finished (cut off
 * while streaming, or stopped while running on the server). A call the
 * browser still has to answer, or an approval still asked, is kept.
 * Null when nothing is left.
 */
export function savableAnswer(message: UIMessage): UIMessage | null {
  const parts = message.parts.filter(part => {
    if (!isToolUIPart(part)) return true
    if (part.state === 'input-streaming') return false
    if (part.state === 'input-available') return isClientTool(getToolName(part))
    return true
  })
  return parts.length > 0 ? { ...message, parts } : null
}
