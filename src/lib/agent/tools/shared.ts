import 'server-only'

import { AiSpendLimitError } from '@/lib/ai/spend'
import type { BackgroundScheduler } from '@/lib/services/context'
import type { AgentWorkflowSkillSlug } from '../constants'
import {
  consumeVerifiedApproval,
  markApprovalExecutionError,
  type AgentDbClient
} from '../approvals'
import { type AgentIdentitySnapshot } from '../context-compaction'
import { checkSkillGate, type AgentToolName } from './catalog'

export interface AgentToolRuntime {
  threadId: string
  userId: string
  accountId: string
  loadedSkills: Set<AgentWorkflowSkillSlug>
  snapshot?: AgentIdentitySnapshot
  schedule?: BackgroundScheduler
  onSkillLoaded: (slug: AgentWorkflowSkillSlug) => void
  db?: AgentDbClient
}

export function formatToolError(err: unknown): string {
  if (err instanceof AiSpendLimitError) {
    return err.message
  }
  if (err instanceof Error && err.message) {
    return err.message
  }
  return 'Unexpected error while executing tool.'
}

export async function runGatedTool<T extends Record<string, unknown>>(
  runtime: AgentToolRuntime,
  toolName: AgentToolName,
  work: () => Promise<T>
): Promise<T | { ok: false; code: string; error: string }> {
  const gate = checkSkillGate(toolName, runtime.loadedSkills)
  if (gate) return gate

  try {
    return await work()
  } catch (err) {
    return {
      ok: false,
      code: 'TOOL_ERROR',
      error: formatToolError(err)
    }
  }
}

export async function runCriticalTool<T extends Record<string, unknown>>(
  runtime: AgentToolRuntime,
  toolName: AgentToolName,
  toolCallId: string,
  input: unknown,
  work: () => Promise<T>
): Promise<T | { ok: false; code: string; error: string }> {
  const gate = checkSkillGate(toolName, runtime.loadedSkills)
  if (gate) return gate

  const approval = await consumeVerifiedApproval(
    {
      threadId: runtime.threadId,
      userId: runtime.userId,
      accountId: runtime.accountId,
      toolCallId,
      toolName,
      input
    },
    runtime.db
  )
  if (!approval.ok) {
    return {
      ok: false,
      code: approval.code,
      error: approval.message
    }
  }

  try {
    return await work()
  } catch (err) {
    const message = formatToolError(err)
    await markApprovalExecutionError(
      {
        threadId: runtime.threadId,
        userId: runtime.userId,
        accountId: runtime.accountId,
        toolCallId,
        error: message
      },
      runtime.db
    ).catch(() => {})
    return {
      ok: false,
      code: 'TOOL_ERROR',
      error: message
    }
  }
}
