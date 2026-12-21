import 'server-only'

import { db } from '@/db'
import { agentMessagesTable, agentThreadsTable } from '@/db/schema'
import { isUuid } from '@/lib/ids'
import { deleteChatFiles } from '@/lib/media/image-store'
import type { UIMessage } from 'ai'
import { and, asc, desc, eq, gte, isNull, lt, max, or } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { chatFileOf, chatFilesOf } from './chat-files'
import { ASSISTANT_TOOL_NAMES } from './tool-registry'

/**
 * Robin's saved chats, one thread per chat for a user and identity, in the
 * tables the removed Copilot used (agent_threads, agent_messages). The server
 * owns the conversation: each turn locks the chat (openTurn), adds the
 * user's message, and saves the answer when it ends (closeTurn). Messages are
 * only ever added; the newest answer alone is updated while its turn goes
 * on (a card answered, an approval given, a continuation). The chat panel
 * lists the chats and opens one again. Chats saved by the old Copilot open
 * as text: calls to tools Robin does not have are left out.
 */

/** How many chats the panel lists. */
export const LISTED_CHATS = 30
const TITLE_CHARS = 80

export interface SavedChat {
  id: string
  title: string
  updatedAt: string
}

/**
 * The chat's first question, on one line: its title in the list. A question
 * that is only a file is titled by the file's name.
 */
export function chatTitle(messages: UIMessage[]): string {
  for (const message of messages) {
    if (message.role !== 'user') continue
    const text =
      message.parts
        .map(part => (part.type === 'text' ? part.text : ''))
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim() || (chatFilesOf(message)[0]?.filename ?? '')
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
    if (type === 'file') return chatFileOf(part) !== null
    return type === 'text' || type === 'reasoning' || type === 'step-start'
  })
}

/**
 * How long one turn may hold a chat: the chat route's maxDuration (300 s,
 * src/app/api/assistant/chat/route.ts) and a margin. A turn whose server
 * stopped lets go once it has passed.
 */
export const TURN_LOCK_MS = 330_000
/** A new turn waits this long, a few times, for the one before to let go. */
const TURN_WAIT_MS = 750
const TURN_WAIT_TRIES = 4

/** What a chat carries from turn to turn, besides its messages. */
export interface ChatState {
  /** Notes on the messages before summaryUpToSeq (./summary.ts). */
  summary: string | null
  summaryUpToSeq: number
  loadedSkills: string[]
  pickedIdeaIds: string[]
}

export type OpenTurn =
  | { status: 'open'; chat: ChatState }
  | { status: 'busy' }
  | { status: 'not-found' }

/**
 * Starts a turn: makes the chat if it is new, and locks it so a second tab
 * cannot answer it at the same time. Not found when the chat id belongs to
 * someone else or another identity; busy when another turn holds it.
 */
export async function openTurn(input: {
  userId: string
  accountId: string
  chatId: string
}): Promise<OpenTurn> {
  if (!isUuid(input.chatId)) return { status: 'not-found' }
  const t = agentThreadsTable
  for (let attempt = 1; ; attempt += 1) {
    const now = new Date()
    const until = new Date(now.getTime() + TURN_LOCK_MS)
    const [row] = await db
      .insert(t)
      .values({
        id: input.chatId,
        userId: input.userId,
        accountId: input.accountId,
        activeTurnLockUntil: until,
        lastMessageAt: now
      })
      .onConflictDoUpdate({
        target: t.id,
        set: { activeTurnLockUntil: until },
        setWhere: and(
          eq(t.userId, input.userId),
          eq(t.accountId, input.accountId),
          or(isNull(t.activeTurnLockUntil), lt(t.activeTurnLockUntil, now))
        )
      })
      .returning({
        summary: t.summary,
        summaryUpToSeq: t.summaryUpToSeq,
        loadedSkills: t.loadedSkills,
        pickedIdeaIds: t.pickedIdeaIds
      })
    if (row) return { status: 'open', chat: row }
    const [owner] = await db
      .select({ userId: t.userId, accountId: t.accountId })
      .from(t)
      .where(eq(t.id, input.chatId))
      .limit(1)
    if (
      !owner ||
      owner.userId !== input.userId ||
      owner.accountId !== input.accountId
    )
      return { status: 'not-found' }
    if (attempt >= TURN_WAIT_TRIES) return { status: 'busy' }
    await sleep(TURN_WAIT_MS)
  }
}

/** Lets go of a chat after a turn that ended before its answer. */
export async function releaseTurn(chatId: string): Promise<void> {
  await db
    .update(agentThreadsTable)
    .set({ activeTurnLockUntil: null })
    .where(eq(agentThreadsTable.id, chatId))
}

export interface SavedMessage {
  seq: number
  message: UIMessage
}

/**
 * A chat's messages from `fromSeq` on (the newest `limit` of them), and the
 * seq of its last message (-1 for none), for a turn to go on from.
 */
export async function loadTurnMessages(
  chatId: string,
  fromSeq: number,
  limit: number
): Promise<{ messages: SavedMessage[]; lastSeq: number }> {
  const m = agentMessagesTable
  const [rows, [last]] = await Promise.all([
    db
      .select({ id: m.id, seq: m.seq, role: m.role, parts: m.parts })
      .from(m)
      .where(and(eq(m.threadId, chatId), gte(m.seq, fromSeq)))
      .orderBy(desc(m.seq))
      .limit(limit),
    db
      .select({ seq: max(m.seq) })
      .from(m)
      .where(eq(m.threadId, chatId))
  ])
  const messages = rows.reverse().flatMap((row): SavedMessage[] => {
    if (row.role !== 'user' && row.role !== 'assistant') return []
    const parts = readableParts(row.parts)
    return parts.length
      ? [{ seq: row.seq, message: { id: row.id, role: row.role, parts } }]
      : []
  })
  return { messages, lastSeq: last?.seq ?? -1 }
}

