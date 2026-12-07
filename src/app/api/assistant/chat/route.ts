import { db } from '@/db'
import { isAICapable } from '@/lib/ai'
import {
  AiSpendLimitError,
  assertWithinAiSpendLimit,
  recordAiSpend,
  withAiSpend
} from '@/lib/ai/spend'
import { readCallUsage } from '@/lib/ai/usage'
import { ASSISTANT_STAGE, createAssistant } from '@/lib/assistant/agent'
import { saveChat } from '@/lib/assistant/chats'
import {
  ASSISTANT_HISTORY_LIMITS,
  cleanAssistantMessages,
  trimAssistantHistory
} from '@/lib/assistant/history'
import { loadedSkillsFrom, pickedIdeaIdsFrom } from '@/lib/assistant/skills'
import type { AssistantSkillId } from '@/lib/assistant/tool-names'
import { findOwnedAccount } from '@/lib/ownership'
import { isValidTimeZone, serverTimeZone } from '@/lib/schedule-time'
import { getSessionUser } from '@/lib/session'
import {
  createAgentUIStreamResponse,
  InvalidToolApprovalSignatureError,
  safeValidateUIMessages
} from 'ai'
import { after } from 'next/server'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { startKnowledgePassAfterResponse } from '~/jobs/knowledge'

/**
 * Robin's chat (src/lib/assistant/agent.ts). The browser sends the whole
 * conversation with each message; the server cleans and trims it, answers,
 * and saves the conversation as it then stands (src/lib/assistant/chats.ts).
 * Works on the identity the chat was opened for, which must be the
 * signed-in user's. The chat's own model calls and searches are charged to
 * that identity under 'agent'; the runs, posts and rewrites it starts are
 * charged as the same work started from the app's pages.
 */

export const maxDuration = 300

const bodySchema = z.object({
  identityId: z.string().uuid(),
  chatId: z.string().uuid(),
  messages: z
    .array(z.unknown())
    .min(1)
    .max(ASSISTANT_HISTORY_LIMITS.maxMessages),
  timezone: z.string().max(64).optional()
})

const fail = (status: number, error: string) =>
  Response.json({ error }, { status })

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
  if (!body.success) {
    return fail(
      400,
      'This chat is too long or could not be read. Start a new chat.'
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

  // Work a tool starts (an idea run, writing posts, a website crawl) begins
  // once the reply is sent; registered now, while the request is in scope.
  let queued = false
  const background: Array<() => Promise<unknown>> = []
  after(async () => {
    if (queued) startKnowledgePassAfterResponse()
    await Promise.allSettled(background.map(work => work()))
  })

  const actor = { userId: user.id, accountId: identity.id }
  const timezone = isValidTimeZone(body.data.timezone)
    ? body.data.timezone
    : serverTimeZone()
  // Filled from the conversation once it is validated (the tools need to
  // exist to validate it).
  const loadedSkills = new Set<AssistantSkillId>()
  const pickedIdeaIds = new Set<string>()
  const assistant = createAssistant({
    actor,
    identity: {
      name: identity.name,
      company: identity.company,
      websiteUrl: identity.websiteUrl,
      industry: identity.industry
    },
    timezone,
    loadedSkills,
    pickedIdeaIds,
    schedule: work => {
      background.push(work)
    },
    onQueued: () => {
      queued = true
    }
  })
  if (!assistant) return fail(503, 'AI is not set up on this server.')

  const validated = await safeValidateUIMessages({
    messages: body.data.messages,
    tools: assistant.tools
  })
  if (!validated.success) {
    return fail(400, 'This chat could not be read. Start a new chat.')
  }
  const history = cleanAssistantMessages(validated.data)
  for (const skill of loadedSkillsFrom(history)) loadedSkills.add(skill)
  for (const id of pickedIdeaIdsFrom(history)) pickedIdeaIds.add(id)
  const messages = trimAssistantHistory(history)
  if (messages.length === 0) return fail(400, 'Type a question first.')

  return createAgentUIStreamResponse({
    agent: assistant.agent,
    uiMessages: messages,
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
    // The whole chat as it now stands: the trimmed part the model saw ends
    // with the same message as the full one.
    onFinish: async ({ responseMessage, isContinuation }) => {
      const saved = isContinuation
        ? [...history.slice(0, -1), responseMessage]
        : [...history, responseMessage]
      await saveChat({
        ...actor,
        chatId: body.data.chatId,
        messages: saved
      }).catch(err => console.error('Could not save the chat:', err))
    },
    onError: err => {
      if (err instanceof AiSpendLimitError) return err.message
      // An approval that is not the one the server asked for (edited, or
      // signed before a restart without BETTER_AUTH_SECRET).
      if (InvalidToolApprovalSignatureError.isInstance(err))
        return 'That approval could not be checked, so nothing was done. Ask again.'
      console.error('Robin failed:', err)
      return 'Something went wrong while answering. Please try again.'
    }
  })
}
