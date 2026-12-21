import 'server-only'

import { db } from '@/db'
import { ideasTable, type Goal } from '@/db/schema'
import { snapshotGoal } from '@/lib/ai/context-blocks'
import { loadGenerationContext } from '@/lib/ai/context'
import { SkillError } from '@/lib/ai/run-skill'
import { withAiSpend } from '@/lib/ai/spend'
import {
  ideasFromFiles,
  type FileIdea,
  type IdeationFile
} from '@/lib/ai/skills/file-ideation'
import { loadChannels } from '@/lib/channels'
import {
  canHaveImage,
  FORMATS,
  isCreatableFormat,
  PLATFORMS,
  platformsOf,
  supportsMediaFormat,
  type FormatId,
  type PlatformId
} from '@/lib/formats'
import { fileSourcesOf } from '@/lib/research/source-credibility'
import type { ActorContext } from '@/lib/services/context'
import type { SkillChoice } from '@/lib/skill-library'
import { CHAT_FILE_LIMITS, type ChatFileRef } from './chat-files'
import { pdfPageTexts, type ReadChatFile } from './chat-files-server'

/**
 * Ideas for posts from files the user attached in Robin's chat: the model
 * reads the files and makes ideas whose facts are quoted from them
 * (src/lib/ai/skills/file-ideation), and they are saved as proposed ideas
 * with those facts as their evidence. From there they go the usual way: the
 * pick card, drafting, the checks, approval. The facts are copied onto the
 * idea, so its posts never need the file again.
 *
 * The model call is charged to the identity as post work ('posts'), as
 * Create posts' is.
 */

export interface FileIdeasRequest {
  actor: ActorContext
  /** The chat's files to read, already resolved to this chat. */
  files: ChatFileRef[]
  read: (fileId: string) => Promise<ReadChatFile>
  count: number
  /** The goals the user ticked, which each idea may serve; empty: no goal. */
  goalIds: string[]
  platform?: PlatformId
  /** What the user asked for, in their words. */
  request: string
  skills?: SkillChoice
}

export interface FileIdeaSummary {
  ideaId: string
  title: string
  /** The files its facts come from. */
  files: string[]
  facts: number
  /** Facts read from an image or a scan, which nothing could check. */
  unchecked: number
}

export type FileIdeasResult =
  | { ideas: FileIdeaSummary[]; dropped: number }
  | { error: string }

const MODEL_FAILED =
  'The file could not be read for ideas just now. Try again in a moment.'

export async function ideasFromChatFiles(
  input: FileIdeasRequest
): Promise<FileIdeasResult> {
  const { actor } = input
  const accountId = actor.accountId

  // What the posts can be: the identity's formats, on the platform asked for.
  const enabled = (await loadChannels(accountId)).enabledFormats.filter(
    isCreatableFormat
  )
  const formats = input.platform
    ? enabled.filter(f => FORMATS[f].platform === input.platform)
    : enabled
  if (formats.length === 0)
    return {
      error: input.platform
        ? `${PLATFORMS[input.platform].label} posts are turned off. Turn them on under [Preferences](/identity/preferences) first.`
        : 'No post formats are turned on. Turn one on under [Preferences](/identity/preferences) first.'
    }

  const read = await Promise.all(input.files.map(ref => input.read(ref.fileId)))
  const files: IdeationFile[] = []
  for (const [i, ref] of input.files.entries()) {
    const file = read[i]!
    if (!file.ok)
      return { error: `"${ref.filename}" could not be read: ${file.error}` }
    files.push({
      label: `F${i + 1}`,
      name: ref.filename,
      kind: ref.type.kind,
      // Its text, to check what the model quotes against.
      pages: ref.type.kind === 'pdf' ? await pdfPageTexts(file.bytes) : null,
      data: file.bytes,
      mediaType: file.mediaType
    })
  }
  // Sent as base64 in one request, which has a size limit.
  const size = files.reduce((sum, f) => sum + Math.ceil(f.data.length / 3) * 4, 0)
  if (size > CHAT_FILE_LIMITS.shownChars)
    return {
      error: 'These files are too large to read together. Use one or two at a time.'
    }

  const loaded = await loadGenerationContext(accountId, {
    ...(input.goalIds.length ? { goalIds: input.goalIds } : {}),
    skills: input.skills
  })
  // No goal ticked: the ideas serve none, rather than goals the AI picks.
  const ctx = input.goalIds.length ? loaded : { ...loaded, selectedGoals: [] }
  if (input.goalIds.length && ctx.selectedGoals.length === 0)
    return { error: 'Those goals were not found. Call listGoals for their ids.' }

  const carouselPossible = formats.some(
    f => canHaveImage(f) && supportsMediaFormat(f, 'carousel')
  )
  let result
  try {
    result = await withAiSpend(
      { source: 'posts', accountId, userId: actor.userId },
      () =>
        ideasFromFiles({
          ctx,
          files,
          platforms: platformsOf(formats),
          count: input.count,
          request: input.request,
          carouselPossible
        })
    )
  } catch (err) {
    if (err instanceof SkillError) {
      if (err.reason === 'spend_limit') return { error: err.message }
      console.error('Ideas from a file failed:', err)
      return { error: MODEL_FAILED }
    }
    throw err
  }

  if (result.ideas.length === 0)
    return {
      error:
        result.dropped > 0
          ? 'No ideas could be made: the facts they used could not be found in the file. Try another file, or say what the posts should be about.'
          : 'No ideas could be made from this file. Say what the posts should be about, or try another file.'
    }

  const saved: FileIdeaSummary[] = []
  for (const idea of result.ideas) {
    const goal = idea.goalId
      ? (ctx.selectedGoals.find(g => g.id === idea.goalId) ?? null)
      : null
    saved.push(
      await saveIdea(accountId, idea, {
        goal,
        formats,
        skills: input.skills ?? null
      })
    )
  }
  return { ideas: saved, dropped: result.dropped }
}

