import 'server-only'

import type { FormatId } from '@/lib/formats'
import { overLimitMessage } from '@/lib/formats/text'
import type { PlatformId } from '@/lib/platforms'
import { postTextOf, type MediaPostDraft } from '~/lib/media-upload/drafts'
import type { ModelImage } from '~/lib/media-upload/inspect'
import type { GenerationContext } from '../../context'
import { runSkill, SkillError } from '../../run-skill'
import { addUsage, EMPTY_USAGE, type CallUsage } from '../../usage'
import { itemFor, toDraft } from './guard'
import {
  buildFixPrompt,
  buildInstructions,
  buildPrompt,
  buildUnderstandPrompt,
  buildWritePrompt,
  type MediaFacts
} from './prompt'
import { mediaPostProblems, verifiedAnalysis } from './quality'
import { findHashtagsInUse, researchVideoTopic } from './research'
import {
  FixSchema,
  MediaPostSchema,
  MediaReelPostSchema,
  MediaUnderstandingSchema,
  type MediaAnalysis,
  type MediaPostItem,
  type Reel
} from './schema'

export type { MediaFacts } from './prompt'
export type { MediaAnalysis } from './schema'

/** The user waits on this: a call that takes longer fails instead. */
const WRITE_TIMEOUT_MS = 150_000
/**
 * The one rewrite of posts that failed their checks. With the first call's
 * 150 s and reading the video, it ends inside the route's 300 s.
 */
const FIX_TIMEOUT_MS = 75_000

/**
 * A video's posts take three calls (understand it, research its topic, write
 * from both) and maybe a fix, all inside what is left of the route's 300 s
 * after the video is read: this much in all, each call given what remains.
 */
const VIDEO_BUDGET_MS = 230_000
const UNDERSTAND_TIMEOUT_MS = 80_000
const RESEARCH_TIMEOUT_MS = 50_000
const VIDEO_WRITE_TIMEOUT_MS = 70_000
/** Time kept for writing, and a fix after it, when research is given its time. */
const AFTER_RESEARCH_MS = VIDEO_WRITE_TIMEOUT_MS + 30_000
/** A fix given less than this would time out: the posts stay as written. */
const MIN_FIX_MS = 20_000

export interface MediaPostResult {
  analysis: MediaAnalysis
  posts: MediaPostDraft[]
  /** A short video's moments, when media.reel asked for them. */
  reel: Reel | null
  usage: CallUsage
}

/**
 * How far a post is from going out as it should: each failed check counts
 * one, a post over its platform's limit (which cannot be published) far
 * more, and an empty one most. A rewrite is kept only when it scores lower.
 */
function scoreOf(draft: MediaPostDraft, problems: readonly string[]): number {
  if (!draft.hook && !draft.body) return 1_000
  const over = overLimitMessage(draft.formatId, postTextOf(draft)) ? 100 : 0
  return over + problems.length
}

/**
 * Skill: an uploaded image (or a video's frames) and the platforms picked in;
 * what the media shows and what it is for, and a post for each platform
 * written from it, out. Each post is checked (./quality: its platform's
 * limit, invented claims, retelling the video, advert language, repeated
 * wording, demo sample data, the closing question); those that fail get one
 * rewrite, kept only where it is better. What is still long after that is
 * left for the user to cut, and the page says so.
 * Throws SkillError when the model cannot be reached or answers nothing usable.
 */
