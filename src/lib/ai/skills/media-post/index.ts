import 'server-only'

import type { FormatId } from '@/lib/formats'
import { overLimitMessage } from '@/lib/formats/text'
import type { PlatformId } from '@/lib/platforms'
import {
  postTextOf,
  toStructuredMediaPost,
  type MediaPostDraft,
  type StructuredMediaPost
} from '~/lib/media-upload/drafts'
import type { ModelImage } from '~/lib/media-upload/inspect'
import type { GenerationContext } from '../../context'
import { runSkill, SkillError } from '../../run-skill'
import { addUsage, EMPTY_USAGE, type CallUsage } from '../../usage'
import {
  evaluateMediaPosts,
  evaluationFor,
  evaluationProblemsFor
} from './evaluate'
import { itemFor, toDraft } from './guard'
import {
  buildFixPrompt,
  buildInstructions,
  buildPrompt,
  buildScenesStrategyPrompt,
  buildUnderstandPrompt,
  buildWritePrompt,
  type MediaFacts
} from './prompt'
import { mediaPostProblems, verifiedAnalysis } from './quality'
import { forFormat } from '../../channel-context'
import { checkRepeat, earlierPostsOf, type RepeatCheck } from '../../variety'
import {
  findHashtagsInUse,
  researchVideoTopic,
  retrieveVideoKnowledge
} from './research'
import {
  FixSchema,
  MediaPostSchema,
  MediaReelPostSchema,
  MediaUnderstandingSchema,
  VideoScenesStrategySchema,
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
 * A video's posts take structured stages (multimodal vision/understanding,
 * parallel research+KB, strategist writing, quality evaluation, and at most
 * one controlled rewrite) inside the route's 300 s function budget.
 */
const VIDEO_BUDGET_MS = 230_000
const UNDERSTAND_TIMEOUT_MS = 80_000
const RESEARCH_TIMEOUT_MS = 45_000
const VIDEO_WRITE_TIMEOUT_MS = 70_000
const EVAL_TIMEOUT_MS = 35_000
/** Time kept for writing, evaluation and a rewrite after research. */
const AFTER_RESEARCH_MS = VIDEO_WRITE_TIMEOUT_MS + 45_000
/** Minimum remaining time required to run the semantic quality evaluation. */
const MIN_EVAL_MS = 15_000
/** A fix given less than this would time out: the posts stay as written. */
const MIN_FIX_MS = 20_000

export interface MediaPostResult {
  analysis: MediaAnalysis
  posts: MediaPostDraft[]
  /** Publication-ready structured output for each platform. */
  structuredPosts: StructuredMediaPost[]
  /** Topic phrases discovered during video understanding (for caching). */
  searchTopics?: string[]
  /** A short video's moments, when media.reel asked for them. */
  reel: Reel | null
  usage: CallUsage
}

/**
 * Longest transcript kept with the analysis (and so with a saved post, for
 * Regenerate): about ten minutes of speech, well inside what a post's
 * stored analysis may hold.
 */
const TRANSCRIPT_KEPT_CHARS = 8000

