import 'server-only'

import { db } from '@/db'
import { runsTable } from '@/db/schema'
import { FORMAT_IDS, formatOf, FORMATS } from '@/lib/formats'
import { PLATFORM_IDS } from '@/lib/platforms'
import { postFullText } from '@/lib/post-text'
import { publicErrorMessage } from '@/lib/public-error'
import { ACTIVE_RUN_STATUSES } from '@/lib/run-status'
import type { ActorContext, BackgroundScheduler } from '@/lib/services/context'
import { listIdentityGoals } from '@/lib/services/goals'
import {
  approveManyIdeasForIdentity,
  listIdeasForIdentity,
  startDraftingForActor
} from '@/lib/services/ideas'
import {
  approveDraftForIdentity,
  getPostDetailForActor,
  listPostsSummaryForIdentity,
  regeneratePostForActor
} from '@/lib/services/posts'
import {
  publishPostNowForActor,
  schedulePostForActor,
  type PublishResult
} from '@/lib/services/publishing'
import { startRunForIdentity } from '@/lib/services/runs'
import { cleanSkillChoice } from '@/lib/skill-library'
import { listSkills } from '@/lib/skill-library/server'
import { tool, type ToolSet } from 'ai'
import { and, desc, eq, inArray } from 'drizzle-orm'
import { z } from 'zod'
import { RunInProgressError } from '~/jobs/run-guard'
import { ASSISTANT_SKILLS, skillOfTool } from './skills'
import {
  ASSISTANT_SKILL_IDS,
  MAX_PICKED_IDEAS,
  skillRefusal,
  type AssistantSkillId
} from './tool-names'
import { localDateTime } from './when'

/**
 * Robin's tools for the content pipeline (the steps are in ./skills.ts).
 * Each calls the same service the app's pages call (src/lib/services), for
 * the identity the chat was opened for; no tool takes an identity id.
 *
 * - The work that takes minutes (an idea run, writing posts) starts in the
 *   background once the reply is sent (`schedule`); two tools the browser
 *   answers (pickIdeas, waitForPosts) show its progress as a card and hand
 *   back what the user picked, or the finished posts.
 * - writePosts writes only ideas the user picked on a pick card.
 * - approvePost and publishPost run only after the user approves them in the
 *   chat (toolApproval in ./agent.ts); the card shows the post from the
 *   server, not from anything the model wrote.
 */

export interface ContentToolContext {
  actor: ActorContext
  /** The user's IANA time zone (checked by the route). */
  timezone: string
  /** Skills loaded so far: earlier in the chat, and by loadSkill in this reply. */
  loadedSkills: Set<AssistantSkillId>
  /** Ideas the user picked on a pick card in this chat. */
  pickedIdeaIds: ReadonlySet<string>
  /** Starts work once the reply has been sent (a run, drafting). */
  schedule: BackgroundScheduler
}

const uuid = z.string().uuid()
const formatId = z.enum(FORMAT_IDS)

/**
 * The skills a piece is written with, by id from listSkills. Left out, the
 * identity's "always on" skills (or, for revisePost, the post's own) apply.
 */
const skillIdsInput = z
  .array(uuid)
  .max(30)
  .optional()
  .describe(
    "Only when the user asks for particular skills: their skillIds from listSkills, used with the always-on ones. Leave out otherwise; the always-on skills apply."
  )

/**
 * A skillIds input as the services take it: undefined keeps the default;
 * otherwise the skills named, added to the identity's "always on" ones, so
 * asking for one skill never drops the rest.
 */
async function skillChoiceOf(accountId: string, ids: string[] | undefined) {
  if (ids === undefined) return undefined
  const always = (await listSkills(accountId))
    .filter(s => s.active && s.mode === 'always')
    .map(s => s.id)
  return cleanSkillChoice([...ids, ...always])
}

/** Where a skill's instructions are cut in listSkills: enough to recognise it. */
const SKILL_PREVIEW_CHARS = 200
const PROBLEM_FALLBACK = 'That did not work. Try again in a moment.'

const formatLabel = (id: string | null | undefined) =>
  FORMATS[formatOf(id)].label

type Finding = { severity: string; passed: boolean; message: string }

