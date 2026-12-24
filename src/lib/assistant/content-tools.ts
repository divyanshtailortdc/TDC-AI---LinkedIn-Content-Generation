import 'server-only'

import { db } from '@/db'
import { ideasTable, postDraftsTable } from '@/db/schema'
import {
  CREATABLE_PLATFORMS,
  FORMAT_IDS,
  formatOf,
  FORMATS,
  goalServes,
  isFormatId,
  PLATFORMS,
  type PlatformId
} from '@/lib/formats'
import { PLATFORM_IDS } from '@/lib/platforms'
import { postFullText } from '@/lib/post-text'
import { publicErrorMessage } from '@/lib/public-error'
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
import { listSkills, withOwnSkills } from '@/lib/skill-library/server'
import { tool, type ToolSet } from 'ai'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { modelIdSchema } from '@/lib/ids'
import { RunInProgressError } from '~/jobs/run-guard'
import type { ActionLog } from './actions'
import {
  choosePosts,
  chosenTime,
  decodeApprovalChoices,
  decodeRewriteChoice,
  decodeRunChoices
} from './approval-choices'
import { CHAT_FILE_LIMITS } from './chat-files'
import {
  chooseChatFiles,
  ideasFromChatFiles,
  type ChatFileAccess
} from './file-ideas'
import {
  activeRunId,
  ideaProblems,
  refusalOf,
  rewriteProblems,
  writeProblems
} from './readiness'
import type { RewriteApprovals } from './rewrite-approvals'
import { loadedSkill } from './skills'
import {
  ASSISTANT_SKILL_IDS,
  MAX_BATCH_POSTS,
  MAX_PICKED_IDEAS,
  type AssistantSkillId
} from './tool-registry'
import { localDateTime } from './when'

/**
 * Kavi's tools for the content pipeline (the steps are in ./skills.ts).
 * Each calls the same service the app's pages call (src/lib/services), for
 * the identity the chat was opened for; no tool takes an identity id. The
 * skill gate and the action log are around every tool (./tool-guard.ts).
 *
 * - The work that takes minutes (an idea run, writing posts, rewriting a
 *   post) starts in the background once the reply is sent (`schedule`);
 *   tools the browser answers (pickIdeas, waitForPosts, waitForRevisions)
 *   show its progress as a card and hand back what the user picked, or the
 *   finished posts.
 * - Kavi suggests; the user picks. startIdeaRun and ideasFromFile run only
 *   after the user approves them on the find-ideas card, with the goals,
 *   platforms and skills ticked there, not the ones Kavi suggested. No skill
 *   is added to those ticked but the ones a ticked goal adds itself.
 * - writePosts writes only a pick the user made on a pick card: those ideas,
 *   in those formats, with the ideas' own skills and any ticked there (read
 *   back from the action log).
 * - revisePost runs only after the user approves it: on its own card, or on
 *   an earlier one (Fix these, Change it; ./rewrite-approvals.ts), and then
 *   with what the user approved, not with Kavi's words.
 * - approvePosts and publishPosts run only after the user approves them in
 *   the chat (toolApproval in ./agent.ts); the card shows the posts from the
 *   server, not from anything the model wrote, and the user can leave posts
 *   out of what runs or change their times (./approval-choices.ts), never
 *   add any.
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
  /** Rewrites the user already said yes to on a card this turn. */
  rewrites?: RewriteApprovals
}

const uuid = modelIdSchema()
const formatId = z.enum(FORMAT_IDS)

/** Skills to mark on the find-ideas card, by id from listSkills. */
const skillIdsInput = z
  .array(uuid)
  .max(30)
  .optional()
  .describe(
    'Only when the user asks for particular skills: their skillIds from listSkills, suggested on the card. Leave out otherwise: the card lists every skill for the user to tick, and only those ticked are used.'
  )

/** Platforms to mark on the find-ideas card. */
const platformsInput = z
  .array(z.enum(PLATFORM_IDS))
  .max(PLATFORM_IDS.length)
  .optional()
  .describe(
    'Only the platforms the user names, suggested on the card. The user ticks the platforms to use.'
  )

/**
 * The skills a rewrite uses when the user asked for some: those, added to
 * the ones the post's idea already has, so asking for one never drops the
 * rest. Undefined keeps the post's own.
 */