/**
 * Adds a message at `seq`. Keeps the browser's id when it is a uuid no
 * other message has; the first message also names the chat.
 */
export async function appendMessage(input: {
  chatId: string
  accountId: string
  seq: number
  message: UIMessage
}): Promise<UIMessage> {
  const role = input.message.role === 'user' ? 'user' : 'assistant'
  const insert = (id: string) =>
    db
      .insert(agentMessagesTable)
      .values({
        id,
        threadId: input.chatId,
        accountId: input.accountId,
        seq: input.seq,
        role,
        parts: input.message.parts as unknown[]
      })
      .onConflictDoNothing({ target: agentMessagesTable.id })
      .returning({ id: agentMessagesTable.id })
  let [row] = isUuid(input.message.id) ? await insert(input.message.id) : []
  if (!row) [row] = await insert(randomUUID())
  if (!row) throw new Error('The message could not be saved.')
  if (input.seq === 0) {
    await db
      .update(agentThreadsTable)
      .set({ title: chatTitle([input.message]) })
      .where(eq(agentThreadsTable.id, input.chatId))
  }
  return { ...input.message, id: row.id }
}

/** Updates the chat's newest message (an answer whose turn goes on). */
export async function replaceNewestMessage(input: {
  chatId: string
  message: UIMessage
}): Promise<void> {
  await db
    .update(agentMessagesTable)
    .set({ parts: input.message.parts as unknown[] })
    .where(
      and(
        eq(agentMessagesTable.threadId, input.chatId),
        eq(agentMessagesTable.id, input.message.id)
      )
    )
}

/**
 * Ends a turn: saves its answer (added, or the newest message updated for a
 * continuation), keeps what the chat now carries, and lets go of the chat.
 */
export async function closeTurn(input: {
  chatId: string
  accountId: string
  answer: {
    message: UIMessage
    isContinuation: boolean
    /** Where a new answer goes. */
    seq: number
    model: string
  } | null
  loadedSkills: Iterable<string>
  pickedIdeaIds: Iterable<string>
}): Promise<void> {
  const now = new Date()
  await db.transaction(async tx => {
    const answer = input.answer
    if (answer?.isContinuation) {
      await tx
        .update(agentMessagesTable)
        .set({ parts: answer.message.parts as unknown[], model: answer.model })
        .where(
          and(
            eq(agentMessagesTable.threadId, input.chatId),
            eq(agentMessagesTable.id, answer.message.id)
          )
        )
    } else if (answer) {
      await tx.insert(agentMessagesTable).values({
        id: isUuid(answer.message.id) ? answer.message.id : randomUUID(),
        threadId: input.chatId,
        accountId: input.accountId,
        seq: answer.seq,
        role: 'assistant',
        parts: answer.message.parts as unknown[],
        model: answer.model
      })
    }
    await tx
      .update(agentThreadsTable)
      .set({
        loadedSkills: [...new Set(input.loadedSkills)],
        pickedIdeaIds: [...new Set(input.pickedIdeaIds)],
        lastMessageAt: now,
        updatedAt: now,
        activeTurnLockUntil: null
      })
      .where(eq(agentThreadsTable.id, input.chatId))
  })
}

/**
 * Keeps notes on the chat's older messages, up to (not including) `upToSeq`.
 * Only when no other summary was saved since `fromSeq` was read.
 */
export async function saveChatSummary(input: {
  chatId: string
  summary: string
  fromSeq: number
  upToSeq: number
}): Promise<boolean> {
  const saved = await db
    .update(agentThreadsTable)
    .set({ summary: input.summary, summaryUpToSeq: input.upToSeq })
    .where(
      and(
        eq(agentThreadsTable.id, input.chatId),
        eq(agentThreadsTable.summaryUpToSeq, input.fromSeq)
      )
    )
    .returning({ id: agentThreadsTable.id })
  return saved.length > 0
}

/** A chat's summary state, when it is this user's for this identity. */
export async function chatSummaryState(
  userId: string,
  accountId: string,
  chatId: string
): Promise<{ summary: string | null; summaryUpToSeq: number } | null> {
  const [row] = await db
    .select({
      summary: agentThreadsTable.summary,
      summaryUpToSeq: agentThreadsTable.summaryUpToSeq
    })
    .from(agentThreadsTable)
    .where(
      and(
        eq(agentThreadsTable.id, chatId),
        eq(agentThreadsTable.userId, userId),
        eq(agentThreadsTable.accountId, accountId)
      )
    )
    .limit(1)
  return row ?? null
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
  if (deleted.length === 0) return false
  // Its attached files go too; a failure is only logged (deleteChatFiles).
  await deleteChatFiles(accountId, chatId)
  return true
}

/**
 * Whether files may be attached to this chat: it is this user's chat for
 * this identity, or not saved yet (a new chat is saved with its first
 * message, by the user who opened it).
 */
export async function canAttachToChat(
  userId: string,
  accountId: string,
  chatId: string
): Promise<boolean> {
  if (!isUuid(chatId)) return false
  const [row] = await db
    .select({
      userId: agentThreadsTable.userId,
      accountId: agentThreadsTable.accountId
    })
    .from(agentThreadsTable)
    .where(eq(agentThreadsTable.id, chatId))
    .limit(1)
  return !row || (row.userId === userId && row.accountId === accountId)
}