/** What the app's checks still find wrong with a post: the blocking findings. */
export function problemsOf(findings: Finding[]): string[] {
  return findings
    .filter(f => f.severity === 'error' && !f.passed)
    .map(f => f.message)
}

/**
 * A tool's work, refused until its skill is loaded. A user-facing error from
 * a service ("Turn on X posts first", a spending limit) goes back to the
 * model as text; anything about the server's workings is logged instead.
 */
export function gated<I, O>(
  loadedSkills: ReadonlySet<AssistantSkillId>,
  toolName: string,
  work: (input: I) => Promise<O>
): (input: I) => Promise<O | { error: string }> {
  const skill = skillOfTool(toolName)
  return async input => {
    if (skill && !loadedSkills.has(skill)) return skillRefusal(skill)
    try {
      return await work(input)
    } catch (err) {
      const message = publicErrorMessage(err, PROBLEM_FALLBACK)
      if (message === PROBLEM_FALLBACK)
        console.error(`Robin's ${toolName} failed:`, err)
      return { error: message }
    }
  }
}

async function activeRunId(accountId: string): Promise<string | null> {
  const [run] = await db
    .select({ id: runsTable.id })
    .from(runsTable)
    .where(
      and(
        eq(runsTable.accountId, accountId),
        inArray(runsTable.status, ACTIVE_RUN_STATUSES)
      )
    )
    .orderBy(desc(runsTable.createdAt))
    .limit(1)
  return run?.id ?? null
}

function publishOutcome(result: PublishResult) {
  if (!result.success) return { error: result.error }
  const p = result.publication
  return {
    status: p.status,
    platform: p.platform,
    scheduledAt: p.scheduledAt,
    publishedAt: p.publishedAt,
    postUrl: p.postUrl,
    ...(p.error ? { error: p.error } : {})
  }
}

