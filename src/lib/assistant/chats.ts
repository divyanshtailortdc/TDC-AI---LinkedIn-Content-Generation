import 'server-only'

import { db } from '@/db'
import { agentMessagesTable, agentThreadsTable } from '@/db/schema'
import { isUuid } from '@/lib/ids'
import type { UIMessage } from 'ai'
import { and, asc, desc, eq, isNull } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import { ASSISTANT_TOOL_NAMES } from './tool-names'

/**
 * Robin's saved chats, one thread per chat for a user and identity, in the
 * tables the removed Copilot used (agent_threads, agent_messages). The route
 * saves the whole conversation after each reply; the chat panel lists them
 * and opens one again. Chats saved by the old Copilot open as text: calls to
 * tools Robin does not have are left out.
 */

/** How many chats the panel lists. */
export const LISTED_CHATS = 30
const TITLE_CHARS = 80

export interface SavedChat {
  id: string
  title: string
  updatedAt: string
}

/** The chat's first question, on one line: its title in the list. */
export function chatTitle(messages: UIMessage[]): string {
  for (const message of messages) {
    if (message.role !== 'user') continue
    const text = message.parts
      .map(part => (part.type === 'text' ? part.text : ''))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim()
    if (!text) continue
    return text.length > TITLE_CHARS
      ? `${text.slice(0, TITLE_CHARS - 1).trimEnd()}…`
      : text
  }
  return 'New chat'
}

const KNOWN_TOOLS = new Set<string>(ASSISTANT_TOOL_NAMES)

/** A saved message as the chat shows it: only parts Robin knows how to show. */
export function readableParts(parts: unknown[]): UIMessage['parts'] {
  return parts.filter((part): part is UIMessage['parts'][number] => {
    if (!part || typeof part !== 'object') return false
    const type = (part as { type?: unknown }).type
    if (typeof type !== 'string') return false
    if (type.startsWith('tool-')) return KNOWN_TOOLS.has(type.slice(5))
    return type === 'text' || type === 'reasoning' || type === 'step-start'
  })
}

/**
 * Saves the conversation as it now stands. A chat id that belongs to
 * someone else, or to another identity, is not touched.
 */
export async function saveChat(input: {
  userId: string
  accountId: string
  chatId: string
  messages: UIMessage[]
}): Promise<boolean> {
  if (!isUuid(input.chatId)) return false
  const now = new Date()
  return db.transaction(async tx => {
    const [existing] = await tx
      .select({
        userId: agentThreadsTable.userId,
        accountId: agentThreadsTable.accountId
      })
      .from(agentThreadsTable)
      .where(eq(agentThreadsTable.id, input.chatId))
      .for('update')
      .limit(1)
    if (
      existing &&
      (existing.userId !== input.userId ||
        existing.accountId !== input.accountId)
    )
      return false
    const title = chatTitle(input.messages)
    if (existing) {
      await tx
        .update(agentThreadsTable)
        .set({ title, lastMessageAt: now, updatedAt: now })
        .where(eq(agentThreadsTable.id, input.chatId))
      await tx
        .delete(agentMessagesTable)
        .where(eq(agentMessagesTable.threadId, input.chatId))
    } else {
      await tx.insert(agentThreadsTable).values({
        id: input.chatId,
        userId: input.userId,
        accountId: input.accountId,
        title,
        lastMessageAt: now
      })
    }
    const seen = new Set<string>()
    const rows = input.messages
      .filter(m => m.role === 'user' || m.role === 'assistant')
      .map((message, seq) => {
        // The browser's id when it is a fresh uuid, so the chat keeps its
        // ids when it is opened again; otherwise a new one.
        const id =
          isUuid(message.id) && !seen.has(message.id)
            ? message.id
            : randomUUID()
        seen.add(id)
        return {
          id,
          threadId: input.chatId,
          accountId: input.accountId,
          seq,
          role: message.role,
          parts: message.parts as unknown[]
        }
      })
    if (rows.length > 0) await tx.insert(agentMessagesTable).values(rows)
    return true
  })
}

/** The identity's chats for this user, most recent first. */
export async function listChats(
  userId: string,
  accountId: string
): Promise<SavedChat[]> {
  const rows = await db
    .select({
      id: agentThreadsTable.id,
      title: agentThreadsTable.title,
      lastMessageAt: agentThreadsTable.lastMessageAt
    })
    .from(agentThreadsTable)
    .where(
      and(
        eq(agentThreadsTable.userId, userId),
        eq(agentThreadsTable.accountId, accountId),
        isNull(agentThreadsTable.archivedAt)
      )
    )
    .orderBy(desc(agentThreadsTable.lastMessageAt))
    .limit(LISTED_CHATS)
  return rows.map(r => ({
    id: r.id,
    title: r.title,
    updatedAt: r.lastMessageAt.toISOString()
  }))
}

/** One chat's messages, or null when it is not this user's for this identity. */
export async function loadChat(
  userId: string,
  accountId: string,
  chatId: string
): Promise<UIMessage[] | null> {
  if (!isUuid(chatId)) return null
  const [thread] = await db
    .select({ id: agentThreadsTable.id })
    .from(agentThreadsTable)
    .where(
      and(
        eq(agentThreadsTable.id, chatId),
        eq(agentThreadsTable.userId, userId),
        eq(agentThreadsTable.accountId, accountId)
      )
    )
    .limit(1)
  if (!thread) return null
  const rows = await db
    .select({
      id: agentMessagesTable.id,
      role: agentMessagesTable.role,
      parts: agentMessagesTable.parts
    })
    .from(agentMessagesTable)
    .where(eq(agentMessagesTable.threadId, thread.id))
    .orderBy(asc(agentMessagesTable.seq))
  return rows.flatMap((row): UIMessage[] => {
    if (row.role !== 'user' && row.role !== 'assistant') return []
    const parts = readableParts(row.parts)
    return parts.length ? [{ id: row.id, role: row.role, parts }] : []
  })
}

/** Deletes one chat; false when it is not this user's for this identity. */
export async function deleteChat(
  userId: string,
  accountId: string,
  chatId: string
): Promise<boolean> {
  if (!isUuid(chatId)) return false
  const deleted = await db
    .delete(agentThreadsTable)
    .where(
      and(
        eq(agentThreadsTable.id, chatId),
        eq(agentThreadsTable.userId, userId),
        eq(agentThreadsTable.accountId, accountId)
      )
    )
    .returning({ id: agentThreadsTable.id })
  return deleted.length > 0
}
