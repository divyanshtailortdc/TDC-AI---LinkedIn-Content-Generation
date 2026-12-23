import { ASSISTANT_NAME } from './name'
import 'server-only'

import { withAiSpend } from '@/lib/ai/spend'
import { writeChatNotes } from '@/lib/ai/skills/chat-summary'
import type { ActorContext } from '@/lib/services/context'
import {
  getToolName,
  isFileUIPart,
  isTextUIPart,
  isToolUIPart,
  type UIMessage
} from 'ai'
import {
  chatSummaryState,
  loadTurnMessages,
  saveChatSummary,
  type SavedMessage
} from './chats'
import { cleanChatFileName } from './chat-files'
import { ASSISTANT_HISTORY_LIMITS } from './history'

/**
 * A long chat's older messages, folded into notes Kavi reads instead
 * (agent_threads.summary). After a reply, once the messages since the last
 * notes grow past a size, all but the newest few are folded in by the fast
 * model; the next turn sends the notes and those newest messages. Until a
 * summary is written (or when it fails), the chat goes on with the newest
 * messages only (trimAssistantHistory), as before.
 */
export interface SummaryLimits {
  afterMessages: number
  afterChars: number
  keptMessages: number
  partChars: number
  transcriptChars: number
  notesChars: number
}

export const SUMMARY_LIMITS: Readonly<SummaryLimits> = {
  /** Fold once the messages since the last notes are more than this... */
  afterMessages: 30,
  /** ...or longer than this (as JSON). */
  afterChars: 90_000,
  /** The newest messages kept as they are. */
  keptMessages: 12,
  /** One part of a message in the transcript the model reads. */
  partChars: 500,
  /** The whole transcript; a longer one keeps its start and its end. */
  transcriptChars: 60_000,
  /** The notes kept. */
  notesChars: 3_000
}

/**
 * The seq of the first message to keep as it is, everything before it to be
 * folded into the notes; null when the chat is short enough. The kept part
 * starts with a question, as the model's messages must.
 */
export function summaryCut(
  saved: readonly SavedMessage[],
  limits: Pick<
    SummaryLimits,
    'afterMessages' | 'afterChars' | 'keptMessages'
  > = SUMMARY_LIMITS
): number | null {
  const long =
    saved.length > limits.afterMessages ||
    JSON.stringify(saved.map(s => s.message)).length > limits.afterChars
  if (!long) return null
  let start = Math.max(0, saved.length - limits.keptMessages)
  while (start < saved.length && saved[start]!.message.role !== 'user')
    start += 1
  if (start === 0 || start >= saved.length) return null
  return saved[start]!.seq
}

const cut = (text: string, chars: number) => {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > chars ? `${flat.slice(0, chars - 1)}…` : flat
}

const json = (value: unknown) => {
  try {
    return JSON.stringify(value) ?? ''
  } catch {
    return ''
  }
}

/** The messages as plain lines for the model: who said what, and what each tool did. */
export function transcriptOf(
  messages: readonly UIMessage[],
  limits: Pick<SummaryLimits, 'partChars' | 'transcriptChars'> = SUMMARY_LIMITS
): string {
  const lines: string[] = []
  for (const message of messages) {
    const who = message.role === 'user' ? 'User' : ASSISTANT_NAME
    for (const part of message.parts) {
      if (isTextUIPart(part) && part.text.trim())
        lines.push(`${who}: ${cut(part.text, limits.partChars)}`)
      else if (isFileUIPart(part))
        lines.push(
          `${who}: [attached the file ${JSON.stringify(cleanChatFileName(part.filename))}]`
        )
      else if (isToolUIPart(part)) {
        const outcome =
          part.state === 'output-available'
            ? json(part.output)
            : part.state === 'output-denied'
              ? `declined by the user${part.approval.reason ? `: ${part.approval.reason}` : ''}`
              : part.state === 'output-error'
                ? `failed: ${part.errorText}`
                : `not answered (${part.state})`
        lines.push(
          cut(
            `[${getToolName(part)} ${json(part.input)}] → ${outcome}`,
            limits.partChars
          )
        )
      }
    }
  }
  const text = lines.join('\n')
  if (text.length <= limits.transcriptChars) return text
  const head = Math.floor(limits.transcriptChars / 3)
  return `${text.slice(0, head)}\n…\n${text.slice(text.length - (limits.transcriptChars - head))}`
}

/**
 * Folds the chat's older messages into its notes, when it has grown long
 * enough. Runs after a reply; a failure leaves the chat as it was.
 */
export async function updateChatSummary(
  actor: ActorContext,
  chatId: string
): Promise<void> {
  try {
    const state = await chatSummaryState(actor.userId, actor.accountId, chatId)
    if (!state) return
    const { messages } = await loadTurnMessages(
      chatId,
      state.summaryUpToSeq,
      ASSISTANT_HISTORY_LIMITS.loadedMessages
    )
    const upToSeq = summaryCut(messages)
    if (upToSeq === null) return
    const folded = messages.filter(m => m.seq < upToSeq).map(m => m.message)
    const { notes } = await withAiSpend(
      { source: 'agent', userId: actor.userId, accountId: actor.accountId },
      () =>
        writeChatNotes({
          notes: state.summary,
          transcript: transcriptOf(folded)
        })
    )
    const trimmed = notes.trim().slice(0, SUMMARY_LIMITS.notesChars)
    if (!trimmed) return
    await saveChatSummary({
      chatId,
      summary: trimmed,
      fromSeq: state.summaryUpToSeq,
      upToSeq
    })
  } catch (err) {
    console.warn('Kavi could not summarize a chat:', err)
  }
}