async function saveIdea(
  accountId: string,
  idea: FileIdea,
  options: {
    goal: Goal | null
    formats: FormatId[]
    skills: SkillChoice
  }
): Promise<FileIdeaSummary> {
  const { goal, formats } = options
  // "Carousel: …" makes the post a carousel where its format takes one.
  const brief = idea.carousel
    ? `Carousel: ${idea.visualIdea || 'one point per slide'}`
    : idea.visualIdea || undefined
  const [row] = await db
    .insert(ideasTable)
    .values({
      accountId,
      runId: null,
      goalId: goal?.id ?? null,
      goalIds: goal ? [goal.id] : [],
      goalSnapshot: goal ? snapshotGoal(goal) : null,
      title: idea.title,
      thesis: idea.thesis || null,
      perspectiveAngle: idea.perspectiveAngle,
      hook: idea.hookConcept,
      angle: idea.angle || null,
      format: 'thought_leadership',
      whyNow: idea.whyNow || null,
      hookConcept: idea.hookConcept,
      coreArgument: idea.coreArgument || null,
      audienceTakeaway: idea.audienceTakeaway || null,
      supportingEvidence: idea.supportingEvidence,
      suggestedMedia: { mode: 'none', ...(brief ? { brief } : {}) },
      skillIds: options.skills,
      status: 'proposed',
      targetFormats: formats,
      formatFit: formats
    })
    .returning({ id: ideasTable.id, title: ideasTable.title })
  if (!row) throw new Error('The idea could not be saved.')
  return {
    ideaId: row.id,
    title: row.title ?? idea.title,
    facts: idea.supportingEvidence.length,
    ...fileSourcesOf(idea.supportingEvidence)
  }
}

/** The files attached in a chat, for ideasFromFile. */
export interface ChatFileAccess {
  /** Attached in the messages this turn sees, newest first. */
  readonly files: readonly ChatFileRef[]
  /** Those on the newest message that has files. */
  readonly newest: readonly ChatFileRef[]
  read(fileId: string): Promise<ReadChatFile>
}

/**
 * The files Robin named, by name as attached, among the chat's own; or, when
 * it named none, those on the newest message with files. A name the chat
 * does not have is an error the model can act on.
 */
export function chooseChatFiles(
  access: ChatFileAccess,
  names: string[] | undefined
): ChatFileRef[] | { error: string } {
  if (access.files.length === 0)
    return {
      error:
        'No file is attached in this chat (or it is too far back). Ask the user to attach the PDF or image with the clip.'
    }
  if (!names?.length) return [...access.newest]
  const key = (name: string) => name.trim().toLowerCase()
  const chosen: ChatFileRef[] = []
  for (const name of names) {
    const file = access.files.find(f => key(f.filename) === key(name))
    if (!file)
      return {
        error: `No file named "${name}" is attached in this chat. Attached: ${access.files.map(f => `"${f.filename}"`).join(', ')}.`
      }
    if (!chosen.includes(file)) chosen.push(file)
  }
  return chosen
}
