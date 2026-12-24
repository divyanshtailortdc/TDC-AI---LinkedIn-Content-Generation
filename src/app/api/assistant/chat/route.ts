import { db } from '@/db'
import { isAICapable } from '@/lib/ai'
import {
  AiSpendLimitError,
  assertWithinAiSpendLimit,
  recordAiSpend,
  withAiSpend
} from '@/lib/ai/spend'
import { readCallUsage } from '@/lib/ai/usage'
import { databaseActionLog } from '@/lib/assistant/actions'
import {
  ASSISTANT_STAGE,
  createAssistant,
  createAssistantTools
} from '@/lib/assistant/agent'
import {
  CHAT_FILE_LIMITS,
  chatFilesIn,
  newestChatFiles,
  type ChatFileRef
} from '@/lib/assistant/chat-files'
import { loadChatFile, readChatFile } from '@/lib/assistant/chat-files-server'
import {
  appendMessage,
  closeTurn,
  loadTurnMessages,
  openTurn,
  releaseTurn,
  replaceNewestMessage
} from '@/lib/assistant/chats'
import {
  approvalAnswers,
  ASSISTANT_HISTORY_LIMITS,
  cleanAssistantMessages,
  compactToolOutputs,
  mergeAnswer,
  newCardAnswers,
  savableAnswer,
  trimAssistantHistory,
  withChatFiles
} from '@/lib/assistant/history'
import { ASSISTANT_NAME } from '@/lib/assistant/name'
import { describePage, parsePagePath } from '@/lib/assistant/page-context'
import { postsToFix, rewriteApprovals } from '@/lib/assistant/rewrite-approvals'
import { loadedSkillsFrom, pickedIdeaIdsFrom } from '@/lib/assistant/skills'
import { updateChatSummary } from '@/lib/assistant/summary'
import {
  isAssistantSkillId,
  type AssistantSkillId
} from '@/lib/assistant/tool-registry'
import { findOwnedAccount } from '@/lib/ownership'
import { isValidTimeZone, serverTimeZone } from '@/lib/schedule-time'
import { getSessionUser } from '@/lib/session'
import {
  createAgentUIStreamResponse,
  InvalidToolApprovalSignatureError,
  safeValidateUIMessages,
  type UIMessage
} from 'ai'
import { after } from 'next/server'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { startKnowledgePassAfterResponse } from '~/jobs/knowledge'

/**
 * Kavi's chat (src/lib/assistant/agent.ts). The server owns the
 * conversation (src/lib/assistant/chats.ts): the browser sends only its
 * newest message, a question or the last answer with a card answered, and
 * the page it has open. One turn at a time per chat: the chat is locked
 * while it is answered. The browser's copy of an answer can only add what a
 * card or an approval may (mergeAnswer); everything else comes from the
 * saved chat. Works on the identity the chat was opened for, which must be
 * the signed-in user's. The chat's own model calls and searches are charged
 * to that identity under 'agent'; the runs, posts and rewrites it starts are
 * charged as the same work started from the app's pages.
 */

// TURN_LOCK_MS in src/lib/assistant/chats.ts holds a chat a little longer.
export const maxDuration = 300

const bodySchema = z.object({
  identityId: z.string().uuid(),
  chatId: z.string().uuid(),
  message: z.unknown(),
  /** The browser shows an answer in this chat, so the server must have it saved. */
  answered: z.boolean().optional(),
  timezone: z.string().max(64).optional(),
  page: z.object({ path: z.string().max(500) }).optional()
})

const fail = (status: number, error: string) =>
  Response.json({ error }, { status })

/** The model's provider refused an attached file (a PDF too long, locked or broken). */
function refusedFile(err: unknown): boolean {
  const status = (err as { statusCode?: unknown } | null)?.statusCode
  const message = err instanceof Error ? err.message : ''
  return status === 400 && /\b(pdf|document|image)\b/i.test(message)
}

