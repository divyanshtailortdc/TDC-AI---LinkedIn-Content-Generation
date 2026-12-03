import 'server-only'

import { randomBytes } from 'node:crypto'
import { db } from '@/db'
import { agentApprovalsTable } from '@/db/schema'
import { env } from '@/env'
import { isToolUIPart, getToolName, type UIMessage } from 'ai'
import { and, eq, gt, sql } from 'drizzle-orm'
import type { PgDatabase } from 'drizzle-orm/pg-core'
import type { PostgresJsQueryResultHKT } from 'drizzle-orm/postgres-js'
import { hashToolArgs } from './approval-hash'

export const APPROVAL_TTL_MS = 15 * 60 * 1000

export type AgentDbClient = PgDatabase<PostgresJsQueryResultHKT, any, any>

let devEphemeralSecret: string | null = null

/**
 * Returns the HMAC secret used by AI SDK `experimental_toolApprovalSecret`.
 * Production requires an explicit secret; development/test uses a per-process
 * ephemeral key when env vars are unset.
 */
export function getApprovalSecret(): string {
  const configured = env.AGENT_APPROVAL_SECRET ?? env.BETTER_AUTH_SECRET
  if (configured) return configured
  if (env.APP_ENV === 'production') {
    throw new Error(
      'AGENT_APPROVAL_SECRET or BETTER_AUTH_SECRET must be set in production'
    )
  }
  if (!devEphemeralSecret) {
    devEphemeralSecret = randomBytes(32).toString('hex')
  }
  return devEphemeralSecret
}

function normalizeSnapshot(input: unknown): Record<string, unknown> {
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    return input as Record<string, unknown>
  }
  return { value: input ?? null }
}

/**
 * Persists pending rows in `agent_approvals` for any `approval-requested`
 * tool parts produced in an assistant message. Already-decided or executed
 * rows are never overwritten.
 */
export async function upsertPendingApprovals(
  params: {
    threadId: string
    userId: string
    accountId: string
    parts: UIMessage['parts']
    ttlMs?: number
  },
  database: AgentDbClient = db
): Promise<void> {
  const now = new Date()
  const expiresAt = new Date(now.getTime() + (params.ttlMs ?? APPROVAL_TTL_MS))

  for (const part of params.parts) {
    if (!isToolUIPart(part) || part.state !== 'approval-requested') continue
    const approvalId = part.approval?.id
    if (!approvalId || !part.toolCallId) continue

    const toolName = getToolName(part)
    const argsHash = hashToolArgs(part.input)
    const argsSnapshot = normalizeSnapshot(part.input)

    await database
      .insert(agentApprovalsTable)
      .values({
        threadId: params.threadId,
        userId: params.userId,
        accountId: params.accountId,
        approvalId,
        toolCallId: part.toolCallId,
        toolName,
        argsHash,
        argsSnapshot,
        status: 'pending',
        expiresAt
      })
      .onConflictDoUpdate({
        target: [agentApprovalsTable.threadId, agentApprovalsTable.toolCallId],
        set: {
          approvalId,
          toolName,
          argsHash,
          argsSnapshot,
          expiresAt
        },
        setWhere: sql`${agentApprovalsTable.status} = 'pending'`
      })
  }
}

/**
 * Synchronizes user decisions (`approval-responded`) from incoming client
 * messages into `agent_approvals` before running the continuation stream.
 */
export async function recordApprovalDecisions(
  params: {
    threadId: string
    userId: string
    accountId: string
    messages: UIMessage[]
  },
  database: AgentDbClient = db
): Promise<void> {
  const now = new Date()

  for (const message of params.messages) {
    if (message.role !== 'assistant' || !Array.isArray(message.parts)) continue
    for (const part of message.parts) {
      if (!isToolUIPart(part) || part.state !== 'approval-responded') continue
      const approvalId = part.approval?.id
      const approved = part.approval?.approved
      if (!approvalId || typeof approved !== 'boolean') continue

      const [row] = await database
        .select({
          id: agentApprovalsTable.id,
          status: agentApprovalsTable.status,
          expiresAt: agentApprovalsTable.expiresAt
        })
        .from(agentApprovalsTable)
        .where(
          and(
            eq(agentApprovalsTable.threadId, params.threadId),
            eq(agentApprovalsTable.userId, params.userId),
            eq(agentApprovalsTable.accountId, params.accountId),
            eq(agentApprovalsTable.approvalId, approvalId)
          )
        )
        .limit(1)

      if (!row || row.status !== 'pending') continue

      if (row.expiresAt.getTime() <= now.getTime()) {
        await database
          .update(agentApprovalsTable)
          .set({
            status: 'expired',
            decidedAt: now
          })
          .where(
            and(
              eq(agentApprovalsTable.id, row.id),
              eq(agentApprovalsTable.status, 'pending')
            )
          )
        continue
      }

      await database
        .update(agentApprovalsTable)
        .set({
          status: approved ? 'approved' : 'rejected',
          decidedAt: now
        })
        .where(
          and(
            eq(agentApprovalsTable.id, row.id),
            eq(agentApprovalsTable.status, 'pending'),
            gt(agentApprovalsTable.expiresAt, now)
          )
        )
    }
  }
}