export async function writeMediaPosts(input: {
  ctx: GenerationContext
  media: MediaFacts
  /** The image, or the video's frames in order. */
  pictures: ModelImage[]
  targets: Array<{ platform: PlatformId; formatId: FormatId }>
  notes: string
  abortSignal?: AbortSignal
}): Promise<MediaPostResult> {
  const instructions = buildInstructions(input.ctx)
  const voiceMaxHashtags = input.ctx.prefs.constraints.hashtags?.max ?? 3
  const kind = input.media.kind
  const started = Date.now()
  const left = () => VIDEO_BUDGET_MS - (Date.now() - started)
  // A video is understood first and written about from that and research,
  // never with its frames or speech in view: posts written beside its words
  // kept reusing them. Images and a short video's set keep one call.
  const fromReference = kind === 'video' && !input.media.set && !input.media.reel
  const transcript = input.media.transcript?.trim() ?? ''

  let usage: CallUsage = EMPTY_USAGE
  let rawAnalysis: MediaAnalysis
  let items: MediaPostItem[]
  let reel: Reel | null = null
  if (fromReference) {
    const understood = await runSkill({
      stage: 'media_post',
      instructions,
      prompt: buildUnderstandPrompt({ media: input.media, notes: input.notes }),
      images: input.pictures,
      schema: MediaUnderstandingSchema,
      timeoutMs: UNDERSTAND_TIMEOUT_MS,
      maxRetries: 1,
      abortSignal: input.abortSignal
    })
    usage = addUsage(usage, understood.usage)
    rawAnalysis = understood.output.analysis
    const searchTopics = understood.output.searchTopics ?? []
    const researchMs = Math.min(RESEARCH_TIMEOUT_MS, left() - AFTER_RESEARCH_MS)
    if (researchMs >= MIN_FIX_MS) {
      // Facts on the topic, and the hashtags recent posts on it use, at once.
      const [research, hashtagsInUse] = await Promise.all([
        researchVideoTopic(input.ctx, {
          analysis: rawAnalysis,
          notes: input.notes,
          searchTopics,
          timeoutMs: researchMs,
          abortSignal: input.abortSignal
        }),
        findHashtagsInUse(input.ctx, {
          searchTopics,
          platforms: input.targets.map(t => t.platform),
          abortSignal: input.abortSignal
        })
      ])
      usage = addUsage(usage, research.usage)
      rawAnalysis = {
        ...rawAnalysis,
        ...(research.notes.length > 0 && { research: research.notes }),
        ...(hashtagsInUse.length > 0 && { hashtagsInUse })
      }
    }
  } else {
    const written = await runSkill({
      stage: 'media_post',
      instructions,
      prompt: buildPrompt(input.ctx, {
        media: input.media,
        targets: input.targets,
        notes: input.notes
      }),
      images: input.pictures,
      // A short video's moments come in the same answer, when asked for.
      schema: input.media.reel ? MediaReelPostSchema : MediaPostSchema,
      timeoutMs: WRITE_TIMEOUT_MS,
      maxRetries: 1,
      abortSignal: input.abortSignal
    })
    usage = written.usage
    rawAnalysis = written.output.analysis
    items = written.output.posts
    reel =
      'reel' in written.output
        ? ((written.output as { reel?: Reel }).reel ?? null)
        : null
  }
  // Each feature held to the frames it names: one no frame shows is a guess,
  // taken out here and caught if a post names it.
  // A feature only said in the video (no frame) is kept when the speech names it.
  const { analysis: verified, unverified } = verifiedAnalysis(
    rawAnalysis,
    input.pictures.length,
    [input.notes, transcript].filter(Boolean).join('\n')
  )
  const analysis: MediaAnalysis = {
    ...verified,
    ...(rawAnalysis.research && { research: rawAnalysis.research }),
    ...(rawAnalysis.hashtagsInUse && { hashtagsInUse: rawAnalysis.hashtagsInUse })
  }
  if (fromReference) {
    const written = await runSkill({
      stage: 'media_post',
      instructions,
      prompt: buildWritePrompt(input.ctx, {
        analysis,
        targets: input.targets,
        notes: input.notes
      }),
      schema: FixSchema,
      timeoutMs: Math.max(MIN_FIX_MS, Math.min(VIDEO_WRITE_TIMEOUT_MS, left())),
      maxRetries: 0,
      abortSignal: input.abortSignal
    })
    usage = addUsage(usage, written.usage)
    items = written.output.posts
  }
  let posts = input.targets.map(t =>
    toDraft(t.platform, t.formatId, itemFor(items, t.platform), {
      kind,
      voiceMaxHashtags
    })
  )
  if (posts.every(p => !p.hook && !p.body)) {
    throw new SkillError('The model wrote no posts for this media.', 'failed', {
      usage
    })
  }

  const check = {
    ctx: input.ctx,
    kind,
    analysis,
    notes: input.notes,
    unverified,
    transcript
  }
  const problems = posts.map(post =>
    post.hook || post.body ? mediaPostProblems(post, check) : []
  )
  const failing = posts.filter((_, i) => problems[i]!.length > 0)
  const fixMs = fromReference ? Math.min(FIX_TIMEOUT_MS, left()) : FIX_TIMEOUT_MS
  if (failing.length > 0 && fixMs >= MIN_FIX_MS && !input.abortSignal?.aborted) {
    try {
      const fixed = await runSkill({
        stage: 'media_post',
        instructions,
        prompt: buildFixPrompt(
          input.ctx,
          { kind, analysis, notes: input.notes },
          failing,
          failing.map(post => problems[posts.indexOf(post)]!)
        ),
        schema: FixSchema,
        timeoutMs: fixMs,
        maxRetries: 0,
        abortSignal: input.abortSignal
      })
      usage = addUsage(usage, fixed.usage)
      posts = posts.map((post, i) => {
        const item = itemFor(fixed.output.posts, post.platform)
        if (!item || !failing.includes(post)) return post
        const rewritten = toDraft(post.platform, post.formatId, item, {
          kind,
          voiceMaxHashtags
        })
        // Keep the alt text from the first pass when the rewrite dropped it.
        const next = {
          ...rewritten,
          altText: rewritten.altText || post.altText
        }
        return scoreOf(next, mediaPostProblems(next, check)) <
          scoreOf(post, problems[i]!)
          ? next
          : post
      })
    } catch (err) {
      if (err instanceof SkillError) usage = addUsage(usage, err.usage)
      // The posts stay as written: the page shows what is too long.
      if (input.abortSignal?.aborted) throw err
      console.warn('Fixing media posts failed; keeping them as written:', err)
    }
  }

  return { analysis, posts, reel, usage: usage ?? EMPTY_USAGE }
}