/** What is said in the media as kept: spaces folded, cut at a word. */
function keptTranscript(text: string | undefined): string {
  const t = (text ?? '').replace(/\s+/g, ' ').trim()
  return t.length > TRANSCRIPT_KEPT_CHARS
    ? t.slice(0, TRANSCRIPT_KEPT_CHARS).replace(/\s+\S*$/, '')
    : t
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
 * Skill: an uploaded image (or a video's frames + transcript) and the platforms
 * picked in; multimodal understanding + brand knowledge + topic research,
 * what the media shows, what it is for and why it matters to the audience's
 * business, and strategist-quality posts out, evaluated deterministically and
 * semantically with at most one controlled regeneration pass for weak posts.
 * Throws SkillError when the model cannot be reached or answers nothing usable.
 */
export async function writeMediaPosts(input: {
  ctx: GenerationContext
  media: MediaFacts
  /** The image, or the video's frames in order. */
  pictures: ModelImage[]
  targets: Array<{ platform: PlatformId; formatId: FormatId }>
  notes: string
  /** Cached understanding from an earlier call on the same upload + notes. */
  precomputedUnderstanding?: {
    analysis: MediaAnalysis
    searchTopics: string[]
  }
  abortSignal?: AbortSignal
}): Promise<MediaPostResult> {
  const instructions = buildInstructions(input.ctx)
  const voiceMaxHashtags = input.ctx.prefs.constraints.hashtags?.max ?? 3
  const kind = input.media.kind
  const started = Date.now()
  const left = () => VIDEO_BUDGET_MS - (Date.now() - started)
  // A video is understood first and written about from that, KB context and
  // research, never with its raw frames or speech in view: posts written
  // beside its words kept reusing them. Images and a short video's set keep one call.
  const fromReference = kind === 'video' && !input.media.set && !input.media.reel
  const rawTranscript = input.media.transcript?.trim() ?? ''
  const transcript = keptTranscript(rawTranscript)

  let usage: CallUsage = EMPTY_USAGE
  let rawAnalysis: MediaAnalysis
  let searchTopics: string[] = []
  let items: MediaPostItem[]
  let reel: Reel | null = null

  if (fromReference) {
    if (input.precomputedUnderstanding) {
      rawAnalysis = input.precomputedUnderstanding.analysis
      searchTopics = input.precomputedUnderstanding.searchTopics
    } else {
      // Two calls on the same frames, side by side: in one schema they were
      // too large for the API to compile (see ./schema). The scenes and
      // strategy only add to the analysis, so posts are written without them
      // when that call alone fails.
      const seen = { media: input.media, notes: input.notes }
      const [understood, scenes] = await Promise.all([
        runSkill({
          stage: 'media_vision',
          instructions,
          prompt: buildUnderstandPrompt(seen),
          images: input.pictures,
          schema: MediaUnderstandingSchema,
          timeoutMs: UNDERSTAND_TIMEOUT_MS,
          maxRetries: 1,
          abortSignal: input.abortSignal
        }),
        runSkill({
          stage: 'media_vision',
          instructions,
          prompt: buildScenesStrategyPrompt(seen),
          images: input.pictures,
          schema: VideoScenesStrategySchema,
          timeoutMs: UNDERSTAND_TIMEOUT_MS,
          maxRetries: 1,
          abortSignal: input.abortSignal
        }).catch(err => {
          if (input.abortSignal?.aborted) throw err
          console.warn('Reading the video\'s scenes and strategy failed; writing without them:', err)
          return null
        })
      ])
      usage = addUsage(usage, understood.usage)
      if (scenes) usage = addUsage(usage, scenes.usage)
      rawAnalysis = { ...understood.output.analysis, ...scenes?.output }
      searchTopics = understood.output.searchTopics ?? []
    }

    const researchMs = Math.min(RESEARCH_TIMEOUT_MS, left() - AFTER_RESEARCH_MS)
    const needsEnrichment =
      !rawAnalysis.research?.length &&
      !rawAnalysis.knowledge?.length &&
      !rawAnalysis.hashtagsInUse?.length

    if (needsEnrichment) {
      const knowledgePromise = retrieveVideoKnowledge(input.ctx, {
        analysis: rawAnalysis,
        notes: input.notes,
        searchTopics
      })
      if (researchMs >= MIN_FIX_MS) {
        const [research, hashtagsInUse, knowledge] = await Promise.all([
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
          }),
          knowledgePromise
        ])
        usage = addUsage(usage, research.usage)
        rawAnalysis = {
          ...rawAnalysis,
          ...(research.notes.length > 0 && { research: research.notes }),
          ...(hashtagsInUse.length > 0 && { hashtagsInUse }),
          ...(knowledge.length > 0 && { knowledge })
        }
      } else {
        const knowledge = await knowledgePromise
        if (knowledge.length > 0) {
          rawAnalysis = { ...rawAnalysis, knowledge }
        }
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
  const frameCount = Math.max(
    input.pictures.length,
    input.media.frameTimes?.length ?? 0
  )
  const { analysis: verified, unverified } = verifiedAnalysis(
    rawAnalysis,
    frameCount,
    [input.notes, rawTranscript].filter(Boolean).join('\n')
  )
  // What is said goes with the analysis: the fix pass, the checks and
  // Regenerate read the same evidence (Stage 2 writing omits the raw transcript).
  const analysis: MediaAnalysis = {
    ...verified,
    ...(transcript && { transcript }),
    ...(fromReference && { fromReference: true }),
    ...(rawAnalysis.research && { research: rawAnalysis.research }),
    ...(rawAnalysis.hashtagsInUse && { hashtagsInUse: rawAnalysis.hashtagsInUse }),
    ...(rawAnalysis.knowledge && { knowledge: rawAnalysis.knowledge })
  }

  if (fromReference) {
    const written = await runSkill({
      stage: 'media_post',
      instructions,
      cacheInstructions: true,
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
    transcript: rawTranscript
  }
  // A post that retells an earlier one in other words: posts from media skip
  // the idea checks, and an account's posts about one product kept telling
  // the same moment (~/lib/diversity/post-repeats). One embedding call.
  const repeatsOf = (drafts: Array<MediaPostDraft | null>) =>
    Promise.all(
      drafts.map(post =>
        post && (post.hook || post.body)
          ? checkRepeat(
              post,
              earlierPostsOf(forFormat(input.ctx, post.formatId)),
              input.abortSignal
            )
          : null
      )
    )
  const repeatMessages = (repeat: RepeatCheck | null) =>
    repeat?.finding ? [repeat.finding.message] : []
  const repeats = await repeatsOf(posts)
  const deterministicProblems = posts.map((post, i) =>
    post.hook || post.body
      ? [...mediaPostProblems(post, check), ...repeatMessages(repeats[i] ?? null)]
      : []
  )

  // Separate semantic quality evaluation stage for video posts (skips short-video
  // multi-clip editing where speed is critical, or if budget is nearly spent).
  let semanticProblems: string[][] = posts.map(() => [])
  const evalMs = Math.min(EVAL_TIMEOUT_MS, left() - MIN_FIX_MS)
  if (
    fromReference &&
    evalMs >= MIN_EVAL_MS &&
    !input.abortSignal?.aborted
  ) {
    const reviewed = await evaluateMediaPosts({
      ctx: input.ctx,
      kind,
      analysis,
      notes: input.notes,
      drafts: posts.filter(p => Boolean(p.hook || p.body)),
      timeoutMs: evalMs,
      abortSignal: input.abortSignal
    })
    usage = addUsage(usage, reviewed.usage)
    semanticProblems = posts.map(post =>
      evaluationProblemsFor(evaluationFor(reviewed.evaluations, post.platform))
    )
  }

  const combinedProblems = posts.map((_, i) =>
    Array.from(new Set([...deterministicProblems[i]!, ...semanticProblems[i]!]))
  )
  const failing = posts.filter((_, i) => combinedProblems[i]!.length > 0)
  const fixMs = fromReference ? Math.min(FIX_TIMEOUT_MS, left()) : FIX_TIMEOUT_MS
  if (failing.length > 0 && fixMs >= MIN_FIX_MS && !input.abortSignal?.aborted) {
    try {
      const fixed = await runSkill({
        stage: 'media_post',
        instructions,
        cacheInstructions: true,
        prompt: buildFixPrompt(
          input.ctx,
          { kind, analysis, notes: input.notes },
          failing,
          failing.map(post => combinedProblems[posts.indexOf(post)]!)
        ),
        schema: FixSchema,
        timeoutMs: fixMs,
        maxRetries: 0,
        abortSignal: input.abortSignal
      })
      usage = addUsage(usage, fixed.usage)
      const rewrittenItems = fixed.output.posts
      const rewrites = posts.map(post => {
        const item = itemFor(rewrittenItems, post.platform)
        if (!item || !failing.includes(post)) return null
        const rewritten = toDraft(post.platform, post.formatId, item, {
          kind,
          voiceMaxHashtags
        })
        // Keep the alt text from the first pass when the rewrite dropped it.
        return { ...rewritten, altText: rewritten.altText || post.altText }
      })
      const rewriteRepeats = await repeatsOf(rewrites)
      posts = posts.map((post, i) => {
        const item = itemFor(rewrittenItems, post.platform)
        const next = rewrites[i]
        if (!item || !next) return post
        const keepNext =
          scoreOf(next, [
            ...mediaPostProblems(next, check),
            ...repeatMessages(rewriteRepeats[i] ?? null)
          ]) < scoreOf(post, combinedProblems[i]!)
        if (keepNext) {
          // Keep updated item metadata (angle / keyBenefits) for structured output.
          const idx = items.findIndex(
            existing =>
              existing.platform.trim().toLowerCase() === post.platform
          )
          if (idx >= 0) items[idx] = item
          return next
        }
        return post
      })
    } catch (err) {
      if (err instanceof SkillError) usage = addUsage(usage, err.usage)
      // The posts stay as written: the page shows what is too long.
      if (input.abortSignal?.aborted) throw err
      console.warn('Fixing media posts failed; keeping them as written:', err)
    }
  }

  const structuredPosts = posts.map(post => {
    const item = itemFor(items, post.platform)
    return toStructuredMediaPost(post, {
      summary: analysis.summary,
      contentAngle: item?.angle || analysis.strategy?.recommendedAngles[0]?.angle,
      keyBenefits:
        item?.keyBenefits && item.keyBenefits.length > 0
          ? item.keyBenefits
          : (analysis.strategy?.keyBenefits ?? [])
    })
  })

  return {
    analysis,
    posts,
    structuredPosts,
    ...(fromReference ? { searchTopics } : {}),
    reel,
    usage: usage ?? EMPTY_USAGE
  }
}
