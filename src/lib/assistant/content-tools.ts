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
import type { ActionLog } from './actions'
import { choosePosts, decodeApprovalChoices } from './approval-choices'
import { CHAT_FILE_LIMITS } from './chat-files'
import {
  chooseChatFiles,
  ideasFromChatFiles,
  type ChatFileAccess
} from './file-ideas'
import { loadedSkill } from './skills'
import {
  ASSISTANT_SKILL_IDS,
  MAX_BATCH_POSTS,
  MAX_PICKED_IDEAS,
  type AssistantSkillId
} from './tool-registry'
import { localDateTime } from './when'

/**
 * Robin's tools for the content pipeline (the steps are in ./skills.ts).
 * Each calls the same service the app's pages call (src/lib/services), for
 * the identity the chat was opened for; no tool takes an identity id. The
 * skill gate and the action log are around every tool (./tool-guard.ts).
 *
 * - The work that takes minutes (an idea run, writing posts, rewriting a
 *   post) starts in the background once the reply is sent (`schedule`);
 *   tools the browser answers (pickIdeas, waitForPosts, waitForRevisions)
 *   show its progress as a card and hand back what the user picked, or the
 *   finished posts.
 * - writePosts writes only ideas the user picked on a pick card.
 * - approvePosts and publishPosts run only after the user approves them in
 *   the chat (toolApproval in ./agent.ts); the card shows the posts from the
 *   server, not from anything the model wrote, and the user can leave posts
 *   out of what runs (./approval-choices.ts), never add any.
 */

