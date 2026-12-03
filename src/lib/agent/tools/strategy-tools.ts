import 'server-only'

import { GOAL_OBJECTIVES } from '@/lib/goal-objectives'
import {
  deleteGoalForActor,
  insertGoalForActor,
  suggestGoalsForActor,
  updateGoalForActor
} from '@/lib/services/goals'
import {
  approveIdeaForUser,
  approveManyIdeasForIdentity,
  deleteIdeasForIdentity,
  rejectIdeaForUser
} from '@/lib/services/ideas'
import { startRunForIdentity, stopRunForUser } from '@/lib/services/runs'
import { tool } from 'ai'
import { z } from 'zod'
import { runCriticalTool, runGatedTool, type AgentToolRuntime } from './shared'

export function buildStrategyTools(runtime: AgentToolRuntime) {
  const actor = { userId: runtime.userId, accountId: runtime.accountId }

  return {
    suggestGoals: tool({
      description:
        'Requires content-strategy skill. Generate AI goal suggestions tailored to this brand identity, offerings, and active channels.',
      inputSchema: z.object({}),
      execute: async () =>
        runGatedTool(runtime, 'suggestGoals', async () => {
          const result = await suggestGoalsForActor(actor, {
            spendSource: 'agent'
          })
          if (!result.success) {
            return { ok: false as const, code: 'TOOL_ERROR', error: result.error }
          }
          return { ok: true as const, suggestions: result.suggestions }
        })
    }),

    saveGoal: tool({
      description:
        'Requires content-strategy skill. Create a new goal or update an existing goal for the active identity.',
      inputSchema: z.object({
        goalId: z
          .string()
          .uuid()
          .optional()
          .describe('Pass existing goal UUID to update; omit to create a new goal.'),
        title: z.string().min(2).max(160),
        objectiveType: z.enum(GOAL_OBJECTIVES),
        keyMessage: z.string().min(2).max(500),
        desiredAction: z.string().max(300).optional(),
        targetUrl: z.string().max(500).optional(),
        linkStrategy: z.enum(['body', 'first_comment']).default('first_comment'),
        platforms: z.array(z.string()).optional(),
        active: z.boolean().optional()
      }),
      execute: async input =>
        runGatedTool(runtime, 'saveGoal', async () => {
          const payload = {
            title: input.title,
            objectiveType: input.objectiveType,
            keyMessage: input.keyMessage,
            desiredAction: input.desiredAction,
            targetUrl: input.targetUrl,
            linkStrategy: input.linkStrategy,
            platforms: input.platforms
          }
          const res = input.goalId
            ? await updateGoalForActor(actor, input.goalId, payload)
            : await insertGoalForActor(actor, payload, { active: input.active })
          return {
            ok: true as const,
            action: input.goalId ? ('updated' as const) : ('created' as const),
            goal: res.goal
          }
        })
    }),

    deleteGoal: tool({
      description:
        'CRITICAL (requires confirmation + content-strategy skill). Permanently delete a goal from this identity.',
      inputSchema: z.object({
        goalId: z.string().uuid()
      }),
      needsApproval: true,
      execute: async (input, { toolCallId }) =>
        runCriticalTool(runtime, 'deleteGoal', toolCallId, input, async () => {
          const deleted = await deleteGoalForActor(actor, input.goalId)
          return { ok: true as const, deleted: deleted.goal }
        })
    }),

    startIdeationRun: tool({
      description:
        'Requires content-strategy skill. Enqueue a background research and ideation run for the specified goal IDs (or omit to use active goals). Returns runId immediately.',
      inputSchema: z.object({
        goalIds: z.array(z.string().uuid()).min(1).max(10),
        channel: z
          .string()
          .optional()
          .describe('Optional single platform id (e.g. linkedin, x); omit for all enabled platforms.')
      }),
      execute: async ({ goalIds, channel }) =>
        runGatedTool(runtime, 'startIdeationRun', async () => {
          const run = await startRunForIdentity(
            actor,
            goalIds,
            channel ?? null,
            runtime.schedule
          )
          return {
            ok: true as const,
            runId: run.id,
            status: run.status,
            channel: run.channel,
            goalIds
          }
        })
    }),

    stopIdeationRun: tool({
      description:
        'Requires content-strategy skill. Stop a currently running or queued ideation run for this identity.',
      inputSchema: z.object({
        runId: z.string().uuid()
      }),
      execute: async ({ runId }) =>
        runGatedTool(runtime, 'stopIdeationRun', async () => {
          const res = await stopRunForUser(runtime.userId, runId, {
            accountId: runtime.accountId
          })
          if (!res.success) {
            return { ok: false as const, code: 'TOOL_ERROR', error: res.error }
          }
          return { ok: true as const, runId: res.runId }
        })
    }),

    decideIdeas: tool({
      description:
        'Requires content-strategy skill. Approve one or more ideas, or reject an idea with an optional reason so future runs learn.',
      inputSchema: z.object({
        decision: z.enum(['approve', 'reject']),
        ideaIds: z.array(z.string().uuid()).min(1).max(30),
        reason: z
          .string()
          .max(500)
          .optional()
          .describe('Feedback reason recorded when rejecting an idea.')
      }),
      execute: async ({ decision, ideaIds, reason }) =>
        runGatedTool(runtime, 'decideIdeas', async () => {
          if (decision === 'approve') {
            if (ideaIds.length === 1) {
              const res = await approveIdeaForUser(runtime.userId, ideaIds[0]!, {
                accountId: runtime.accountId
              })
              return {
                ok: true as const,
                decision,
                ideaIds: [res.id]
              }
            }
            const res = await approveManyIdeasForIdentity(
              runtime.accountId,
              ideaIds
            )
            if (!res.success) {
              return { ok: false as const, code: 'TOOL_ERROR', error: res.error }
            }
            return {
              ok: true as const,
              decision,
              ideaIds: res.approvedIds
            }
          }

          const rejectedIds: string[] = []
          for (const ideaId of ideaIds) {
            const res = await rejectIdeaForUser(runtime.userId, ideaId, reason, {
              accountId: runtime.accountId
            })
            rejectedIds.push(res.id)
          }
          return {
            ok: true as const,
            decision,
            ideaIds: rejectedIds
          }
        })
    }),

    deleteIdeas: tool({
      description:
        'CRITICAL (requires confirmation + content-strategy skill). Permanently delete selected ideas from the identity.',
      inputSchema: z.object({
        ideaIds: z.array(z.string().uuid()).min(1).max(50)
      }),
      needsApproval: true,
      execute: async (input, { toolCallId }) =>
        runCriticalTool(runtime, 'deleteIdeas', toolCallId, input, async () => {
          const res = await deleteIdeasForIdentity(
            runtime.accountId,
            input.ideaIds
          )
          if (!res.success) {
            return { ok: false as const, code: 'TOOL_ERROR', error: res.error }
          }
          return { ok: true as const, deletedIds: res.deletedIds }
        })
    })
  }
}
