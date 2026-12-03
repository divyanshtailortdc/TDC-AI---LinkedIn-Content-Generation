import 'server-only'

import { FORMAT_IDS, type FormatId } from '@/lib/formats'
import { startDraftingForActor } from '@/lib/services/ideas'
import {
  addPostVersionForActor,
  approveDraftForIdentity,
  getPostDetailForActor,
  regeneratePostForActor,
  regeneratePostMediaForActor,
  updateDraftForIdentity
} from '@/lib/services/posts'
import { tool } from 'ai'
import { z } from 'zod'
import { checkSkillGate, shouldApproveStartDrafting } from './catalog'
import {
  consumeVerifiedApproval,
  markApprovalExecutionError
} from '../approvals'
import { formatToolError, runCriticalTool, runGatedTool, type AgentToolRuntime } from './shared'

const FormatEnum = z.enum(FORMAT_IDS as unknown as [FormatId, ...FormatId[]])

export function buildWritingTools(runtime: AgentToolRuntime) {
  const actor = { userId: runtime.userId, accountId: runtime.accountId }

  return {
    startDrafting: tool({
      description:
        'Requires post-writing skill. Queue background AI post drafting + deterministic linting + optional media for approved ideas. Requests confirmation if >3 ideas or video formats.',
      inputSchema: z.object({
        ideaIds: z.array(z.string().uuid()).min(1).max(20),
        runId: z.string().uuid().optional(),
        formats: z.array(FormatEnum).optional(),
        imageFormats: z.array(FormatEnum).optional(),
        carouselFormats: z.array(FormatEnum).optional()
      }),
      needsApproval: async input => shouldApproveStartDrafting(input),
      execute: async (input, { toolCallId }) => {
        const gate = checkSkillGate('startDrafting', runtime.loadedSkills)
        if (gate) return gate

        const needsConfirm = shouldApproveStartDrafting(input)
        if (needsConfirm) {
          const approval = await consumeVerifiedApproval(
            {
              threadId: runtime.threadId,
              userId: runtime.userId,
              accountId: runtime.accountId,
              toolCallId,
              toolName: 'startDrafting',
              input
            },
            runtime.db
          )
          if (!approval.ok) {
            return {
              ok: false as const,
              code: approval.code,
              error: approval.message
            }
          }
        }

        try {
          const res = await startDraftingForActor(
            actor,
            {
              ...input,
              strictAccountScope: true
            },
            runtime.schedule
          )
          if (!res.success) {
            return { ok: false as const, code: 'TOOL_ERROR', error: res.error }
          }
          return {
            ok: true as const,
            queuedIds: res.queuedIds,
            postsBefore: res.postsBefore,
            note: res.note
          }
        } catch (err) {
          const message = formatToolError(err)
          if (needsConfirm) {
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
          }
          return { ok: false as const, code: 'TOOL_ERROR', error: message }
        }
      }
    }),

    updatePostText: tool({
      description:
        'Requires post-writing skill. Directly edit post copy (hook, body, firstComment, caption, or title), save a revision, and re-run the deterministic linter ($0 AI cost).',
      inputSchema: z.object({
        draftId: z.string().uuid(),
        hook: z.string().max(1500).optional(),
        body: z.string().max(8000).optional(),
        firstComment: z.string().max(2000).optional(),
        caption: z.string().max(4000).optional(),
        title: z.string().max(300).optional()
      }),
      execute: async ({ draftId, ...payload }) =>
        runGatedTool(runtime, 'updatePostText', async () => {
          const res = await updateDraftForIdentity(
            runtime.accountId,
            draftId,
            payload
          )
          return {
            ok: true as const,
            draftId,
            ...res
          }
        })
    }),

    regeneratePost: tool({
      description:
        'Requires post-writing skill. Regenerate an unposted draft using the existing drafting + linting pipeline and optional rewrite instruction.',
      inputSchema: z.object({
        draftId: z.string().uuid(),
        instruction: z.string().max(1000).optional()
      }),
      execute: async ({ draftId, instruction }) =>
        runGatedTool(runtime, 'regeneratePost', async () => {
          await regeneratePostForActor(actor, draftId, instruction, 'agent')
          const post = await getPostDetailForActor(actor, draftId)
          return {
            ok: true as const,
            draftId,
            post
          }
        })
    }),

    regeneratePostMedia: tool({
      description:
        'Requires post-writing skill. Generate or regenerate the post image (AI or stock) or carousel slides.',
      inputSchema: z.object({
        draftId: z.string().uuid(),
        kind: z.enum(['image', 'carousel']).default('image'),
        mode: z.enum(['ai_generated', 'stock']).optional(),
        customPrompt: z.string().max(1000).optional(),
        rejectionReason: z.string().max(500).optional()
      }),
      execute: async ({ draftId, kind, mode, customPrompt, rejectionReason }) =>
        runGatedTool(runtime, 'regeneratePostMedia', async () => {
          const media = await regeneratePostMediaForActor(
            actor,
            draftId,
            { kind, mode, customPrompt, rejectionReason },
            'agent'
          )
          return {
            ok: true as const,
            draftId,
            media
          }
        })
    }),

    addPlatformVersion: tool({
      description:
        'Requires platform-rules skill. Derive a sibling platform format version from the same underlying idea while preserving grounded facts.',
      inputSchema: z.object({
        draftId: z.string().uuid(),
        formatId: FormatEnum,
        withImage: z.boolean().optional()
      }),
      execute: async ({ draftId, formatId, withImage }) =>
        runGatedTool(runtime, 'addPlatformVersion', async () => {
          const created = await addPostVersionForActor(
            actor,
            draftId,
            formatId,
            withImage,
            'agent'
          )
          const post = await getPostDetailForActor(actor, created.draftId)
          return {
            ok: true as const,
            draftId: created.draftId,
            post
          }
        })
    }),

    approvePost: tool({
      description:
        'CRITICAL (requires confirmation + platform-rules skill). Mark a reviewed post as approved so it can be scheduled or published. Rejects X posts > 280 chars.',
      inputSchema: z.object({
        draftId: z.string().uuid()
      }),
      needsApproval: true,
      execute: async (input, { toolCallId }) =>
        runCriticalTool(runtime, 'approvePost', toolCallId, input, async () => {
          const res = await approveDraftForIdentity(
            runtime.accountId,
            input.draftId
          )
          return {
            ok: true as const,
            approved: res
          }
        })
    })
  }
}