async function rewriteSkills(
  accountId: string,
  postId: string,
  ids: string[] | undefined
) {
  if (ids === undefined) return undefined
  const [idea] = await db
    .select({ skillIds: ideasTable.skillIds })
    .from(postDraftsTable)
    .innerJoin(ideasTable, eq(ideasTable.id, postDraftsTable.ideaId))
    .where(
      and(
        eq(postDraftsTable.id, postId),
        eq(postDraftsTable.accountId, accountId)
      )
    )
    .limit(1)
  return withOwnSkills(accountId, ids, idea?.skillIds)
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
    console.error(`Kavi's ${toolName} failed:`, err)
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

/** What the model does when a file gave no ideas: offer, not apologise. */
const NO_IDEAS_NEXT =
  'Not an error. Do not call pickIdeas. Say in one sentence why no ideas came out, then offer what to try: another file, or what the posts should be about.'

const uniquePosts = (ids: string[]) => new Set(ids).size === ids.length

/**
 * The goals the user ticked that are this identity's active goals and meant
 * for at least one of the platforms ticked.
 */
async function ownActiveGoals(
  accountId: string,
  ids: string[],
  platforms: PlatformId[]
) {
  if (ids.length === 0) return []
  const active = new Set(
    (await listIdentityGoals(accountId))
      .filter(g => g.isActive && platforms.some(p => goalServes(g, p)))
      .map(g => g.id)
  )
  return [...new Set(ids)].filter(id => active.has(id))
}

/** The rewriter's limit on an instruction (regeneratePostForActor). */
const MAX_INSTRUCTION_CHARS = 1000

/** "Fix these problems", from what the checks find now, not from Kavi. */
export function fixInstruction(problems: string[]): string {
  const said = `Fix these problems: ${problems.map(p => `"${p}"`).join('; ')}`
  return said.length > MAX_INSTRUCTION_CHARS
    ? `${said.slice(0, MAX_INSTRUCTION_CHARS - 1)}…`
    : said
}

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
        'Start an idea run: research and idea writing, in the background for a few minutes. The app first shows the user a card with their goals, every platform and their skills, with yours marked as suggestions; they tick what to use (one platform or several), and it starts only when they click. Then call pickIdeas with its runId.',
      inputSchema: z.object({
        goalIds: z
          .array(uuid)
          .max(5)
          .optional()
          .describe(
            'Goals from listGoals that fit the request, suggested on the card. The user ticks the goals to use.'
          ),
        platforms: platformsInput,
        skillIds: skillIdsInput
      }),
      execute: safely('startIdeaRun', async (_input, { toolCallId }) => {
        // What the user ticked on the card, not what Kavi suggested.
        const choices = decodeRunChoices(ctx.approvalReasons.get(toolCallId))
        if (!choices) return { error: UNREADABLE_CHOICES }
        const goalIds = await ownActiveGoals(
          accountId,
          choices.goalIds,
          choices.platforms
        )
        if (goalIds.length === 0)
          return {
            error:
              'None of the goals ticked is an active goal for the platforms ticked, so no run was started.'
          }
        const running = await activeRunId(accountId)
        const refused = refusalOf(await ideaProblems(actor, 'run'))
        if (refused)
          return {
            error: `${refused}${running ? ' Call pickIdeas with activeRunId to offer its ideas when it finishes.' : ''}`,
            ...(running ? { activeRunId: running } : {})
          }
        try {
          const run = await startRunForIdentity(
            { accountId },
            goalIds,
            choices.platforms,
            ctx.schedule,
            cleanSkillChoice(choices.skillIds)
          )
          return {
            runId: run.id,
            goalIds,
            platforms: choices.platforms.map(p => PLATFORMS[p].label),
            status:
              'Started with what the user ticked. The pick card shows its progress.'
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
        'Make ideas for posts from files the user attached in this chat (PDFs, images): it reads them and saves ideas whose facts are quoted from them. The app first shows the user a card with the files, their goals, every platform and their skills (yours marked as suggestions) and how many ideas; it reads only when they click, with what they ticked. Takes up to a minute. Then call pickIdeas with the ideaIds it returns: the pick card shows each idea\'s facts.',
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
            'Goals from listGoals that fit the request, suggested on the card. Leave out when none fits. The user ticks the goals, or none.'
          ),
        platforms: platformsInput,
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
        async ({ files, count, request }, { toolCallId }) => {
          // What the user ticked on the card, not what Kavi suggested.
          const choices = decodeRunChoices(ctx.approvalReasons.get(toolCallId))
          if (!choices) return { error: UNREADABLE_CHOICES }
          if (!ctx.chatFiles)
            return { error: 'Files can only be read in a chat.' }
          const chosen = chooseChatFiles(ctx.chatFiles, files)
          if ('error' in chosen) return chosen
          const goalIds = await ownActiveGoals(
            accountId,
            choices.goalIds,
            choices.platforms
          )
          if (choices.goalIds.length > 0 && goalIds.length === 0)
            return {
              error: 'None of the goals ticked is an active goal for the platforms ticked, so the file was not read.'
            }
          const refused = refusalOf(await ideaProblems(actor, 'file'))
          if (refused) return { error: refused }
          const result = await ideasFromChatFiles({
            actor,
            files: chosen,
            read: ctx.chatFiles.read,
            count: choices.count ?? count,
            goalIds,
            platforms: choices.platforms,
            request,
            skills: cleanSkillChoice(choices.skillIds)
          })
          if ('error' in result) return result
          if ('noIdeas' in result)
            return { noIdeas: result.noIdeas, next: NO_IDEAS_NEXT }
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
        'Show the user ideas to pick from, as a card in the chat. Nothing is ticked for them: they tick the ideas, the formats and any skills you suggest, and can edit or reject an idea. Give runId (the card waits for the run to finish) or ideaIds (existing ideas). Returns what they picked, or noIdeas when there was nothing to pick (not an error). Never pick for them.',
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
            .describe(
              'How many posts the user asked for. Leave out if they did not say: the card warns when the pick makes more or fewer.'
            ),
          formats: z
            .array(formatId)
            .max(6)
            .optional()
            .describe('The post formats the user asked for'),
          skillIds: z
            .array(uuid)
            .max(30)
            .optional()
            .describe(
              'Only when the user asked for particular skills: their skillIds from listSkills, shown on the card for the user to tick, on top of the skills the ideas already have.'
            )
        })
        .refine(
          v => Boolean(v.runId) !== Boolean(v.ideaIds),
          'Give a runId or ideaIds, not both'
        ),
      outputSchema: z.union([
        z.object({
          ideaIds: z.array(uuid).max(MAX_PICKED_IDEAS),
          formats: z.array(formatId).max(6),
          /** Skills the user ticked, besides the ideas' own. */
          skillIds: z.array(uuid).max(30).optional(),
          /** Ideas the user edited or rejected on the card. */
          edited: z.array(uuid).max(12).optional(),
          rejected: z.array(uuid).max(12).optional()
        }),
        /** Nothing to pick (the run's ideas all failed the checks): not an error. */
        z.object({ noIdeas: z.string().max(500) }),
        z.object({ error: z.string().max(500) })
      ])
    }),

    writePosts: tool({
      description:
        'Write posts for the ideas the user picked on a pick card: the app writes them in the formats and with the skills the user picked there. Runs in the background; then call waitForPosts.',
      inputSchema: z.object({
        ideaIds: z.array(uuid).min(1).max(MAX_PICKED_IDEAS)
      }),
      execute: safely('writePosts', async ({ ideaIds }) => {
        // The user's pick, as the server recorded it: Kavi cannot change
        // the formats or skills, or add an idea.
        const pick = ideaIds.every(id => ctx.pickedIdeaIds.has(id))
          ? (await ctx.actions.picks()).find(p =>
              ideaIds.every(id => p.ideaIds.includes(id))
            )
          : undefined
        if (!pick) {
          return {
            error:
              'Posts are written only for ideas the user picked together on a pick card. Call pickIdeas first.'
          }
        }
        const formats = pick.formats.filter(isFormatId)
        if (formats.length === 0)
          return { error: 'No format was picked. Call pickIdeas again.' }
        const refused = refusalOf(await writeProblems(actor, ideaIds, formats))
        if (refused) return { error: refused }
        // Proposed ideas become approved, as on the run's page; drafted
        // ones (a new format for an idea with posts) are left as they are.
        await approveManyIdeasForIdentity(accountId, ideaIds)
        const result = await startDraftingForActor(
          actor,
          {
            ideaIds,
            formats,
            // On top of each idea's own skills (those ticked for its run).
            addSkillIds: pick.skillIds,
            strictAccountScope: true
          },
          ctx.schedule
        )
        if (!result.success) return { error: result.error }
        return {
          writing: result.queuedIds,
          formats: formats.map(formatLabel),
          ...(result.note ? { note: result.note } : {})
        }
      })
    }),

    // Answered by the browser: a card follows the writing and returns the
    // posts with what the checks found.
    waitForPosts: tool({
      description:
        'Wait for the posts writePosts started, as a card showing their progress. Returns each post with the problems the checks found, any idea that could not be written, stopped: the ideas whose writing the user stopped on the card, and fix: the posts the user chose to have fixed.',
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
          .max(MAX_PICKED_IDEAS),
        /** Ideas whose writing the user stopped: no post was made, and it is not a failure. */
        stopped: z.array(uuid).max(MAX_PICKED_IDEAS).optional(),
        /** Posts the user chose to have fixed: call revisePost for each. */
        fix: z.array(uuid).max(40).optional()
      })
    }),

    revisePost: tool({
      description:
        "Rewrite a post with the app's writer. For a post the user chose to fix (fix, on the writing or rewriting card) or asked to change on the approve card, leave instruction out: the app uses what they approved, with no second card. Any other rewrite shows the user a card with the post and your instruction, which they can edit, and runs only if they approve. Runs in the background; call it for every post to rewrite, then waitForRevisions with their postIds. The post goes back to review.",
      inputSchema: z.object({
        postId: uuid,
        instruction: z
          .string()
          .min(3)
          .max(MAX_INSTRUCTION_CHARS)
          .optional()
          .describe(
            'What to change, for a rewrite the user asked for in the chat. Leave out for posts they chose to fix or change on a card.'
          ),
        skillIds: z
          .array(uuid)
          .max(30)
          .optional()
          .describe(
            "Only when the user asks for particular skills: their skillIds from listSkills, used with the post's own. Leave out otherwise."
          )
      }),
      execute: safely(
        'revisePost',
        async ({ postId, instruction: suggested, skillIds }, { toolCallId }) => {
          const post = await getPostDetailForActor(actor, postId)
          if (!post) return { error: 'Post not found.' }
          const refused = refusalOf(await rewriteProblems(actor, postId))
          if (refused) return { error: refused }
          // What the user approved, not Kavi's words: the change they typed
          // or "fix the problems" from an earlier card, else this call's
          // card, as they left it.
          let instruction: string
          const earlier = ctx.rewrites?.forCall(toolCallId)
          if (earlier) {
            const problems = problemsOf(post.lintFindings)
            if (!earlier.instruction && problems.length === 0)
              return {
                error:
                  'The checks find no problems left in this post, so it was not rewritten.'
              }
            instruction = earlier.instruction ?? fixInstruction(problems)
          } else {
            const choice = decodeRewriteChoice(
              ctx.approvalReasons.get(toolCallId)
            )
            if (!choice) return { error: UNREADABLE_CHOICES }
            const chosen = choice.instruction ?? suggested
            if (!chosen) return { error: 'Say what to change in the post.' }
            instruction = chosen
          }
          const skills = await rewriteSkills(accountId, postId, skillIds)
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
            instruction,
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
        'Wait for the rewrites revisePost started, as a card showing their progress. Returns each post with the problems the checks still find, any rewrite that failed, and fix: the posts the user chose to have fixed again.',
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
          .max(MAX_BATCH_POSTS),
        /** Posts the user chose to have fixed again: call revisePost for each. */
        fix: z.array(uuid).max(MAX_BATCH_POSTS).optional()
      })
    }),

    approvePosts: tool({
      description: `Ask the user to approve posts, on one card (at most ${MAX_BATCH_POSTS}). The app shows each post and what the checks found; the user approves, asks for a change or leaves out each one, and it runs only when they click. Returns the posts approved, the changes asked for (call revisePost for each, without an instruction: the app uses the user's words), and the posts left out.`,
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
        // The changes typed on this card are rewrites the user asked for:
        // revisePost runs them with their words, with no second card.
        for (const change of changes)
          ctx.rewrites?.allow({ postId: change.postId, instruction: change.request })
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
      description: `Publish approved posts now, or schedule them, through the identity's publishing service, on one card (at most ${MAX_BATCH_POSTS}). The app shows each post, the account it goes out on and your time as a suggestion, with Approve; the user can change a time or leave posts out, and it runs only when they click, with their times. Returns what happened to each post.`,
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
          results.push({
            postId,
            ...(await publishOne(postId, chosenTime(postId, when, choices)))
          })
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