export interface ContentToolContext {
  actor: ActorContext
  /** The user's IANA time zone (checked by the route). */
  timezone: string
  /** Skills loaded so far: earlier in the chat, and by loadSkill in this reply. */
  loadedSkills: Set<AssistantSkillId>
  /** Ideas the user picked on a pick card in this chat. */
  pickedIdeaIds: ReadonlySet<string>
  /** Starts work once the reply has been sent (a run, drafting, a rewrite). */
  schedule: BackgroundScheduler
  /** Where a background rewrite records how it ended. */
  actions: ActionLog
  /** The reason the user gave with each approval answered in this turn, by call id. */
  approvalReasons: ReadonlyMap<string, string | undefined>
  /** The files attached in this chat; absent outside a chat. */
  chatFiles?: ChatFileAccess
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

/**
 * At most this many problems per post, each at most this long: what the
 * browser hands back for waitForPosts and waitForRevisions must fit their
 * outputSchema, or the server refuses the card's answer and the chat stops.
 */
const MAX_PROBLEMS = 30
const MAX_PROBLEM_CHARS = 500

/** What the app's checks still find wrong with a post: the blocking findings. */
export function problemsOf(findings: Finding[]): string[] {
  return findings
    .filter(f => f.severity === 'error' && !f.passed)
    .slice(0, MAX_PROBLEMS)
    .map(f =>
      f.message.length > MAX_PROBLEM_CHARS
        ? `${f.message.slice(0, MAX_PROBLEM_CHARS - 1)}…`
        : f.message
    )
}

/** The words for a failure the model can pass on; anything else is logged. */
function problemOf(toolName: string, err: unknown): string {
  const message = publicErrorMessage(err, PROBLEM_FALLBACK)
  if (message === PROBLEM_FALLBACK)
    console.error(`Robin's ${toolName} failed:`, err)
  return message
}

/**
 * A tool's work, with its failures as text for the model: a user-facing
 * error from a service ("Turn on X posts first", a spending limit) goes back
 * as it is; anything about the server's workings is logged instead.
 */
export function safely<I, O>(
  toolName: string,
  work: (input: I, call: { toolCallId: string }) => Promise<O>
): (input: I, call: { toolCallId: string }) => Promise<O | { error: string }> {
  return async (input, call) => {
    try {
      return await work(input, call)
    } catch (err) {
      return { error: problemOf(toolName, err) }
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

/** What the checks still find in a post, read again after a rewrite. */
async function revisionResult(actor: ActorContext, postId: string) {
  const post = await getPostDetailForActor(actor, postId)
  if (!post) throw new Error('Post not found.')
  return {
    postId,
    opening: post.hook.slice(0, 300),
    problems: problemsOf(post.lintFindings)
  }
}

/** The choices that came with this call's approval; null when they cannot be read. */
const choicesFor = (ctx: ContentToolContext, toolCallId: string) =>
  decodeApprovalChoices(ctx.approvalReasons.get(toolCallId))

const UNREADABLE_CHOICES =
  'The choices on the card could not be read, so nothing was done. Ask again.'

const uniquePosts = (ids: string[]) => new Set(ids).size === ids.length

export function contentTools(ctx: ContentToolContext): ToolSet {
  const { actor } = ctx
  const accountId = actor.accountId

  return {
    loadSkill: tool({
      description:
        'Load the steps for a task before starting it: create-posts, publish-posts or manage-websites. Once per chat; a loaded skill stays loaded.',
      inputSchema: z.object({ skill: z.enum(ASSISTANT_SKILL_IDS) }),
      execute: async ({ skill }) => {
        ctx.loadedSkills.add(skill)
        return loadedSkill(skill)
      }
    }),

    listGoals: tool({
      description:
        "List the identity's goals: what its posts are for. Runs use active goals.",
      inputSchema: z.object({}),
      execute: safely('listGoals', async () => ({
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
      execute: safely('listSkills', async () => ({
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
      execute: safely('listIdeas', async ({ status, runId }) => {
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
      execute: safely('listPosts', async ({ status, platform }) => ({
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
      execute: safely('getPost', async ({ postId }) => {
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
      execute: safely('startIdeaRun', async ({ goalIds, platform, skillIds }) => {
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

    ideasFromFile: tool({
      description:
        'Make ideas for posts from files the user attached in this chat (PDFs, images): it reads them and saves ideas whose facts are quoted from them. Takes up to a minute. Then call pickIdeas with the ideaIds it returns.',
      inputSchema: z.object({
        files: z
          .array(z.string().min(1).max(200))
          .min(1)
          .max(CHAT_FILE_LIMITS.perMessage)
          .optional()
          .describe(
            'The names of the attached files to use, exactly as attached. Leave out for the files on the newest message that has files.'
          ),
        count: z
          .number()
          .int()
          .min(1)
          .max(MAX_PICKED_IDEAS)
          .default(3)
          .describe('How many posts the user asked for; 3 if they did not say'),
        goalIds: z
          .array(uuid)
          .min(1)
          .max(5)
          .optional()
          .describe(
            'Only goals from listGoals that fit the request. Leave out when none fits or the user did not say: each idea then serves the goal it fits, or none.'
          ),
        platform: z
          .enum(PLATFORM_IDS)
          .optional()
          .describe('Only when the user names one platform'),
        request: z
          .string()
          .max(500)
          .default('')
          .describe(
            'What the user asked the posts to be about or do, in their words. Empty when they only asked for posts from the file.'
          ),
        skillIds: skillIdsInput
      }),
      execute: safely(
        'ideasFromFile',
        async ({ files, count, goalIds, platform, request, skillIds }) => {
          if (!ctx.chatFiles)
            return { error: 'Files can only be read in a chat.' }
          const chosen = chooseChatFiles(ctx.chatFiles, files)
          if ('error' in chosen) return chosen
          const result = await ideasFromChatFiles({
            actor,
            files: chosen,
            read: ctx.chatFiles.read,
            count,
            goalIds,
            platform,
            request,
            skills: await skillChoiceOf(accountId, skillIds)
          })
          if ('error' in result) return result
          const unchecked = result.ideas.some(i => i.unchecked > 0)
          return {
            ideaIds: result.ideas.map(i => i.ideaId),
            ideas: result.ideas,
            ...(result.dropped > 0
              ? {
                  dropped: `${result.dropped} more ${result.dropped === 1 ? 'idea was' : 'ideas were'} left out: their facts could not be found in the file.`
                }
              : {}),
            ...(unchecked
              ? {
                  unchecked:
                    'Some facts were read from an image or a scanned page, so they could not be checked against the file; the pick card marks them. Tell the user to check those figures.'
                }
              : {}),
            next: 'Call pickIdeas with these ideaIds.'
          }
        }
      )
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
      execute: safely('writePosts', async ({ ideaIds, formats, skillIds }) => {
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
        "Rewrite a post with the app's writer, saying what to change: the checks' problems, or the user's words. Runs in the background; call it for every post to rewrite, then waitForRevisions with their postIds. The post goes back to review.",
      inputSchema: z.object({
        postId: uuid,
        instruction: z.string().min(3).max(1000),
        skillIds: skillIdsInput
      }),
      execute: safely(
        'revisePost',
        async ({ postId, instruction, skillIds }, { toolCallId }) => {
          if (!(await getPostDetailForActor(actor, postId)))
            return { error: 'Post not found.' }
          const skills = await skillChoiceOf(accountId, skillIds)
          ctx.schedule(async () => {
            try {
              await regeneratePostForActor(
                actor,
                postId,
                instruction,
                'posts',
                skills
              )
              await ctx.actions.finish(toolCallId, {
                result: await revisionResult(actor, postId)
              })
            } catch (err) {
              await ctx.actions.finish(toolCallId, {
                error: problemOf('revisePost', err)
              })
            }
          })
          return {
            postId,
            status:
              'Rewriting in the background. Call waitForRevisions with the postIds.'
          }
        }
      )
    }),

    // Answered by the browser: a card follows the rewrites and returns the
    // posts with what the checks still find.
    waitForRevisions: tool({
      description:
        'Wait for the rewrites revisePost started, as a card showing their progress. Returns each post with the problems the checks still find, and any rewrite that failed.',
      inputSchema: z.object({
        postIds: z.array(uuid).min(1).max(MAX_BATCH_POSTS)
      }),
      outputSchema: z.object({
        posts: z
          .array(
            z.object({
              postId: uuid,
              opening: z.string().max(300),
              problems: z.array(z.string().max(500)).max(30)
            })
          )
          .max(MAX_BATCH_POSTS),
        failed: z
          .array(z.object({ postId: uuid, error: z.string().max(500) }))
          .max(MAX_BATCH_POSTS)
      })
    }),

    approvePosts: tool({
      description: `Ask the user to approve posts, on one card (at most ${MAX_BATCH_POSTS}). The app shows each post and what the checks found; the user approves, asks for a change or leaves out each one, and it runs only when they click. Returns the posts approved, the changes asked for, and the posts left out.`,
      inputSchema: z.object({
        postIds: z
          .array(uuid)
          .min(1)
          .max(MAX_BATCH_POSTS)
          .refine(uniquePosts, 'Give each post once')
      }),
      execute: safely('approvePosts', async ({ postIds }, { toolCallId }) => {
        const choices = choicesFor(ctx, toolCallId)
        if (!choices) return { error: UNREADABLE_CHOICES }
        const { run, skipped, changes } = choosePosts(postIds, choices)
        const approved: string[] = []
        const failed: Array<{ postId: string; error: string }> = []
        for (const postId of run) {
          try {
            await approveDraftForIdentity(accountId, postId)
            approved.push(postId)
          } catch (err) {
            failed.push({ postId, error: problemOf('approvePosts', err) })
          }
        }
        return {
          approved,
          changes,
          skipped,
          ...(failed.length > 0 ? { failed } : {})
        }
      })
    }),

    publishPosts: tool({
      description: `Publish approved posts now, or schedule them, through the identity's publishing service, on one card (at most ${MAX_BATCH_POSTS}). The app shows each post, the account it goes out on and its time, with Approve; the user can leave posts out, and it runs only when they click. Returns what happened to each post.`,
      inputSchema: z.object({
        posts: z
          .array(
            z.object({
              postId: uuid,
              when: z
                .string()
                .max(20)
                .describe(
                  '"now", or a date and time in the user\'s time zone as YYYY-MM-DDTHH:mm'
                )
            })
          )
          .min(1)
          .max(MAX_BATCH_POSTS)
          .refine(
            posts => uniquePosts(posts.map(p => p.postId)),
            'Give each post once'
          )
      }),
      execute: safely('publishPosts', async ({ posts }, { toolCallId }) => {
        const choices = choicesFor(ctx, toolCallId)
        if (!choices) return { error: UNREADABLE_CHOICES }
        const { run, skipped } = choosePosts(
          posts.map(p => p.postId),
          choices
        )
        const results = []
        for (const { postId, when } of posts) {
          if (!run.includes(postId)) continue
          results.push({ postId, ...(await publishOne(postId, when)) })
        }
        return { results, skipped }
      })
    })
  }

  /** One post published now, or scheduled at a time in the user's zone. */
  async function publishOne(postId: string, when: string) {
    if (when.trim().toLowerCase() === 'now') {
      return publishOutcome(
        await publishPostNowForActor(actor, postId, {
          timezone: ctx.timezone
        })
      )
    }
    const at = localDateTime(when, ctx.timezone)
    if (!at) return { error: 'Give the time as YYYY-MM-DDTHH:mm, or "now".' }
    return publishOutcome(
      await schedulePostForActor(actor, postId, at.toISOString(), {
        timezone: ctx.timezone
      })
    )
  }
}
