import 'server-only'

import { db } from '@/db'
import { schedulesTable } from '@/db/schema'
import { getCurrentConnections } from '@/lib/publishing/current-connection'
import { listIdentityGoals } from '@/lib/services/goals'
import { listIdeasForIdentity } from '@/lib/services/ideas'
import { listKnowledgeDocumentsForIdentity } from '@/lib/services/knowledge'
import {
  countPostsByStatusForIdentity,
  getPostDetailForActor,
  listPostsSummaryForIdentity
} from '@/lib/services/posts'
import { getRunStatusForUser } from '@/lib/services/runs'
import { tool } from 'ai'
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { AGENT_WORKFLOW_SKILL_SLUGS } from '../constants'
import { buildAgentIdentityContext } from '../context'
import { searchIdentityKnowledgeBase } from '../rag'
import { getAgentSkill } from '../skills'
import { runGatedTool, type AgentToolRuntime } from './shared'

export function buildReadTools(runtime: AgentToolRuntime) {
  const actor = { userId: runtime.userId, accountId: runtime.accountId }

  return {
    loadSkill: tool({
      description:
        'Load an agent workflow playbook before calling its gated tools (content-strategy, post-writing, platform-rules, or publishing).',
      inputSchema: z.object({
        slug: z.enum(AGENT_WORKFLOW_SKILL_SLUGS)
      }),
      execute: async ({ slug }) => {
        runtime.loadedSkills.add(slug)
        runtime.onSkillLoaded(slug)
        const skill = getAgentSkill(slug)
        return {
          ok: true as const,
          slug: skill.slug,
          name: skill.name,
          unlocks: [...skill.enablesTools],
          instructions: skill.instructions
        }
      }
    }),

    getIdentityOverview: tool({
      description:
        'Fetch fresh brand identity settings, voice rules, active goals, enabled formats, post counts by status, publishing connections, and AI budget usage.',
      inputSchema: z.object({}),
      execute: async () =>
        runGatedTool(runtime, 'getIdentityOverview', async () => {
          const [snapshot, postCounts] = await Promise.all([
            buildAgentIdentityContext(runtime.accountId, runtime.userId),
            countPostsByStatusForIdentity(runtime.accountId)
          ])
          return {
            ok: true as const,
            identity: snapshot,
            postCounts
          }
        })
    }),

    searchKnowledgeBase: tool({
      description:
        'Hybrid semantic + keyword search over this identity knowledge base chunks and verified claims. Call only when concrete proof, stats, or quotes are needed.',
      inputSchema: z.object({
        query: z.string().min(2).max(400),
        limit: z.number().int().min(1).max(10).optional()
      }),
      execute: async ({ query, limit }) =>
        runGatedTool(runtime, 'searchKnowledgeBase', async () => {
          const result = await searchIdentityKnowledgeBase(
            runtime.accountId,
            query,
            { limit }
          )
          return {
            ok: true as const,
            ...result
          }
        })
    }),

    listKnowledgeDocuments: tool({
      description:
        'List titles, summaries, topics, and claim counts of documents saved in the current identity knowledge base.',
      inputSchema: z.object({
        limit: z.number().int().min(1).max(50).optional()
      }),
      execute: async ({ limit }) =>
        runGatedTool(runtime, 'listKnowledgeDocuments', async () => {
          const documents = await listKnowledgeDocumentsForIdentity(
            runtime.accountId,
            limit ?? 25
          )
          return {
            ok: true as const,
            documents
          }
        })
    }),

    listGoals: tool({
      description:
        'List strategic goals configured for the active identity, optionally filtered to active goals only.',
      inputSchema: z.object({
        activeOnly: z.boolean().optional()
      }),
      execute: async ({ activeOnly }) =>
        runGatedTool(runtime, 'listGoals', async () => {
          const goals = await listIdentityGoals(runtime.accountId, {
            activeOnly
          })
          return {
            ok: true as const,
            goals
          }
        })
    }),

    listIdeas: tool({
      description:
        'List curated/proposed ideas for this identity with scores, hooks, and target formats.',
      inputSchema: z.object({
        status: z
          .enum(['all', 'proposed', 'approved', 'drafting', 'drafted', 'rejected'])
          .optional(),
        runId: z.string().uuid().optional(),
        goalId: z.string().uuid().optional(),
        limit: z.number().int().min(1).max(30).optional()
      }),
      execute: async filters =>
        runGatedTool(runtime, 'listIdeas', async () => {
          const ideas = await listIdeasForIdentity(runtime.accountId, filters)
          return {
            ok: true as const,
            ideas
          }
        })
    }),

    listPosts: tool({
      description:
        'List post drafts and approved/published posts for this identity with hook previews, char counts, lint error counts, and calendar dates.',
      inputSchema: z.object({
        status: z
          .enum([
            'all',
            'drafting',
            'awaiting_review',
            'approved',
            'rejected'
          ])
          .optional(),
        platform: z.string().optional(),
        plannedFor: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional(),
        ideaId: z.string().uuid().optional(),
        includeHidden: z.boolean().optional(),
        limit: z.number().int().min(1).max(30).optional()
      }),
      execute: async filters =>
        runGatedTool(runtime, 'listPosts', async () => {
          const [posts, statusCounts] = await Promise.all([
            listPostsSummaryForIdentity(runtime.accountId, filters),
            countPostsByStatusForIdentity(runtime.accountId)
          ])
          return {
            ok: true as const,
            posts,
            statusCounts
          }
        })
    }),

    getPostDetail: tool({
      description:
        'Inspect full post copy, first comment, hashtags, payload slides/thread items, lint findings, media/carousel status, and latest Buffer publication state.',
      inputSchema: z.object({
        draftId: z.string().uuid()
      }),
      execute: async ({ draftId }) =>
        runGatedTool(runtime, 'getPostDetail', async () => {
          const post = await getPostDetailForActor(actor, draftId)
          if (!post) {
            return {
              ok: false as const,
              code: 'NOT_FOUND',
              error: 'Post draft not found for the active identity.'
            }
          }
          return {
            ok: true as const,
            post
          }
        })
    }),

    getRunStatus: tool({
      description:
        'Check progress, step status, and generated ideas of a specific ideation run.',
      inputSchema: z.object({
        runId: z.string().uuid()
      }),
      execute: async ({ runId }) =>
        runGatedTool(runtime, 'getRunStatus', async () => {
          const details = await getRunStatusForUser(runtime.userId, runId, {
            accountId: runtime.accountId
          })
          if (!details || !details.run) {
            return {
              ok: false as const,
              code: 'NOT_FOUND',
              error: 'Run not found for the active identity.'
            }
          }
          return {
            ok: true as const,
            run: {
              id: details.run.id,
              status: details.run.status,
              channel: details.run.channel,
              currentStep: details.run.currentStep,
              totalSteps: details.run.totalSteps,
              ideasCount: details.ideas.length,
              error: details.run.error,
              createdAt: details.run.createdAt.toISOString(),
              updatedAt: details.run.updatedAt.toISOString()
            },
            steps: details.steps.map(s => ({
              stage: s.stage,
              status: s.status,
              durationMs: s.durationMs,
              error: s.error
            })),
            ideas: details.ideas.slice(0, 20).map(i => ({
              id: i.id,
              title: i.title,
              hook: i.hook,
              status: i.status,
              score: i.score,
              goalFitScore: i.goalFitScore,
              formatFit: i.formatFit
            }))
          }
        })
    }),

    getCalendarOverview: tool({
      description:
        'Read the identity posting schedule cadence, currently planned/approved calendar items, and connected social channels (without tokens).',
      inputSchema: z.object({
        limit: z.number().int().min(1).max(30).optional()
      }),
      execute: async ({ limit }) =>
        runGatedTool(runtime, 'getCalendarOverview', async () => {
          const [schedule, posts, connections] = await Promise.all([
            db.query.schedulesTable.findFirst({
              where: eq(schedulesTable.accountId, runtime.accountId),
              columns: {
                enabled: true,
                daysOfWeek: true,
                timeOfDay: true,
                timezone: true,
                lastRunAt: true,
                lastError: true
              }
            }),
            listPostsSummaryForIdentity(runtime.accountId, {
              limit: limit ?? 20
            }),
            getCurrentConnections(runtime.accountId)
          ])
          return {
            ok: true as const,
            schedule: schedule
              ? {
                  ...schedule,
                  lastRunAt: schedule.lastRunAt?.toISOString() ?? null
                }
              : null,
            plannedPosts: posts.filter(p => Boolean(p.plannedFor || p.postedAt)),
            connections
          }
        })
    })
  }
}
