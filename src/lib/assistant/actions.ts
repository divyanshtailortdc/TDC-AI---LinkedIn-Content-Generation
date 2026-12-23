import 'server-only'

import { db } from '@/db'
import { agentActionsTable, aiUsageTable, type AgentActionRisk } from '@/db/schema'
import { and, asc, desc, eq, gte, inArray, isNotNull, sql } from 'drizzle-orm'
import type { DraftCall, RevisionAction } from './progress'

/**
 * What Kavi did: every call to a tool that changes something, every
 * approval the user declined, and what the user picked or decided on a card
 * (risk "choice"), in agent_actions. Written by the server as the
 * tools run, so it is the record of who approved what, whatever the browser's
 * copy of the chat says.
 *
 * A tool call is recorded once (its call id is unique per identity) before
 * it runs, so an approval sent again (a replayed request) is refused instead
 * of run twice. If the record cannot be written, the tool does not run.
 */

export interface ActionCall {
  toolName: string
  toolCallId: string
  risk: AgentActionRisk
  input: unknown
  /** Critical tools: it runs because the user approved it. */
  approved?: boolean
  /** What the user wrote or chose on the approval card. */
  reason?: string
}

export type ActionStart = { ok: true } | { ok: false; error: string }

export interface ActionOutcome {
  result?: unknown
  error?: string
}

/** What the user answered on a card the browser answers (pickIdeas, waitForPosts). */
export interface CardChoice {
  toolName: string
  toolCallId: string
  input: unknown
  /** The card's answer, as the browser sent it. */
  result: unknown
}

/** Ideas the user picked on a pick card, with the formats and skills to write them in. */
export interface IdeaPick {
  ideaIds: string[]
  formats: string[]
  skillIds: string[]
}

export interface ActionLog {
  /** Records a call before it runs; refused when it ran before or cannot be recorded. */
  start(call: ActionCall): Promise<ActionStart>
  /** How a started call ended (for a background tool, once its work has). */
  finish(toolCallId: string, outcome: ActionOutcome): Promise<void>
  /** The user declined the call's approval card. */
  declined(call: Omit<ActionCall, 'approved'>): Promise<void>
  /** Records what the user picked or decided on a card; false if it could not be. */
  choice(answer: CardChoice): Promise<boolean>
  /** The picks made on this chat's pick cards, newest first. */
  picks(): Promise<IdeaPick[]>
}

export const ALREADY_RAN =
  'This was already done in this chat, so it was not done again.'
export const NOT_RECORDED =
  'This could not be recorded, so nothing was done. Try again in a moment.'

/** Results are kept whole up to this size; bigger ones keep a preview. */
const MAX_RESULT_CHARS = 20_000

/** A result small enough to keep. */
export function boundedResult(value: unknown): unknown {
  if (value === undefined) return null
  let json: string
  try {
    json = JSON.stringify(value)
  } catch {
    return { unreadable: true }
  }
  return json.length <= MAX_RESULT_CHARS
    ? value
    : { truncated: true, preview: json.slice(0, MAX_RESULT_CHARS) }
}

