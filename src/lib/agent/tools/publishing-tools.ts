import 'server-only'

import { deleteDraftForActor } from '@/lib/services/posts'
import {
  cancelPublicationForActor,
  publishPostNowForActor,
  schedulePostForActor
} from '@/lib/services/publishing'
import { planPostForIdentity } from '@/lib/services/schedule'
import { tool } from 'ai'
import { z } from 'zod'
import { runCriticalTool, runGatedTool, type AgentToolRuntime } from './shared'

export function buildPublishingTools(runtime: AgentToolRuntime) {
  const actor = { userId: runtime.userId, accountId: runtime.accountId }

  return {
    planPostSchedule: tool({
      description:
        'Requires publishing skill. Assign or clear the content calendar planned date (YYYY-MM-DD or null). Does not publish immediately unless platform auto-publish is active.',
      inputSchema: z.object({
        draftId: z.string().uuid(),
        day: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .nullable()
      }),
      execute: async ({ draftId, day }) =>
        runGatedTool(runtime, 'planPostSchedule', async () => {
          const planned = await planPostForIdentity(runtime.accountId, draftId, day)
          return {
            ok: true as const,
            draftId: planned.id,
            plannedFor: planned.plannedFor
          }
        })
    }),

    publishOrSchedulePost: tool({
      description:
        'CRITICAL (requires confirmation + publishing skill). Publish an approved post right now or schedule it at an exact ISO timestamp via Buffer.',
      inputSchema: z.object({
        draftId: z.string().uuid(),
        mode: z.enum(['now', 'schedule']),
        at: z
          .string()
          .optional()
          .describe('Required ISO 8601 datetime string when mode is "schedule".'),
        timezone: z.string().max(64).optional(),
        confirmedNotPublished: z
          .boolean()
          .optional()
          .describe('Only true if user explicitly verified a previous unknown_outcome did not post.')
      }),
      needsApproval: true,
      execute: async (input, { toolCallId }) =>
        runCriticalTool(
          runtime,
          'publishOrSchedulePost',
          toolCallId,
          input,
          async () => {
            if (input.mode === 'schedule') {
              if (!input.at) {
                return {
                  ok: false as const,
                  code: 'VALIDATION_ERROR',
                  error: 'Provide an ISO datetime in `at` when mode is "schedule".'
                }
              }
              const res = await schedulePostForActor(actor, input.draftId, input.at, {
                timezone: input.timezone,
                confirmedNotPublished: input.confirmedNotPublished
              })
              if (!res.success) {
                return { ok: false as const, code: 'TOOL_ERROR', error: res.error }
              }
              return { ok: true as const, mode: 'schedule' as const, publication: res.publication }
            }

            const res = await publishPostNowForActor(actor, input.draftId, {
              timezone: input.timezone,
              confirmedNotPublished: input.confirmedNotPublished
            })
            if (!res.success) {
              return { ok: false as const, code: 'TOOL_ERROR', error: res.error }
            }
            return { ok: true as const, mode: 'now' as const, publication: res.publication }
          }
        )
    }),

    cancelPublication: tool({
      description:
        'CRITICAL (requires confirmation + publishing skill). Cancel a pending or queued Buffer publication before it publishes.',
      inputSchema: z.object({
        publicationId: z.string().uuid()
      }),
      needsApproval: true,
      execute: async (input, { toolCallId }) =>
        runCriticalTool(
          runtime,
          'cancelPublication',
          toolCallId,
          input,
          async () => {
            const res = await cancelPublicationForActor(
              actor,
              input.publicationId
            )
            if (!res.success) {
              return { ok: false as const, code: 'TOOL_ERROR', error: res.error }
            }
            return { ok: true as const, publication: res.publication }
          }
        )
    }),

    deletePost: tool({
      description:
        'CRITICAL (requires confirmation + publishing skill). Delete a post draft (and optionally delete the live post from its social platform when supported).',
      inputSchema: z.object({
        draftId: z.string().uuid(),
        alsoFromPlatform: z.boolean().optional().default(false)
      }),
      needsApproval: true,
      execute: async (input, { toolCallId }) =>
        runCriticalTool(runtime, 'deletePost', toolCallId, input, async () => {
          const res = await deleteDraftForActor(actor, input.draftId, {
            alsoFromPlatform: input.alsoFromPlatform
          })
          return {
            ok: true as const,
            draftId: input.draftId,
            deletedFromPlatform: res.deletedFromPlatform
          }
        })
    })
  }
}