export function contentTools(ctx: ContentToolContext): ToolSet {
  const { actor } = ctx
  const accountId = actor.accountId
  const gate = <I, O>(name: string, work: (input: I) => Promise<O>) =>
    gated(ctx.loadedSkills, name, work)

  return {
    loadSkill: tool({
      description:
        'Load the steps for a task before starting it: create-posts, publish-posts or manage-websites. Once per chat; a loaded skill stays loaded.',
      inputSchema: z.object({ skill: z.enum(ASSISTANT_SKILL_IDS) }),
      execute: async ({ skill }) => {
        ctx.loadedSkills.add(skill)
        return {
          skill,
          instructions: ASSISTANT_SKILLS[skill].instructions,
          tools: ASSISTANT_SKILLS[skill].tools
        }
      }
    }),

    listGoals: tool({
      description:
        "List the identity's goals: what its posts are for. Runs use active goals.",
      inputSchema: z.object({}),
      execute: gate('listGoals', async () => ({
        goals: (await listIdentityGoals(accountId)).map(g => ({
          goalId: g.id,
          title: g.title,
          objective: g.objective,
          callsToAction: g.ctas,
          platforms: g.platforms,
          active: g.isActive
        }))
      }))
    }),

    listSkills: tool({
      description:
        "List the identity's skills: its own rules for the AI, used when writing ideas, posts, carousels, video scripts, images or blogs. alwaysOn skills apply by themselves; the others only when passed as skillIds.",
      inputSchema: z.object({}),
      execute: gate('listSkills', async () => ({
        skills: (await listSkills(accountId))
          .filter(s => s.active)
          .map(s => ({
            skillId: s.id,
            name: s.name,
            description: s.description,
            alwaysOn: s.mode === 'always',
            usedFor: s.contentTypes,
            platforms: s.platforms.length > 0 ? s.platforms : 'all',
            preview:
              s.instructions.length > SKILL_PREVIEW_CHARS
                ? `${s.instructions.slice(0, SKILL_PREVIEW_CHARS).trimEnd()}…`
                : s.instructions
          }))
      }))
    }),

    listIdeas: tool({
      description:
        "List the identity's ideas, newest first: proposed (waiting for a decision), approved, drafted (has posts).",
      inputSchema: z.object({
        status: z
          .enum(['proposed', 'approved', 'drafted', 'all'])
          .default('all'),
        runId: uuid.optional()
      }),
      execute: gate('listIdeas', async ({ status, runId }) => {
        const { ideas } = await listIdeasForIdentity(accountId, {
          status,
          runId,
          limit: 15
        })
        return {
          ideas: ideas.map(i => ({
            ideaId: i.id,
            title: i.title,
            hook: i.hook,
            status: i.status,
            score: i.score,
            goals: i.goalTitles,
            runId: i.runId
          }))
        }
      })
    }),

    listPosts: tool({
      description:
        "List the identity's posts, newest first, with their status and how many problems the checks found.",
      inputSchema: z.object({
        status: z
          .enum(['awaiting_review', 'approved', 'rejected', 'all'])
          .default('all'),
        platform: z.enum(PLATFORM_IDS).optional()
      }),
      execute: gate('listPosts', async ({ status, platform }) => ({
        posts: (
          await listPostsSummaryForIdentity(accountId, {
            status,
            platform,
            limit: 15
          })
        ).map(p => ({
          postId: p.id,
          format: formatLabel(p.formatId),
          status: p.status,
          opening: p.hookPreview,
          problems: p.lintErrorCount,
          postedAt: p.postedAt
        }))
      }))
    }),

    getPost: tool({
      description:
        'Read one post: its text, status, the problems the checks found, and whether it is scheduled or published.',
      inputSchema: z.object({ postId: uuid }),
      execute: gate('getPost', async ({ postId }) => {
        const post = await getPostDetailForActor(actor, postId)
        if (!post) return { error: 'Post not found.' }
        return {
          postId: post.id,
          format: formatLabel(post.formatId),
          status: post.status,
          text: postFullText(post),
          hashtags: post.hashtags,
          firstComment: post.firstComment,
          problems: problemsOf(post.lintFindings),
          publication: post.latestPublication
            ? {
                status: post.latestPublication.status,
                scheduledAt: post.latestPublication.scheduledAt,
                postUrl: post.latestPublication.postUrl
              }
            : null
        }
      })
    }),

    startIdeaRun: tool({
      description:
        'Start an idea run: research and idea writing for the chosen goals, in the background for a few minutes. Then call pickIdeas with its runId.',
      inputSchema: z.object({
        goalIds: z.array(uuid).min(1).max(5),
        platform: z
          .enum(PLATFORM_IDS)
          .optional()
          .describe('Only when the user names one platform'),
        skillIds: skillIdsInput
      }),
      execute: gate('startIdeaRun', async ({ goalIds, platform, skillIds }) => {
        try {
          const run = await startRunForIdentity(
            { accountId },
            goalIds,
            platform ?? null,
            ctx.schedule,
            await skillChoiceOf(accountId, skillIds)
          )
          return {
            runId: run.id,
            status: 'Started. The pick card shows its progress.'
          }
        } catch (err) {
          if (!(err instanceof RunInProgressError)) throw err
          const running = await activeRunId(accountId)
          return {
            error: `${err.message}${running ? ' Call pickIdeas with activeRunId to offer its ideas when it finishes.' : ''}`,
            ...(running ? { activeRunId: running } : {})
          }
        }
      })
    }),

    // Answered by the browser: a card waits for the run, then the user
    // ticks the ideas and formats to write.
    pickIdeas: tool({
      description:
        'Show the user ideas to pick from, as a card in the chat; they tick the ideas to write and the formats. Give runId (the card waits for the run to finish) or ideaIds (existing ideas). Returns what they picked. Never pick for them.',
      inputSchema: z
        .object({
          runId: uuid.optional(),
          ideaIds: z.array(uuid).min(1).max(12).optional(),
          count: z
            .number()
            .int()
            .min(1)
            .max(MAX_PICKED_IDEAS)
            .optional()
            .describe('How many posts the user asked for'),
          formats: z
            .array(formatId)
            .max(6)
            .optional()
            .describe('The post formats the user asked for')
        })
        .refine(
          v => Boolean(v.runId) !== Boolean(v.ideaIds),
          'Give a runId or ideaIds, not both'
        ),
      outputSchema: z.union([
        z.object({
          ideaIds: z.array(uuid).max(MAX_PICKED_IDEAS),
          formats: z.array(formatId).max(6)
        }),
        z.object({ error: z.string().max(500) })
      ])
    }),

    writePosts: tool({
      description:
        'Write posts for the ideas the user picked on the pick card, in the formats they picked. Runs in the background; then call waitForPosts.',
      inputSchema: z.object({
        ideaIds: z.array(uuid).min(1).max(MAX_PICKED_IDEAS),
        formats: z.array(formatId).min(1).max(6),
        skillIds: skillIdsInput
      }),
      execute: gate('writePosts', async ({ ideaIds, formats, skillIds }) => {
        if (ideaIds.some(id => !ctx.pickedIdeaIds.has(id))) {
          return {
            error:
              'Posts are written only for ideas the user picked on a pick card. Call pickIdeas first.'
          }
        }
        // Proposed ideas become approved, as on the run's page; drafted
        // ones (a new format for an idea with posts) are left as they are.
        await approveManyIdeasForIdentity(accountId, ideaIds)
        const result = await startDraftingForActor(
          actor,
          {
            ideaIds,
            formats,
            // Absent: each idea keeps its own skills (its run's).
            ...(skillIds !== undefined && {
              skillIds: await skillChoiceOf(accountId, skillIds)
            }),
            strictAccountScope: true
          },
          ctx.schedule
        )
        if (!result.success) return { error: result.error }
        return {
          writing: result.queuedIds,
          ...(result.note ? { note: result.note } : {})
        }
      })
    }),

    // Answered by the browser: a card follows the writing and returns the
    // posts with what the checks found.
    waitForPosts: tool({
      description:
        'Wait for the posts writePosts started, as a card showing their progress. Returns each post with the problems the checks found, and any idea that could not be written.',
      inputSchema: z.object({
        ideaIds: z.array(uuid).min(1).max(MAX_PICKED_IDEAS)
      }),
      outputSchema: z.object({
        posts: z
          .array(
            z.object({
              postId: uuid,
              ideaId: uuid,
              format: z.string().max(60),
              opening: z.string().max(300),
              problems: z.array(z.string().max(500)).max(30)
            })
          )
          .max(40),
        failed: z
          .array(z.object({ ideaId: uuid, error: z.string().max(500) }))
          .max(MAX_PICKED_IDEAS)
      })
    }),

    revisePost: tool({
      description:
        "Rewrite a post with the app's writer, saying what to change: the checks' problems, or the user's words. The checks run again; returns the problems left. The post goes back to review.",
      inputSchema: z.object({
        postId: uuid,
        instruction: z.string().min(3).max(1000),
        skillIds: skillIdsInput
      }),
      execute: gate('revisePost', async ({ postId, instruction, skillIds }) => {
        await regeneratePostForActor(
          actor,
          postId,
          instruction,
          'posts',
          await skillChoiceOf(accountId, skillIds)
        )
        const post = await getPostDetailForActor(actor, postId)
        if (!post) return { error: 'Post not found.' }
        return {
          postId,
          opening: post.hook.slice(0, 300),
          problems: problemsOf(post.lintFindings)
        }
      })
    }),

    approvePost: tool({
      description:
        'Ask the user to approve a post. The app shows them the post and what the checks found, with Approve and Change it; it runs only if they approve. Declined with a reason: they want that changed.',
      inputSchema: z.object({ postId: uuid }),
      execute: gate('approvePost', async ({ postId }) => {
        await approveDraftForIdentity(accountId, postId)
        return { postId, status: 'approved' }
      })
    }),

    publishPost: tool({
      description:
        'Publish an approved post now, or schedule it, through Buffer. The app shows the user the post, the account it goes out on and the time, with Approve; it runs only if they approve.',
      inputSchema: z.object({
        postId: uuid,
        when: z
          .string()
          .max(20)
          .describe(
            '"now", or a date and time in the user\'s time zone as YYYY-MM-DDTHH:mm'
          )
      }),
      execute: gate('publishPost', async ({ postId, when }) => {
        if (when.trim().toLowerCase() === 'now') {
          return publishOutcome(
            await publishPostNowForActor(actor, postId, {
              timezone: ctx.timezone
            })
          )
        }
        const at = localDateTime(when, ctx.timezone)
        if (!at)
          return { error: 'Give the time as YYYY-MM-DDTHH:mm, or "now".' }
        return publishOutcome(
          await schedulePostForActor(actor, postId, at.toISOString(), {
            timezone: ctx.timezone
          })
        )
      })
    })
  }
}
