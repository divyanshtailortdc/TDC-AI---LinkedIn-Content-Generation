import { randomUUID } from 'node:crypto'
import { db } from '@/db'
import {
  recordApprovalDecisions,
  upsertPendingApprovals
} from '@/lib/agent/approvals'
import { type AgentWorkflowSkillSlug } from '@/lib/agent/constants'
import { maybeCompactThreadAsync } from '@/lib/agent/context'
import {
  compactConversationMessages,
  type PersistedTurnMessage
} from '@/lib/agent/context-compaction'
import { createIdentityCopilotAgent } from '@/lib/agent/orchestrator'
import {
  acquireTurnLock,
  AgentThreadNotFoundError,
  getThreadWithMessagesForActor,
  persistTurnOutcome,
  releaseTurnLock,
  toPostgresMessageId
} from '@/lib/agent/threads'
import { isAICapable } from '@/lib/ai'
import {
  AiSpendLimitError,
  assertWithinAiSpendLimit,
  recordAiSpend,
  withAiSpend
} from '@/lib/ai/spend'
import { addUsage, EMPTY_USAGE, readCallUsage } from '@/lib/ai/usage'
import { findOwnedAccount } from '@/lib/ownership'
import { getSessionUser } from '@/lib/session'
import {
  createAgentUIStreamResponse,
  isToolUIPart,
  type InferAgentUIMessage,
  type UIMessage
} from 'ai'
import { after } from 'next/server'
import { z } from 'zod'

export const maxDuration = 300

const ChatBodySchema = z.object({
  threadId: z.string().uuid(),
  accountId: z.string().uuid(),
  messages: z.array(z.unknown()).min(1).max(160)
})

function mergeTrustedHistoryWithClientTurn(
  threadId: string,
  rows: Array<{ id: string; seq: number; role: UIMessage['role']; parts: unknown[] }>,
  incomingMessages: UIMessage[]
): {
  merged: PersistedTurnMessage[]
  newUserMessages: UIMessage[]
} {
  // Index client approval responses keyed by persisted row UUID -> toolCallId
  const clientApprovalsByRowId = new Map<
    string,
    Map<string, UIMessage['parts'][number]>
  >()

  for (const incoming of incomingMessages) {
    if (incoming.role !== 'assistant' || !Array.isArray(incoming.parts)) continue
    const rowId = toPostgresMessageId(threadId, incoming.id)
    for (const part of incoming.parts) {
      if (isToolUIPart(part) && part.state === 'approval-responded' && part.toolCallId) {
        let map = clientApprovalsByRowId.get(rowId)
        if (!map) {
          map = new Map()
          clientApprovalsByRowId.set(rowId, map)
        }
        map.set(part.toolCallId, part)
      }
    }
  }

  const persistedIds = new Set(rows.map(r => r.id))
  const merged: PersistedTurnMessage[] = rows.map(row => {
    const baseParts = row.parts as UIMessage['parts']
    const approvalMap = clientApprovalsByRowId.get(row.id)
    if (!approvalMap || row.role !== 'assistant') {
      return {
        seq: row.seq,
        message: {
          id: row.id,
          role: row.role,
          parts: baseParts
        }
      }
    }

    // Apply only the approval decision/signature onto trusted server-stored tool input
    const nextParts = baseParts.map(part => {
      if (!isToolUIPart(part) || part.state !== 'approval-requested') {
        return part
      }
      const responded = approvalMap.get(part.toolCallId)
      if (!responded || !isToolUIPart(responded) || responded.state !== 'approval-responded') {
        return part
      }
      if (responded.approval?.id !== part.approval?.id) {
        return part
      }
      return {
        ...part,
        state: 'approval-responded' as const,
        approval: responded.approval
      }
    })

    return {
      seq: row.seq,
      message: {
        id: row.id,
        role: row.role,
        parts: nextParts
      }
    }
  })

  // Append only newly added trailing user message(s) whose UUID is not yet stored
  let nextSeq = (rows[rows.length - 1]?.seq ?? 0) + 1
  const newUserMessages: UIMessage[] = []
  for (const incoming of incomingMessages) {
    if (incoming.role !== 'user') continue
    const rowId = toPostgresMessageId(threadId, incoming.id)
    if (persistedIds.has(rowId)) continue
    persistedIds.add(rowId)
    const cleanMsg: UIMessage = {
      id: rowId,
      role: 'user',
      parts: Array.isArray(incoming.parts)
        ? (incoming.parts as UIMessage['parts'])
        : []
    }
    newUserMessages.push(cleanMsg)
    merged.push({ seq: nextSeq, message: cleanMsg })
    nextSeq += 1
  }

  return { merged, newUserMessages }
}

