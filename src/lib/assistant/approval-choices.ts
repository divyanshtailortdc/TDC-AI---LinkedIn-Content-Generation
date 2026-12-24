import {
  CREATABLE_PLATFORMS,
  isCreatablePlatform,
  isPlatformId,
  type PlatformId
} from '@/lib/formats'
import { SKILL_LIMITS } from '@/lib/skill-library/types'
import { z } from 'zod'
import { modelIdSchema } from '@/lib/ids'
import {
  MAX_BATCH_POSTS,
  MAX_CHANGE_CHARS,
  MAX_PICKED_IDEAS
} from './tool-registry'

/**
 * What the user chose on an approval card besides Approve. The card sends it
 * as the approval's reason; the server reads it back when the approved call
 * runs, and runs what the user chose, not what Kavi asked for.
 *
 * - Batch cards (approvePosts, publishPosts): posts left out, changes asked
 *   for, and new times. The signed input is the most that can run: these
 *   only take posts out of it, so the browser can never add a post the user
 *   was not shown.
 * - The find-ideas card (startIdeaRun, ideasFromFile): the goals, platforms
 *   and skills the user ticked, and how many ideas.
 * - The rewrite card (revisePost): what to change, as the user left it.
 *
 * Shared by the server and the chat panel; no server code here.
 */

const PREFIX = 'choices:'

const uuid = modelIdSchema()

/** A time on the publish card: "now", or YYYY-MM-DDTHH:mm in the user's zone. */
const whenSchema = z
  .string()
  .trim()
  .regex(/^(now|\d{4}-\d{2}-\d{2}T\d{2}:\d{2})$/)

const choicesSchema = z.object({
  skip: z.array(uuid).max(MAX_BATCH_POSTS).default([]),
  /** New times for posts on the publish card. */
  times: z
    .array(z.object({ postId: uuid, when: whenSchema }))
    .max(MAX_BATCH_POSTS)
    .default([]),
  change: z
    .array(
      z.object({
        postId: uuid,
        request: z.string().trim().min(1).max(MAX_CHANGE_CHARS)
      })
    )
    .max(MAX_BATCH_POSTS)
    .default([])
})

export type ApprovalChoices = z.output<typeof choicesSchema>

export const NO_CHOICES: ApprovalChoices = { skip: [], change: [], times: [] }

/** The approval's reason for these choices; none when every post goes ahead as shown. */
export function encodeApprovalChoices(
  choices: Omit<ApprovalChoices, 'times'> & Partial<Pick<ApprovalChoices, 'times'>>
): string | undefined {
  const times = choices.times ?? []
  if (choices.skip.length === 0 && choices.change.length === 0 && times.length === 0)
    return undefined
  return `${PREFIX}${JSON.stringify({ ...choices, times })}`
}

/**
 * The choices an approved call carries. No reason: every post goes ahead.
 * A reason that is not choices this card wrote is refused (null), so a
 * garbled answer runs nothing rather than everything.
 */
export function decodeApprovalChoices(
  reason: string | undefined
): ApprovalChoices | null {
  if (reason === undefined || reason.trim() === '') return NO_CHOICES
  if (!reason.startsWith(PREFIX)) return null
  try {
    const parsed = choicesSchema.safeParse(
      JSON.parse(reason.slice(PREFIX.length))
    )
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/**
 * Which of the signed posts run: every one the user neither left out nor
 * asked to change. Choices about posts the card did not hold are ignored.
 */
export function choosePosts(
  postIds: readonly string[],
  choices: Pick<ApprovalChoices, 'skip' | 'change'>
): {
  run: string[]
  skipped: string[]
  changes: Array<{ postId: string; request: string }>
} {
  const signed = new Set(postIds)
  const changes = choices.change.filter(c => signed.has(c.postId))
  const changed = new Set(changes.map(c => c.postId))
  const skipped = postIds.filter(
    id => choices.skip.includes(id) && !changed.has(id)
  )
  return {
    run: postIds.filter(id => !changed.has(id) && !skipped.includes(id)),
    skipped,
    changes
  }
}

/** A post's time as the user left it on the publish card, else as Kavi planned it. */
export function chosenTime(
  postId: string,
  planned: string,
  choices: ApprovalChoices
): string {
  return choices.times.find(t => t.postId === postId)?.when ?? planned
}

const RUN_PREFIX = 'run:'

const runChoicesSchema = z.object({
  goalIds: z.array(uuid).max(10).default([]),
  /** The platforms the ideas are for: at least one, never "all" by default. */
  platforms: z
    .array(
      z.custom<PlatformId>(
        v => isPlatformId(v) && isCreatablePlatform(v),
        'Not a platform ideas are written for'
      )
    )
    .min(1)
    .max(CREATABLE_PLATFORMS.length),
  /**
   * Exactly the skills to use: none ticked is none used, "always on" ones
   * included. Null when the identity has none to tick (its default applies).
   */
  skillIds: z.array(uuid).max(SKILL_LIMITS.count).nullable(),
  /** How many ideas (reading a file). */
  count: z.number().int().min(1).max(MAX_PICKED_IDEAS).optional()
})

/** What the user ticked on the find-ideas card. */
export type RunChoices = z.output<typeof runChoicesSchema>

export function encodeRunChoices(choices: RunChoices): string {
  return `${RUN_PREFIX}${JSON.stringify(choices)}`
}

/**
 * The find-ideas card's choices. Always sent with an approval: without them
 * nothing runs (null), since only the user picks the goals.
 */
export function decodeRunChoices(reason: string | undefined): RunChoices | null {
  if (!reason?.startsWith(RUN_PREFIX)) return null
  try {
    const parsed = runChoicesSchema.safeParse(
      JSON.parse(reason.slice(RUN_PREFIX.length))
    )
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

const REWRITE_PREFIX = 'rewrite:'

/** The longest instruction a rewrite takes (the rewriter's own limit). */
export const MAX_REWRITE_CHARS = 1000

const rewriteChoiceSchema = z.object({
  instruction: z.string().trim().min(3).max(MAX_REWRITE_CHARS)
})

/** The rewrite card's reason: the instruction, when the user changed it. */
export function encodeRewriteChoice(instruction: string): string {
  return `${REWRITE_PREFIX}${JSON.stringify({ instruction: instruction.trim() })}`
}

/**
 * The instruction a rewrite approved on its card runs with: the user's
 * edit, or Kavi's own (undefined) when they approved it as shown. Null when
 * the reason cannot be read, so nothing runs.
 */
export function decodeRewriteChoice(
  reason: string | undefined
): { instruction?: string } | null {
  if (reason === undefined || reason.trim() === '') return {}
  if (!reason.startsWith(REWRITE_PREFIX)) return null
  try {
    const parsed = rewriteChoiceSchema.safeParse(
      JSON.parse(reason.slice(REWRITE_PREFIX.length))
    )
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}