export async function POST(request: Request) {
  const user = await getSessionUser()
  if (!user) return fail(401, 'Please sign in again.')
  if (!isAICapable) return fail(503, 'AI is not set up on this server.')

  let json: unknown
  try {
    json = await request.json()
  } catch {
    return fail(400, 'Request body must be valid JSON.')
  }
  const body = bodySchema.safeParse(json)
  if (!body.success || body.data.message === undefined) {
    // A tab opened before Kavi kept chats on the server sends them whole.
    const outdated =
      typeof json === 'object' && json !== null && 'messages' in json
    return fail(
      400,
      outdated
        ? `${ASSISTANT_NAME} was updated. Reload the page to go on.`
        : 'This message could not be read. Start a new chat.'
    )
  }
  const identity = await findOwnedAccount(db, user.id, body.data.identityId)
  if (!identity) return fail(404, 'This identity was not found.')

  const charge = {
    source: 'agent' as const,
    userId: user.id,
    accountId: identity.id
  }
  try {
    await withAiSpend(charge, () => assertWithinAiSpendLimit())
  } catch (err) {
    if (err instanceof AiSpendLimitError) return fail(429, err.message)
    throw err
  }

  const actor = { userId: user.id, accountId: identity.id }
  const chatId = body.data.chatId
  const turn = await openTurn({ ...actor, chatId })
  if (turn.status === 'not-found') return fail(404, 'This chat was not found.')
  if (turn.status === 'busy')
    return fail(
      409,
      `${ASSISTANT_NAME} is still answering this chat, maybe in another tab. Try again when it has finished.`
    )
  const refuse = async (status: number, error: string) => {
    await releaseTurn(chatId)
    return fail(status, error)
  }

  try {
    // Work a tool starts (an idea run, writing or rewriting posts, a website
    // crawl, the chat's notes) begins once the reply is sent; registered
    // now, while the request is in scope.
    let queued = false
    const background: Array<() => Promise<unknown>> = []
    after(async () => {
      if (queued) startKnowledgePassAfterResponse()
      await Promise.allSettled(background.map(work => work()))
    })

    const timezone = isValidTimeZone(body.data.timezone)
      ? body.data.timezone
      : serverTimeZone()
    const chat = turn.chat
    // What the chat carried from earlier turns; this turn's history adds to it.
    const loadedSkills = new Set<AssistantSkillId>(
      chat.loadedSkills.filter(isAssistantSkillId)
    )
    const pickedIdeaIds = new Set<string>(chat.pickedIdeaIds)
    const approvalReasons = new Map<string, string | undefined>()
    // Rewrites the user says yes to on a card this turn (Fix these, Change it).
    const rewrites = rewriteApprovals()
    const actions = databaseActionLog({ ...actor, threadId: chatId })
    // The files attached in the messages this turn sees, once they are read:
    // only this chat's, under its own prefix in the bucket.
    const fileScope = { accountId: identity.id, chatId }
    const chatFiles = {
      files: [] as ChatFileRef[],
      newest: [] as ChatFileRef[],
      read: (fileId: string) => readChatFile(fileScope, fileId)
    }
    const tools = createAssistantTools({
      actor,
      timezone,
      loadedSkills,
      pickedIdeaIds,
      schedule: work => {
        background.push(work)
      },
      actions,
      approvalReasons,
      chatFiles,
      rewrites,
      onQueued: () => {
        queued = true
      }
    })

    const incoming = await safeValidateUIMessages({
      messages: [body.data.message],
      tools
    })
    if (!incoming.success)
      return await refuse(400, 'This message could not be read. Try again.')
    const message = incoming.data[0]!
    const saved = await loadTurnMessages(
      chatId,
      chat.summaryUpToSeq,
      ASSISTANT_HISTORY_LIMITS.loadedMessages
    )
    const earlier = saved.messages.map(m => m.message)
    // The browser goes on with a chat that is no longer saved: it was
    // deleted in another tab. Answering would bring half of it back.
    if (
      saved.lastSeq < 0 &&
      (body.data.answered || message.role === 'assistant')
    )
      return await refuse(404, 'This chat was deleted. Start a new chat.')

    // The turn's history: the saved chat with the new question, or with its
    // last answer as the browser answered it. Saved once it reads.
    let history: UIMessage[]
    let persist: () => Promise<unknown>
    if (message.role === 'user') {
      const [question] = cleanAssistantMessages([message])
      if (!question) return await refuse(400, 'Type a question first.')
      history = [...earlier, question]
      persist = () =>
        appendMessage({
          chatId,
          accountId: identity.id,
          seq: saved.lastSeq + 1,
          message: question
        })
    } else {
      const newest = saved.messages.at(-1)
      if (
        message.role !== 'assistant' ||
        !newest ||
        newest.seq !== saved.lastSeq ||
        newest.message.role !== 'assistant' ||
        newest.message.id !== message.id
      )
        return await refuse(
          409,
          'This chat changed in another tab. Open it again from Past chats.'
        )
      const merged = mergeAnswer(newest.message, message)
      const answers = approvalAnswers(merged)
      for (const [id, reason] of answers.approved)
        approvalReasons.set(id, reason)
      // What the user picked or decided on a card in this request: recorded
      // before Kavi goes on (writePosts reads the pick back from the log),
      // and the posts they chose to fix need no second card.
      const cardAnswers = newCardAnswers(newest.message, merged)
      for (const answer of cardAnswers)
        if (
          answer.toolName === 'waitForPosts' ||
          answer.toolName === 'waitForRevisions'
        )
          for (const postId of postsToFix(answer.output))
            rewrites.allow({ postId, instruction: null })
      history = [...earlier.slice(0, -1), merged]
      persist = async () => {
        await replaceNewestMessage({ chatId, message: merged })
        await Promise.all([
          ...answers.declined.map(answer =>
            actions.declined({ ...answer, risk: 'critical' })
          ),
          ...cardAnswers.map(answer =>
            actions.choice({
              toolName: answer.toolName,
              toolCallId: answer.toolCallId,
              input: answer.input,
              result: answer.output
            })
          )
        ])
      }
    }

    const validated = await safeValidateUIMessages({ messages: history, tools })
    if (!validated.success)
      return await refuse(400, 'This chat could not be read. Start a new chat.')
    for (const skill of loadedSkillsFrom(validated.data)) loadedSkills.add(skill)
    for (const id of pickedIdeaIdsFrom(validated.data)) pickedIdeaIds.add(id)
    const messages = trimAssistantHistory(
      compactToolOutputs(
        cleanAssistantMessages(validated.data),
        ASSISTANT_HISTORY_LIMITS.fullResultTurns,
        ASSISTANT_HISTORY_LIMITS.leftOutStep
      )
    )
    if (messages.length === 0) return await refuse(400, 'Type a question first.')
    await persist()
    chatFiles.files = chatFilesIn(messages)
    chatFiles.newest = newestChatFiles(messages)
    // The newest questions' files, read for the model; the saved chat keeps
    // only their references.
    const withFiles = await withChatFiles(messages, fileId =>
      loadChatFile(fileScope, fileId)
    )

    // Skills loaded before the messages sent: their steps go with the turn.
    const visible = loadedSkillsFrom(messages)
    const assistant = createAssistant({
      actor,
      tools,
      loadedSkills,
      rewrites,
      identity: {
        name: identity.name,
        company: identity.company,
        websiteUrl: identity.websiteUrl,
        industry: identity.industry
      },
      timezone,
      context: {
        summary: chat.summary,
        earlierSkills: [...loadedSkills].filter(skill => !visible.has(skill)),
        page: await describePage(actor, parsePagePath(body.data.page?.path))
      }
    })
    if (!assistant) return await refuse(503, 'AI is not set up on this server.')

    return await createAgentUIStreamResponse({
      agent: assistant.agent,
      uiMessages: withFiles,
      originalMessages: messages,
      generateMessageId: () => randomUUID(),
      abortSignal: request.signal,
      headers: { 'Cache-Control': 'private, no-store' },
      onStepEnd: async step => {
        await withAiSpend(charge, () =>
          recordAiSpend({
            stage: ASSISTANT_STAGE,
            modelId: assistant.modelId,
            usage: readCallUsage(step, assistant.modelId)
          })
        )
      },
      // Saved before the stream ends, so the browser's next message (an
      // approval, a card's result) finds the chat saved and free.
      onFinish: async ({ responseMessage, isContinuation }) => {
        const answer = savableAnswer(responseMessage)
        try {
          await closeTurn({
            chatId,
            accountId: identity.id,
            answer: answer && {
              message: answer,
              isContinuation,
              seq: saved.lastSeq + 2,
              model: assistant.modelId
            },
            loadedSkills,
            pickedIdeaIds
          })
        } catch (err) {
          console.error('Could not save the chat:', err)
          await releaseTurn(chatId).catch(() => undefined)
        }
        background.push(() => updateChatSummary(actor, chatId))
      },
      onError: err => {
        if (err instanceof AiSpendLimitError) return err.message
        // An approval that is not the one the server asked for (edited, or
        // signed before a restart without BETTER_AUTH_SECRET).
        if (InvalidToolApprovalSignatureError.isInstance(err))
          return 'That approval could not be checked, so nothing was done. Ask again.'
        if (refusedFile(err))
          return `${ASSISTANT_NAME} could not read an attached file. A PDF must have at most ${CHAT_FILE_LIMITS.maxPdfPages} pages and no protection. Start a new chat and attach another copy.`
        console.error(`${ASSISTANT_NAME} failed:`, err)
        return 'Something went wrong while answering. Please try again.'
      }
    })
  } catch (err) {
    await releaseTurn(chatId).catch(() => undefined)
    throw err
  }
}
