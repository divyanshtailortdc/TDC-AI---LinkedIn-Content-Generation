import 'server-only'

import { createHash, randomUUID } from 'node:crypto'
import { db } from '@/db'
import {
  agentApprovalsTable,
  agentMessagesTable,
  agentThreadsTable
} from '@/db/schema'
import { requireOwnedAccount } from '@/lib/account-guard'
import type { CallUsage } from '@/lib/ai/usage'
import { isUuid } from '@/lib/ids'
import { isTextUIPart, type UIMessage } from 'ai'
import { and, asc, desc, eq, gt, isNull, lt, or, sql } from 'drizzle-orm'
import type { AgentDbClient } from './approvals'
import type { AgentMessageRole, AgentWorkflowSkillSlug } from './constants'
import { cleanLoadedSkills } from './skills'

export const AGENT_TURN_LOCK_MS = 90_000

export class AgentThreadNotFoundError extends Error {
  constructor() {
    super('Chat thread not found for the active identity.')
    this.name = 'AgentThreadNotFoundError'
  }
}

export interface AgentThreadSummary {
  id: string
  accountId: string
  title: string
  loadedSkills: AgentWorkflowSkillSlug[]
  summary: string | null
  summaryUpToSeq: number
  lastMessageAt: string
  createdAt: string
}

export interface PersistedAgentMessageRow {
  id: string
  seq: number
  role: AgentMessageRole
  parts: unknown[]
  model: string | null
  usage: Partial<CallUsage> | null
  createdAt: Date
}

/**
 * Maps arbitrary client message IDs onto valid Postgres UUIDs while preserving
 * valid UUIDs directly. Prevents cross-thread collisions when validating rows.
 */