/** The action log for one chat turn of a user on an identity. */
export function databaseActionLog(scope: {
  userId: string
  accountId: string
  threadId: string
}): ActionLog {
  return {
    async start(call) {
      try {
        const [row] = await db
          .insert(agentActionsTable)
          .values({
            threadId: scope.threadId,
            userId: scope.userId,
            accountId: scope.accountId,
            toolCallId: call.toolCallId,
            toolName: call.toolName,
            risk: call.risk,
            input: boundedResult(call.input),
            status: 'running',
            approved: call.approved ?? null,
            reason: call.reason ?? null
          })
          .onConflictDoNothing({
            target: [agentActionsTable.accountId, agentActionsTable.toolCallId]
          })
          .returning({ id: agentActionsTable.id })
        return row ? { ok: true } : { ok: false, error: ALREADY_RAN }
      } catch (err) {
        console.error(`Kavi could not record ${call.toolName}:`, err)
        return { ok: false, error: NOT_RECORDED }
      }
    },

    async finish(toolCallId, outcome) {
      try {
        await db
          .update(agentActionsTable)
          .set({
            status: outcome.error ? 'failed' : 'done',
            result: outcome.error ? null : boundedResult(outcome.result),
            error: outcome.error ?? null,
            finishedAt: new Date()
          })
          .where(
            and(
              eq(agentActionsTable.accountId, scope.accountId),
              eq(agentActionsTable.toolCallId, toolCallId)
            )
          )
      } catch (err) {
        console.error('Kavi could not record how an action ended:', err)
      }
    },

    async declined(call) {
      try {
        await db
          .insert(agentActionsTable)
          .values({
            threadId: scope.threadId,
            userId: scope.userId,
            accountId: scope.accountId,
            toolCallId: call.toolCallId,
            toolName: call.toolName,
            risk: call.risk,
            input: boundedResult(call.input),
            status: 'declined',
            approved: false,
            reason: call.reason ?? null,
            finishedAt: new Date()
          })
          .onConflictDoNothing({
            target: [agentActionsTable.accountId, agentActionsTable.toolCallId]
          })
      } catch (err) {
        console.error(`Kavi could not record a declined ${call.toolName}:`, err)
      }
    },

    async choice(answer) {
      try {
        await db
          .insert(agentActionsTable)
          .values({
            threadId: scope.threadId,
            userId: scope.userId,
            accountId: scope.accountId,
            toolCallId: answer.toolCallId,
            toolName: answer.toolName,
            risk: 'choice',
            input: boundedResult(answer.input),
            status: 'done',
            approved: true,
            result: boundedResult(answer.result),
            finishedAt: new Date()
          })
          .onConflictDoNothing({
            target: [agentActionsTable.accountId, agentActionsTable.toolCallId]
          })
        return true
      } catch (err) {
        console.error(`Kavi could not record a ${answer.toolName} answer:`, err)
        return false
      }
    },

    async picks() {
      const rows = await db
        .select({ result: agentActionsTable.result })
        .from(agentActionsTable)
        .where(
          and(
            eq(agentActionsTable.accountId, scope.accountId),
            eq(agentActionsTable.userId, scope.userId),
            eq(agentActionsTable.threadId, scope.threadId),
            eq(agentActionsTable.toolName, 'pickIdeas'),
            eq(agentActionsTable.risk, 'choice')
          )
        )
        .orderBy(desc(agentActionsTable.createdAt))
        .limit(MAX_PICKS_READ)
      return rows.flatMap(row => {
        const pick = pickOf(row.result)
        return pick ? [pick] : []
      })
    }
  }
}

/** The newest pick cards writePosts looks through. */
const MAX_PICKS_READ = 20

const idList = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((v): v is string => typeof v === 'string')
    : []

/** A pick card's answer as a pick; null for "None of these" or an error. */
export function pickOf(result: unknown): IdeaPick | null {
  if (!result || typeof result !== 'object') return null
  const r = result as Record<string, unknown>
  const ideaIds = idList(r.ideaIds)
  const formats = idList(r.formats)
  if (ideaIds.length === 0 || formats.length === 0) return null
  return { ideaIds, formats, skillIds: idList(r.skillIds) }
}

/** The revisePost calls in one chat for these posts, newest first. */
export async function revisionActions(scope: {
  userId: string
  accountId: string
  threadId: string
  postIds: string[]
}): Promise<RevisionAction[]> {
  if (scope.postIds.length === 0) return []
  return db
    .select({
      input: agentActionsTable.input,
      status: agentActionsTable.status,
      result: agentActionsTable.result,
      error: agentActionsTable.error,
      createdAt: agentActionsTable.createdAt
    })
    .from(agentActionsTable)
    .where(
      and(
        eq(agentActionsTable.accountId, scope.accountId),
        eq(agentActionsTable.userId, scope.userId),
        eq(agentActionsTable.threadId, scope.threadId),
        eq(agentActionsTable.toolName, 'revisePost'),
        inArray(sql<string>`${agentActionsTable.input}->>'postId'`, scope.postIds)
      )
    )
    .orderBy(desc(agentActionsTable.createdAt))
}

/**
 * The model calls made writing posts since the newest writePosts in this chat,
 * for the writing card to show where each post is (draftStages). Each call
 * names the post it is for; the posts have no row until they are saved.
 */
export async function writingCalls(scope: {
  userId: string
  accountId: string
  threadId: string
}): Promise<DraftCall[]> {
  const [started] = await db
    .select({ at: agentActionsTable.createdAt })
    .from(agentActionsTable)
    .where(
      and(
        eq(agentActionsTable.accountId, scope.accountId),
        eq(agentActionsTable.userId, scope.userId),
        eq(agentActionsTable.threadId, scope.threadId),
        eq(agentActionsTable.toolName, 'writePosts')
      )
    )
    .orderBy(desc(agentActionsTable.createdAt))
    .limit(1)
  if (!started) return []
  const calls = await db
    .select({
      draftId: aiUsageTable.draftId,
      stage: aiUsageTable.stage,
      createdAt: aiUsageTable.createdAt
    })
    .from(aiUsageTable)
    .where(
      and(
        eq(aiUsageTable.accountId, scope.accountId),
        isNotNull(aiUsageTable.draftId),
        gte(aiUsageTable.createdAt, started.at)
      )
    )
    .orderBy(asc(aiUsageTable.createdAt))
    .limit(400)
  return calls.flatMap(c => (c.draftId ? [{ ...c, draftId: c.draftId }] : []))
}