export type ApprovalConsumeFailureCode =
  | 'APPROVAL_MISSING'
  | 'APPROVAL_NOT_APPROVED'
  | 'APPROVAL_REJECTED'
  | 'APPROVAL_ALREADY_EXECUTED'
  | 'APPROVAL_EXPIRED'
  | 'APPROVAL_ARGS_MISMATCH'

export type ConsumeApprovalResult =
  | { ok: true; approvalId: string }
  | { ok: false; code: ApprovalConsumeFailureCode; message: string }

/**
 * Atomically transitions a matching `approved` ledger row to `executed` if it
 * belongs to `(threadId, userId, accountId)`, matches `toolCallId` + `toolName`
 * + SHA-256 `argsHash`, and has not expired. Prevents replay, tampering, and
 * cross-identity execution.
 */
export async function consumeVerifiedApproval(
  params: {
    threadId: string
    userId: string
    accountId: string
    toolCallId: string
    toolName: string
    input: unknown
  },
  database: AgentDbClient = db
): Promise<ConsumeApprovalResult> {
  const now = new Date()
  const expectedHash = hashToolArgs(params.input)

  const [consumed] = await database
    .update(agentApprovalsTable)
    .set({
      status: 'executed',
      executedAt: now
    })
    .where(
      and(
        eq(agentApprovalsTable.threadId, params.threadId),
        eq(agentApprovalsTable.userId, params.userId),
        eq(agentApprovalsTable.accountId, params.accountId),
        eq(agentApprovalsTable.toolCallId, params.toolCallId),
        eq(agentApprovalsTable.toolName, params.toolName),
        eq(agentApprovalsTable.argsHash, expectedHash),
        eq(agentApprovalsTable.status, 'approved'),
        gt(agentApprovalsTable.expiresAt, now)
      )
    )
    .returning({ approvalId: agentApprovalsTable.approvalId })

  if (consumed) {
    return { ok: true, approvalId: consumed.approvalId }
  }

  const [existing] = await database
    .select({
      status: agentApprovalsTable.status,
      toolName: agentApprovalsTable.toolName,
      argsHash: agentApprovalsTable.argsHash,
      expiresAt: agentApprovalsTable.expiresAt
    })
    .from(agentApprovalsTable)
    .where(
      and(
        eq(agentApprovalsTable.threadId, params.threadId),
        eq(agentApprovalsTable.userId, params.userId),
        eq(agentApprovalsTable.accountId, params.accountId),
        eq(agentApprovalsTable.toolCallId, params.toolCallId)
      )
    )
    .limit(1)

  if (!existing) {
    return {
      ok: false,
      code: 'APPROVAL_MISSING',
      message:
        'This critical action does not have a valid server-side approval record for this thread and identity.'
    }
  }
  if (
    existing.toolName !== params.toolName ||
    existing.argsHash !== expectedHash
  ) {
    return {
      ok: false,
      code: 'APPROVAL_ARGS_MISMATCH',
      message:
        'Tool parameters no longer match the originally approved payload. Request confirmation again.'
    }
  }
  if (existing.status === 'executed') {
    return {
      ok: false,
      code: 'APPROVAL_ALREADY_EXECUTED',
      message: 'This approved action has already been executed.'
    }
  }
  if (existing.status === 'rejected') {
    return {
      ok: false,
      code: 'APPROVAL_REJECTED',
      message: 'This action was declined by the user.'
    }
  }
  if (
    existing.status === 'expired' ||
    existing.expiresAt.getTime() <= now.getTime()
  ) {
    await database
      .update(agentApprovalsTable)
      .set({ status: 'expired' })
      .where(
        and(
          eq(agentApprovalsTable.threadId, params.threadId),
          eq(agentApprovalsTable.toolCallId, params.toolCallId),
          eq(agentApprovalsTable.status, 'approved')
        )
      )
    return {
      ok: false,
      code: 'APPROVAL_EXPIRED',
      message:
        'Approval expired after 15 minutes. Request fresh confirmation before proceeding.'
    }
  }

  return {
    ok: false,
    code: 'APPROVAL_NOT_APPROVED',
    message: 'This critical action has not been approved yet.'
  }
}

export async function markApprovalExecutionError(
  params: {
    threadId: string
    userId: string
    accountId: string
    toolCallId: string
    error: string
  },
  database: AgentDbClient = db
): Promise<void> {
  await database
    .update(agentApprovalsTable)
    .set({ error: params.error.slice(0, 1000) })
    .where(
      and(
        eq(agentApprovalsTable.threadId, params.threadId),
        eq(agentApprovalsTable.userId, params.userId),
        eq(agentApprovalsTable.accountId, params.accountId),
        eq(agentApprovalsTable.toolCallId, params.toolCallId)
      )
    )
}