export function toPostgresMessageId(threadId: string, rawId: string): string {
  if (isUuid(rawId)) return rawId
  const hex = createHash('sha256')
    .update(`${threadId}\0${rawId}`)
    .digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

function deriveThreadTitle(rawPrompt?: string | null): string {
  const cleaned = typeof rawPrompt === 'string' ? rawPrompt.trim().replace(/\s+/g, ' ') : ''
  if (!cleaned) return 'New chat'
  return cleaned.length > 72 ? `${cleaned.slice(0, 69)}...` : cleaned
}

export async function assertOwnedThreadForActor(
  threadId: string,
  userId: string,
  accountId: string,
  database: AgentDbClient = db
) {
  if (!isUuid(threadId) || !isUuid(userId) || !isUuid(accountId)) {
    throw new AgentThreadNotFoundError()
  }
  const [thread] = await database
    .select()
    .from(agentThreadsTable)
    .where(
      and(
        eq(agentThreadsTable.id, threadId),
        eq(agentThreadsTable.userId, userId),
        eq(agentThreadsTable.accountId, accountId),
        isNull(agentThreadsTable.archivedAt)
      )
    )
    .limit(1)
  if (!thread) {
    throw new AgentThreadNotFoundError()
  }
  return thread
}

export async function listThreadsForActor(
  userId: string,
  accountId: string,
  limit = 25,
  database: AgentDbClient = db
): Promise<AgentThreadSummary[]> {
  await requireOwnedAccount(userId, accountId)
  const bounded = Math.min(Math.max(limit, 1), 50)
  const rows = await database
    .select()
    .from(agentThreadsTable)
    .where(
      and(
        eq(agentThreadsTable.userId, userId),
        eq(agentThreadsTable.accountId, accountId),
        isNull(agentThreadsTable.archivedAt)
      )
    )
    .orderBy(desc(agentThreadsTable.lastMessageAt))
    .limit(bounded)

  return rows.map(row => ({
    id: row.id,
    accountId: row.accountId,
    title: row.title,
    loadedSkills: cleanLoadedSkills(row.loadedSkills),
    summary: row.summary,
    summaryUpToSeq: row.summaryUpToSeq,
    lastMessageAt: row.lastMessageAt.toISOString(),
    createdAt: row.createdAt.toISOString()
  }))
}

export async function createThreadForActor(
  userId: string,
  accountId: string,
  initialTitle?: string | null,
  database: AgentDbClient = db
): Promise<AgentThreadSummary> {
  await requireOwnedAccount(userId, accountId)
  const [created] = await database
    .insert(agentThreadsTable)
    .values({
      userId,
      accountId,
      title: deriveThreadTitle(initialTitle)
    })
    .returning()

  if (!created) {
    throw new Error('Failed to create copilot thread')
  }

  return {
    id: created.id,
    accountId: created.accountId,
    title: created.title,
    loadedSkills: cleanLoadedSkills(created.loadedSkills),
    summary: created.summary,
    summaryUpToSeq: created.summaryUpToSeq,
    lastMessageAt: created.lastMessageAt.toISOString(),
    createdAt: created.createdAt.toISOString()
  }
}

export async function getThreadWithMessagesForActor(
  threadId: string,
  userId: string,
  accountId: string,
  database: AgentDbClient = db
): Promise<{
  thread: AgentThreadSummary
  rows: PersistedAgentMessageRow[]
  uiMessages: UIMessage[]
  pendingApprovals: Array<{
    approvalId: string
    toolCallId: string
    toolName: string
    status: string
    expiresAt: string
  }>
}> {
  const thread = await assertOwnedThreadForActor(
    threadId,
    userId,
    accountId,
    database
  )

  const [rows, pendingApprovals] = await Promise.all([
    database
      .select({
        id: agentMessagesTable.id,
        seq: agentMessagesTable.seq,
        role: agentMessagesTable.role,
        parts: agentMessagesTable.parts,
        model: agentMessagesTable.model,
        usage: agentMessagesTable.usage,
        createdAt: agentMessagesTable.createdAt
      })
      .from(agentMessagesTable)
      .where(
        and(
          eq(agentMessagesTable.threadId, thread.id),
          eq(agentMessagesTable.accountId, accountId)
        )
      )
      .orderBy(asc(agentMessagesTable.seq)),
    database
      .select({
        approvalId: agentApprovalsTable.approvalId,
        toolCallId: agentApprovalsTable.toolCallId,
        toolName: agentApprovalsTable.toolName,
        status: agentApprovalsTable.status,
        expiresAt: agentApprovalsTable.expiresAt
      })
      .from(agentApprovalsTable)
      .where(
        and(
          eq(agentApprovalsTable.threadId, thread.id),
          eq(agentApprovalsTable.userId, userId),
          eq(agentApprovalsTable.accountId, accountId),
          eq(agentApprovalsTable.status, 'pending'),
          gt(agentApprovalsTable.expiresAt, new Date())
        )
      )
  ])

  const uiMessages: UIMessage[] = rows.map(row => ({
    id: row.id,
    role: row.role,
    parts: row.parts as UIMessage['parts']
  }))

  return {
    thread: {
      id: thread.id,
      accountId: thread.accountId,
      title: thread.title,
      loadedSkills: cleanLoadedSkills(thread.loadedSkills),
      summary: thread.summary,
      summaryUpToSeq: thread.summaryUpToSeq,
      lastMessageAt: thread.lastMessageAt.toISOString(),
      createdAt: thread.createdAt.toISOString()
    },
    rows,
    uiMessages,
    pendingApprovals: pendingApprovals.map(a => ({
      ...a,
      expiresAt: a.expiresAt.toISOString()
    }))
  }
}

export async function archiveThreadForActor(
  threadId: string,
  userId: string,
  accountId: string,
  database: AgentDbClient = db
): Promise<void> {
  await assertOwnedThreadForActor(threadId, userId, accountId, database)
  await database
    .update(agentThreadsTable)
    .set({ archivedAt: new Date(), updatedAt: new Date() })
    .where(
      and(
        eq(agentThreadsTable.id, threadId),
        eq(agentThreadsTable.userId, userId),
        eq(agentThreadsTable.accountId, accountId)
      )
    )
}

export async function acquireTurnLock(
  threadId: string,
  userId: string,
  accountId: string,
  database: AgentDbClient = db
): Promise<boolean> {
  const now = new Date()
  const lockUntil = new Date(now.getTime() + AGENT_TURN_LOCK_MS)
  const [locked] = await database
    .update(agentThreadsTable)
    .set({
      activeTurnLockUntil: lockUntil,
      updatedAt: now
    })
    .where(
      and(
        eq(agentThreadsTable.id, threadId),
        eq(agentThreadsTable.userId, userId),
        eq(agentThreadsTable.accountId, accountId),
        isNull(agentThreadsTable.archivedAt),
        or(
          isNull(agentThreadsTable.activeTurnLockUntil),
          lt(agentThreadsTable.activeTurnLockUntil, now)
        )
      )
    )
    .returning({ id: agentThreadsTable.id })
  return Boolean(locked)
}

export async function releaseTurnLock(
  threadId: string,
  userId: string,
  accountId: string,
  database: AgentDbClient = db
): Promise<void> {
  await database
    .update(agentThreadsTable)
    .set({
      activeTurnLockUntil: null,
      updatedAt: new Date()
    })
    .where(
      and(
        eq(agentThreadsTable.id, threadId),
        eq(agentThreadsTable.userId, userId),
        eq(agentThreadsTable.accountId, accountId)
      )
    )
}

function firstTextFromMessage(message: UIMessage): string | null {
  const text = message.parts
    .filter(isTextUIPart)
    .map(p => p.text.trim())
    .filter(Boolean)
    .join(' ')
  return text || null
}

/**
 * Persists newly submitted user turns and the generated/continued assistant
 * message for a thread, along with its loaded skills and accumulated turn usage.
 */
export async function persistTurnOutcome(
  params: {
    threadId: string
    userId: string
    accountId: string
    incomingMessages: UIMessage[]
    responseMessage: UIMessage
    isContinuation: boolean
    loadedSkills: AgentWorkflowSkillSlug[]
    modelId: string
    usage: Partial<CallUsage> | null
    currentTitle: string
  },
  database: AgentDbClient = db
): Promise<void> {
  const now = new Date()
  const existingRows = await database
    .select({
      id: agentMessagesTable.id,
      seq: agentMessagesTable.seq
    })
    .from(agentMessagesTable)
    .where(
      and(
        eq(agentMessagesTable.threadId, params.threadId),
        eq(agentMessagesTable.accountId, params.accountId)
      )
    )
    .orderBy(asc(agentMessagesTable.seq))

  const existingIds = new Set(existingRows.map(r => r.id))
  let nextSeq = (existingRows[existingRows.length - 1]?.seq ?? 0) + 1

  // Persist any trailing user message that hasn't been written yet
  let newTitle: string | null = null
  for (const msg of params.incomingMessages) {
    if (msg.role !== 'user') continue
    const rowId = toPostgresMessageId(params.threadId, msg.id)
    if (existingIds.has(rowId)) continue
    existingIds.add(rowId)
    if (params.currentTitle === 'New chat' && !newTitle) {
      const text = firstTextFromMessage(msg)
      if (text) newTitle = deriveThreadTitle(text)
    }
    await database
      .insert(agentMessagesTable)
      .values({
        id: rowId,
        threadId: params.threadId,
        accountId: params.accountId,
        seq: nextSeq,
        role: 'user',
        parts: msg.parts,
        model: null,
        usage: null
      })
      .onConflictDoNothing({
        target: agentMessagesTable.id
      })
    nextSeq += 1
  }

  // Persist or update the assistant response message
  const responseRawId = params.responseMessage.id || randomUUID()
  const responseRowId = toPostgresMessageId(params.threadId, responseRawId)
  const belongsToThread = existingIds.has(responseRowId)

  if (params.isContinuation && belongsToThread) {
    await database
      .update(agentMessagesTable)
      .set({
        parts: params.responseMessage.parts,
        model: params.modelId,
        usage: params.usage
      })
      .where(
        and(
          eq(agentMessagesTable.id, responseRowId),
          eq(agentMessagesTable.threadId, params.threadId),
          eq(agentMessagesTable.accountId, params.accountId)
        )
      )
  } else {
    const insertId = belongsToThread ? randomUUID() : responseRowId
    await database
      .insert(agentMessagesTable)
      .values({
        id: insertId,
        threadId: params.threadId,
        accountId: params.accountId,
        seq: nextSeq,
        role: 'assistant',
        parts: params.responseMessage.parts,
        model: params.modelId,
        usage: params.usage
      })
      .onConflictDoUpdate({
        target: agentMessagesTable.id,
        set: {
          parts: params.responseMessage.parts,
          model: params.modelId,
          usage: params.usage
        },
        setWhere: and(
          eq(agentMessagesTable.threadId, params.threadId),
          eq(agentMessagesTable.accountId, params.accountId)
        )!
      })
  }

  await database
    .update(agentThreadsTable)
    .set({
      ...(newTitle ? { title: newTitle } : {}),
      loadedSkills: params.loadedSkills,
      lastMessageAt: now,
      activeTurnLockUntil: null,
      updatedAt: now
    })
    .where(
      and(
        eq(agentThreadsTable.id, params.threadId),
        eq(agentThreadsTable.userId, params.userId),
        eq(agentThreadsTable.accountId, params.accountId)
      )
    )
}

export async function updateThreadLoadedSkills(
  threadId: string,
  userId: string,
  accountId: string,
  skills: AgentWorkflowSkillSlug[],
  database: AgentDbClient = db
): Promise<void> {
  await database
    .update(agentThreadsTable)
    .set({
      loadedSkills: sql`${JSON.stringify(cleanLoadedSkills(skills))}::jsonb`,
      updatedAt: new Date()
    })
    .where(
      and(
        eq(agentThreadsTable.id, threadId),
        eq(agentThreadsTable.userId, userId),
        eq(agentThreadsTable.accountId, accountId)
      )
    )
}
