import { db } from '@/db'
import { isAICapable } from '@/lib/ai'
import {
  AiSpendLimitError,
  assertWithinAiSpendLimit,
  recordAiSpend,
  withAiSpend
} from '@/lib/ai/spend'
import { readCallUsage } from '@/lib/ai/usage'
import {
  ASSISTANT_STAGE,
  createKnowledgeAssistant
} from '@/lib/knowledge/assistant'
import {
  ASSISTANT_HISTORY_LIMITS,
  cleanAssistantMessages,
  trimAssistantHistory
} from '@/lib/knowledge/assistant-history'
import { findOwnedAccount } from '@/lib/ownership'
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
 * The knowledge chat (src/lib/knowledge/assistant.ts). Keeps nothing: the
 * browser sends the conversation with each message, and the server cleans
 * and trims it. Works on the identity the chat was opened for, which must be
 * the signed-in user's. Its model calls and searches are charged to that
 * identity under 'agent'.
 */

export const maxDuration = 300

const bodySchema = z.object({
  identityId: z.string().uuid(),
  messages: z
    .array(z.unknown())
    .min(1)
    .max(ASSISTANT_HISTORY_LIMITS.maxMessages)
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

  // A tool that adds or re-reads a website queues a crawl; start it once the
  // answer is sent (registered now, while the request is still in scope).
  let queued = false
  after(() => {
    if (queued) startKnowledgePassAfterResponse()
  })

  const assistant = createKnowledgeAssistant({
    actor: { userId: user.id, accountId: identity.id },
    identity: {
      name: identity.name,
      company: identity.company,
      websiteUrl: identity.websiteUrl,
      industry: identity.industry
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
  const messages = trimAssistantHistory(cleanAssistantMessages(validated.data))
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
    onError: err => {
      if (err instanceof AiSpendLimitError) return err.message
      // An approval that is not the one the server asked for (edited, or
      // signed before a restart without BETTER_AUTH_SECRET).
      if (InvalidToolApprovalSignatureError.isInstance(err))
        return 'That approval could not be checked, so nothing was removed. Ask again.'
      console.error('Knowledge chat failed:', err)
      return 'Something went wrong while answering. Please try again.'
    }
  })
}