export async function POST(request: Request) {
  const user = await getSessionUser()
  if (!user) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 })
  }
  if (!isAICapable) {
    return Response.json(
      { error: 'AI is not configured on this server.' },
      { status: 503 }
    )
  }

  let rawBody: unknown
  try {
    rawBody = await request.json()
  } catch {
    return Response.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }

  const parsed = ChatBodySchema.safeParse(rawBody)
  if (!parsed.success) {
    return Response.json({ error: 'Invalid chat payload.' }, { status: 400 })
  }

  const { threadId, accountId } = parsed.data
  const incomingMessages = parsed.data.messages as UIMessage[]

  const owned = await findOwnedAccount(db, user.id, accountId)
  if (!owned) {
    return Response.json({ error: 'Identity not found.' }, { status: 404 })
  }

  let threadData
  try {
    threadData = await getThreadWithMessagesForActor(threadId, user.id, owned.id)
  } catch (err) {
    if (err instanceof AgentThreadNotFoundError) {
      return Response.json({ error: err.message }, { status: 404 })
    }
    throw err
  }

  try {
    await withAiSpend({ source: 'agent', userId: user.id, accountId: owned.id }, () =>
      assertWithinAiSpendLimit()
    )
  } catch (err) {
    if (err instanceof AiSpendLimitError) {
      return Response.json({ error: err.message }, { status: 429 })
    }
    throw err
  }

  const locked = await acquireTurnLock(threadId, user.id, owned.id)
  if (!locked) {
    return Response.json(
      { error: 'A response is already streaming on this chat thread.' },
      { status: 409 }
    )
  }

  try {
    // Record user decisions for pending approvals before running continuation
    await recordApprovalDecisions({
      threadId,
      userId: user.id,
      accountId: owned.id,
      messages: incomingMessages
    })

    const { merged, newUserMessages } = mergeTrustedHistoryWithClientTurn(
      threadId,
      threadData.rows,
      incomingMessages
    )

    const compacted = compactConversationMessages(merged, {
      summary: threadData.thread.summary,
      summaryUpToSeq: threadData.thread.summaryUpToSeq
    })

    const loadedSkills = new Set<AgentWorkflowSkillSlug>(
      threadData.thread.loadedSkills
    )

    const postStreamTasks: Array<() => unknown> = []
    let shouldCompactAfter = false
    after(async () => {
      for (const task of postStreamTasks) {
        await Promise.resolve(task()).catch(err =>
          console.error('Agent post-stream background task failed:', err)
        )
      }
      if (shouldCompactAfter) {
        await maybeCompactThreadAsync(threadId, {
          userId: user.id,
          accountId: owned.id
        })
      }
    })

    const { agent, stage, modelId } = await createIdentityCopilotAgent({
      threadId,
      userId: user.id,
      accountId: owned.id,
      loadedSkills,
      compactedSummary: compacted.summary,
      uiMessages: compacted.messages,
      schedule: task => {
        postStreamTasks.push(task)
      },
      onSkillLoaded: slug => {
        loadedSkills.add(slug)
      }
    })

    let turnUsage = EMPTY_USAGE

    return await createAgentUIStreamResponse({
      agent,
      uiMessages: compacted.messages,
      originalMessages: compacted.messages as InferAgentUIMessage<
        typeof agent
      >[],
      generateMessageId: () => randomUUID(),
      abortSignal: request.signal,
      headers: {
        'Cache-Control': 'private, no-store'
      },
      onStepEnd: async step => {
        const stepUsage = readCallUsage(step, modelId)
        turnUsage = addUsage(turnUsage, stepUsage)
        await withAiSpend(
          { source: 'agent', userId: user.id, accountId: owned.id },
          () =>
            recordAiSpend({
              stage,
              modelId,
              usage: stepUsage
            })
        )
      },
      onEnd: async ({ responseMessage, isContinuation }) => {
        try {
          await upsertPendingApprovals({
            threadId,
            userId: user.id,
            accountId: owned.id,
            parts: responseMessage.parts
          })
          await persistTurnOutcome({
            threadId,
            userId: user.id,
            accountId: owned.id,
            incomingMessages: newUserMessages,
            responseMessage,
            isContinuation,
            loadedSkills: Array.from(loadedSkills),
            modelId,
            usage: turnUsage,
            currentTitle: threadData.thread.title
          })
          shouldCompactAfter = true
        } finally {
          await releaseTurnLock(threadId, user.id, owned.id).catch(() => {})
        }
      }
    })
  } catch (err) {
    await releaseTurnLock(threadId, user.id, owned.id).catch(() => {})
    throw err
  }
}
