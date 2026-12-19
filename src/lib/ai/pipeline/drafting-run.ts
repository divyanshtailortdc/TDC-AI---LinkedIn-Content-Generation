import { db } from '@/db'
import {
  ideasTable,
  postCitationsTable,
  postDraftsTable,
  postMediaTable,
  postSlidesTable,
  postVariantsTable,
  runStepsTable,
  runsTable,
  type Idea,
  type NewPostDraft,
  type NewPostSlide,
  type NewRunStep
} from '@/db/schema'
import { runStatusAfterDrafting, type DraftingRunStatus } from '@/lib/run-status'
import { and, desc, eq, inArray, isNotNull, ne } from 'drizzle-orm'
import { EMPTY_USAGE, getLanguageModel, type CallUsage } from '~/lib/ai'
import {
  runLinter,
  type LintFinding,
  type LintOptions
} from '~/lib/lint/run-linter'
import { DEFAULT_BRAND_THEME, LIKE_MY_POSTS } from '@/lib/brand/theme'
import {
  loadLookExamples,
  loadRecentLooks
} from '@/lib/visual-examples/store'
import {
  createMediaPlan,
  planHasImage,
  type MediaPlanResult
} from '~/lib/media'
import { loadBrandRendering } from '~/lib/media/brand-assets'
import { buildCarouselRows, spentBy } from '~/lib/carousel/service'
import { buildMediaBriefContext } from '~/lib/media/brief-context'
import { storeMediaImages } from '~/lib/media/image-store'
import {
  FAILED_MEDIA_STATUS,
  mediaPlanMetadata,
  priorVisualsOf
} from '~/lib/media/plan-record'
import { postCharCount, postFullText } from '@/lib/post-text'
import {
  buildFormatLintOptions,
  buildPostLintOptions,
  withoutMarkdown
} from './post-lint'
import { recheckPostText } from './post-recheck'
import { getPlatform, type PlatformId } from '@/lib/platforms'
import { isPublishingConfigured } from '@/lib/publishing/config'
import {
  cancelPendingPublications,
  hasLivePublication
} from '@/lib/publishing/publication-queries'
import {
  createVersion,
  ensureVersionSaved,
  findVersion,
  loadPickedVersions,
  lockPost,
  rewriteHow,
  type ReplacedBy
} from '@/lib/post-revisions'
import {
  regeneratesByPart,
  type RegeneratePart
} from '../skills/shared/regenerate-part'
import { pickedVersionText } from '../skills/shared/picked-versions'
import { harvestSignals } from '@/lib/learning/harvest'
import {
  collectBannedWords,
  loadIdeaContext,
  platformOf,
  recentCtasOf,
  resolveLinkPlacement,
  styleFor,
  withoutPost
} from '../context'
import { refreshRunTotals } from '../run-accounting'
import {
  DraftingStoppedError,
  markIdeaDrafted,
  releaseDraftingClaim
} from './drafting-claim'
import { existingPostFormats } from './idea-posts'
import { SkillError } from '../run-skill'
import { withAiSpend, withDraftSpend } from '../spend'
import { collectLinkSources } from '../skills/post-drafting/guard'
import {
  writeDraft,
  type DraftGenerationResult,
  type RegenerateRequest
} from '../skills/post-drafting'
import {
  writeVariant,
  type ApprovedSibling,
  type VariantDraft
} from '../skills/variant-drafting'
import { forFormat } from '../channel-context'
import {
  checkRepeat,
  draftGuidance,
  earlierPostsOf,
  postVariety,
  varietyLintOptions,
  withRepeat,
  type RepeatCheck
} from '../variety'
import { editMergedPost } from '../skills/merge-edit'
import { runLinkedInHumanizerLint } from '~/lib/linkedin-lint/humanizer'
import {
  isLinkedInJudgeEnabled,
  judgeLinkedInDraft,
  MAX_LINKEDIN_JUDGE_REVISIONS
} from '../skills/linkedin-judge'
import { addUsage } from '../usage'
import {
  cleanSkillUses,
  mergeSkillUses,
  postContentTypes,
  skillsUsedFor,
  type SkillChoice,
  type SkillUse
} from '@/lib/skill-library'
import type { GenerationContext } from '../context'
import type { DraftingDb } from './drafting-claim'
import { isVideoFormat, VIDEO_GENERATION_ENABLED } from '@/lib/video/formats'
import {
  carouselWording,
  cleanFormats,
  DEFAULT_FORMAT,
  FORMATS,
  canHaveImage,
  formatCharCount,
  formatOf,
  formatsToDraft,
  imageChosenFor,
  isCasualStyle,
  mediaChosenFor,
  needsImage,
  plannedMediaFormat,
  postTexts,
  resolveMediaFormat,
  splitThread,
  suggestsCarousel,
  supportsMediaFormat,
  toPlainText,
  type FormatId,
  type MediaFormat
} from '@/lib/formats'

/** LinkedIn posts in a casual or fun style get no generated graphic. */
const linkedInIsCasual = (ctx: GenerationContext) =>
  isCasualStyle(styleFor(ctx, 'linkedin'))

/**
 * A run's second half, per approved idea: run the post-drafting skill, lint
 * the draft against the platform rules (with one revision pass when a
 * blocking rule fails), plan the image, and save the draft for review.
 *
 * Each step is recorded once its work settles, never opened as "running"
 * first, so a crash cannot leave one stuck; its spend reaches the run's totals
 * straight away. The draft and everything hanging off it save in one go.
 *
 * An idea is drafted once: it is claimed before any model call and only the
 * caller holding the claim drafts it (see drafting-claim.ts).
 */

export interface DraftPostResult {
  draftId: string
  charCount: number
  lintErrorsCount: number
  status: string
}

/**
 * Drafts an idea this caller has already claimed (see drafting-claim): the
 * drafting queue claims a whole selection up front and drafts it later.
 */
export async function draftClaimedIdeaOrRelease(
  ideaId: string
): Promise<DraftPostResult> {
  try {
    return await draftClaimedIdea(ideaId)
  } catch (err) {
    // Hands the idea back so it can be drafted again. After the post is saved
    // the idea is drafted and this changes nothing.
    await releaseDraftingClaim(db, ideaId).catch(releaseErr =>
      console.error(`Could not release drafting claim on ${ideaId}:`, releaseErr)
    )
    throw err
  }
}

const STEP_FOR_STATUS = {
  awaiting_idea_approval: 2,
  drafting: 2,
  completed: 3
} as const

/**
 * Sets the run's status from where its ideas now stand. A failed run keeps
 * its status: only the drafting-time statuses are moved.
 */
async function updateRunAfterDrafting(
  runId: string,
  options: {
    batchRunning: boolean
    /** Run statuses this may overwrite; the default is all drafting-time ones. */
    onlyFrom?: DraftingRunStatus[]
  }
) {
  const runIdeas = await db
    .select({ status: ideasTable.status })
    .from(ideasTable)
    .where(eq(ideasTable.runId, runId))
  const status = runStatusAfterDrafting(runIdeas.map(i => i.status), {
    batchRunning: options.batchRunning
  })
  await db
    .update(runsTable)
    .set({
      status,
      currentStep: STEP_FOR_STATUS[status],
      totalSteps: 3
    })
    .where(
      and(
        eq(runsTable.id, runId),
        inArray(
          runsTable.status,
          options.onlyFrom ?? ['drafting', 'awaiting_idea_approval', 'completed']
        )
      )
    )
}

/**
 * Called when a drafting request ends, successfully or not. Ideas it did not
 * get to (a failure part-way, or a claim it released) are back to approved, so
 * the run returns to awaiting approval instead of staying on "drafting".
 */
export async function settleRunAfterDrafting(runId: string) {
  await updateRunAfterDrafting(runId, { batchRunning: false })
}

/**
 * Called when an idea of the run is approved or rejected. A run that is
 * "drafting" is left alone: a batch is working through its ideas, and between
 * one idea finishing and the next being claimed none reads "drafting", so
 * settling then would show "Create posts" mid-batch. The batch settles the run
 * itself when it ends. The status check is part of the update, so a batch that
 * starts meanwhile is not overwritten either.
 */
export async function settleRunAfterIdeaDecision(runId: string) {
  await updateRunAfterDrafting(runId, {
    batchRunning: false,
    onlyFrom: ['awaiting_idea_approval', 'completed']
  })
}

/** Saves a settled step and brings the run's totals up to date with it. */
type RecordStep = (step: Omit<NewRunStep, 'runId'>) => Promise<void>

function stepRecorder(runId: string | null): RecordStep {
  return async step => {
    if (!runId) return
    await db.insert(runStepsTable).values({ ...step, runId })
    await refreshRunTotals(runId)
  }
}

/**
 * One post, written, checked and ready to save. Everything that needs the
 * network (the model, the image store) is done; saving is one transaction.
 */
interface PreparedPost {
  formatId: FormatId
  values: NewPostDraft & { id: string }
  alternateHooks: string[]
  /** The image and the row recording it: LinkedIn posts and picture formats (an Instagram post). */
  media: {
    plan: MediaPlanResult
    mode: 'ai_generated' | 'stock'
    stored: Awaited<ReturnType<typeof storeMediaImages>>
  } | null
  /** A carousel's slides, drawn and stored under the post's id. */
  slides: NewPostSlide[] | null
  lintErrorsCount: number
}

const blockingCount = (findings: LintFinding[]) =>
  findings.filter(f => f.severity === 'error' && !f.passed).length

const failedCount = (findings: LintFinding[]) => findings.filter(f => !f.passed).length

/**
 * Generate from versions: the merged post's last edit (../skills/merge-edit),
 * which takes out what it says twice. Checked again as the post now reads,
 * and kept only when the checks find no more wrong with it than before;
 * otherwise the post stays as written. Nothing happens for other posts.
 */
async function editFromVersions<
  D extends { hook: string; body: string; cta?: string | null }
>(
  options: PrepareOptions,
  ctx: GenerationContext,
  formatId: FormatId,
  written: { draft: D; lintFindings: LintFinding[]; repeat: RepeatCheck },
  recheck: (draft: D) => Promise<{ lintFindings: LintFinding[]; repeat: RepeatCheck }>
): Promise<typeof written & { edited: boolean; usage: CallUsage }> {
  if (!options.regenerate?.versions?.length) {
    return { ...written, edited: false, usage: EMPTY_USAGE }
  }
  const { text, usage } = await editMergedPost({ ctx, formatId, text: written.draft })
  if (!text) return { ...written, edited: false, usage }
  const draft: D = {
    ...written.draft,
    hook: text.hook,
    body: text.body,
    // A post without an ask keeps its empty value as it was (null or '').
    cta: written.draft.cta ? text.cta : written.draft.cta
  }
  const checked = await recheck(draft)
  if (
    blockingCount(checked.lintFindings) > blockingCount(written.lintFindings) ||
    failedCount(checked.lintFindings) > failedCount(written.lintFindings)
  ) {
    console.warn('The edit of the merged post failed more checks; keeping it as written.')
    return { ...written, edited: false, usage }
  }
  return { draft, ...checked, edited: true, usage }
}

/**
 * Markdown the linter blocks on is taken out in code before any revision:
 * a model redraft for it is a whole second post at full price. Kept only
 * when it leaves fewer blocking findings; what is left goes to the revision.
 */
function clearMarkdown<
  D extends { hook: string; body: string; cta?: string | null; firstComment?: string | null }
>(
  draft: D,
  findings: LintFinding[],
  lintOptions: (d: D) => LintOptions
): { draft: D; lintFindings: LintFinding[] } {
  const leaks = findings.some(
    f => f.rule === 'no_markdown_leakage' && f.severity === 'error' && !f.passed
  )
  if (!leaks) return { draft, lintFindings: findings }
  const cleaned = withoutMarkdown(draft)
  const cleanedFindings = runLinter(lintOptions(cleaned))
  return blockingCount(cleanedFindings) < blockingCount(findings)
    ? { draft: cleaned, lintFindings: cleanedFindings }
    : { draft, lintFindings: findings }
}

/**
 * The reviewer's own words for a post: what they asked a rewrite to change,
 * and this idea's posts they approved. Links in them are theirs to use.
 */
const reviewerTexts = (options: PrepareOptions): string[] => [
  options.regenerate?.instruction ?? '',
  ...pickedTexts(options),
  ...(options.approvedSiblings ?? []).map(s => s.text)
]

/**
 * Generate from versions: the post's own earlier texts, edits included. The
 * new version keeps their facts, so the checks read them as the author's
 * (LintOptions.ownTexts).
 */
const pickedTexts = (options: PrepareOptions): string[] =>
  (options.regenerate?.versions ?? []).map(pickedVersionText)

/**
 * A rewrite the reviewer steered, by saying what to change or by picking
 * versions to write from: it is not asked for another opening style.
 */
const steeredRewrite = (options: PrepareOptions): boolean =>
  Boolean(options.regenerate?.instruction || options.regenerate?.versions?.length)

/** How a post is prepared: from scratch, or as a new version of one. */
interface PrepareOptions {
  /** Rewrite an existing post, with what the reviewer wants changed. */
  regenerate?: RegenerateRequest
  /** False: text only, no image (a regenerate keeps the post's image). */
  withMedia?: boolean
  /** How this idea's posts on other platforms already open (other formats only). */
  siblingOpenings?: string[]
  /** This idea's posts the reviewer approved on other platforms (other formats only). */
  approvedSiblings?: ApprovedSibling[]
  /**
   * What goes out with the text: a rewrite keeps the post's own. Absent for
   * a new post, which plans its own (plannedMediaFormat).
   */
  mediaFormat?: MediaFormat
  /**
   * A new post's media as chosen in Create posts (mediaChosenFor): written
   * for, and never turned into a carousel on its own. Absent: planned.
   */
  chosenMedia?: MediaFormat
  /**
   * The id a new post is saved under, made before its first model call so
   * every call writing it is charged to it (withDraftSpend). One is made when
   * absent.
   */
  draftId?: string
  /**
   * Called with the post's hook once its text is written and checked, before
   * its slides or image are made: the formats that only need how it opens
   * can start then rather than after its media.
   */
  onWritten?: (hook: string) => void
}

/** A new post's id, and its model calls tagged with it (each post shows its cost). */
function asNewPost<T>(work: (draftId: string) => Promise<T>): Promise<T> {
  const draftId = crypto.randomUUID()
  return withDraftSpend(draftId, () => work(draftId))
}

/**
 * A new post's carousel: its slides written beside its caption, drawn in
 * the brand and stored under the id the post will be saved with. Never
 * throws: null when no carousel could be made (the post then gets a single
 * image, or none), with the reason on the run step.
 */
async function makeCarousel(
  ctx: GenerationContext,
  idea: Idea,
  formatId: FormatId,
  caption: string,
  recordStep: RecordStep,
  /** The id the post will be saved with; a new one when absent. */
  draftId: string = crypto.randomUUID()
): Promise<{ draftId: string; slides: NewPostSlide[] } | null> {
  const start = Date.now()
  const label = FORMATS[formatId].label
  try {
    const built = await buildCarouselRows({
      ctx,
      idea,
      formatId,
      caption,
      brand: await loadBrandRendering(ctx.account.id, ctx.brand ?? DEFAULT_BRAND_THEME),
      draftId
    })
    await recordStep({
      stage: 'media',
      status: 'completed',
      startedAt: new Date(start),
      completedAt: new Date(),
      durationMs: Date.now() - start,
      requestSummary: `Carousel of ${built.rows.length} slides for the ${label}`,
      tokens: built.usage.totalTokens,
      costUsd: built.usage.costUsd.toFixed(4),
      responseJson: {
        mode: 'carousel',
        formatId,
        slides: built.rows.length,
        issues: built.issues,
        usage: built.usage
      }
    })
    return { draftId, slides: built.rows }
  } catch (err) {
    const usage = spentBy(err)
    const message = err instanceof Error ? err.message : 'The slides could not be made.'
    console.warn(`The carousel for the ${label} of idea ${idea.id} was not made: ${message}`)
    await recordStep({
      stage: 'media',
      status: 'failed',
      startedAt: new Date(start),
      completedAt: new Date(),
      durationMs: Date.now() - start,
      requestSummary: `Carousel for the ${label}`,
      error: message,
      tokens: usage.totalTokens,
      costUsd: usage.costUsd.toFixed(4),
      responseJson: { mode: 'carousel', formatId, usage }
    })
    return null
  }
}

/**
 * What a new or rewritten post in `formatId` is told about its idea's posts
 * in other formats: how they open, so it opens differently, and the text of
 * those the reviewer approved, so it keeps their argument and facts.
 */
async function siblingsOf(
  ideaId: string,
  formatId: FormatId
): Promise<Required<Pick<PrepareOptions, 'siblingOpenings' | 'approvedSiblings'>>> {
  const rows = await db
    .select({
      hook: postDraftsTable.hook,
      body: postDraftsTable.body,
      cta: postDraftsTable.cta,
      status: postDraftsTable.status,
      formatId: postDraftsTable.formatId
    })
    .from(postDraftsTable)
    .where(
      and(eq(postDraftsTable.ideaId, ideaId), ne(postDraftsTable.formatId, formatId))
    )
  return {
    siblingOpenings: rows.map(r => r.hook.trim()).filter(Boolean),
    approvedSiblings: rows
      .filter(r => r.status === 'approved')
      .map(r => {
        const format = formatOf(r.formatId)
        const text =
          FORMATS[format].structure === 'thread'
            ? splitThread(r.hook, r.body).map(toPlainText).join('\n---\n')
            : [r.hook, r.body, r.cta]
                .map(part => toPlainText(part).trim())
                .filter(Boolean)
                .join('\n\n')
        return { formatId: format, text }
      })
      .filter(s => s.text)
  }
}

/**
 * The LinkedIn post, written exactly as it always was: the post-drafting
 * skill, the checks with one revision pass, then the image.
 */
async function prepareLinkedInPost(
  ctx: GenerationContext,
  idea: Idea,
  recordStep: RecordStep,
  options: PrepareOptions = {}
): Promise<PreparedPost> {
  const constraints = ctx.prefs.constraints
  const handle = getLanguageModel('drafting')
  const draftStart = Date.now()

  // Kept apart so each lands on its own run step: the draft, the optional
  // revision pass, and the media plan are separate spend.
  let draftUsage: CallUsage = EMPTY_USAGE
  let revisionUsage: CallUsage = EMPTY_USAGE

  /** A failed draft still spent tokens; recording them keeps run totals true. */
  const recordDraftStep = (error: string | null) =>
    recordStep({
      stage: 'drafting',
      status: error ? 'failed' : 'completed',
      startedAt: new Date(draftStart),
      completedAt: new Date(),
      durationMs: Date.now() - draftStart,
      requestSummary: options.regenerate
        ? `Regenerating the LinkedIn post for "${idea.title || idea.hook}"`
        : `Drafting "${idea.title || idea.hook}"`,
      error,
      tokens: draftUsage.totalTokens,
      costUsd: draftUsage.costUsd.toFixed(4),
      responseJson: { model: handle?.modelId ?? null, usage: draftUsage }
    })

  // What Create posts chose, else a carousel when the idea asks for one; the
  // caption is written for it.
  const planned =
    options.mediaFormat ?? options.chosenMedia ?? plannedMediaFormat(DEFAULT_FORMAT, idea)
  // A rewrite and chosen media are never switched to a carousel below, so
  // such a post is told up front not to promise slides.
  const mediaFixed = !!options.regenerate || !!options.chosenMedia

  let draft: DraftGenerationResult
  try {
    const written = await writeDraft(
      { ctx, idea, mediaFormat: planned, mediaFixed },
      undefined,
      options.regenerate
    )
    draftUsage = written.usage
    draft = written.draft
  } catch (err: any) {
    if (err instanceof SkillError) draftUsage = err.usage
    const message = err?.message || 'Draft generation failed'
    await recordDraftStep(message)
    throw new Error(message)
  }
  await recordDraftStep(null)

  // A new post whose caption tells readers to swipe gets the slides it
  // promises. A rewrite keeps the post's own media, and a post whose media
  // was chosen keeps it (the checks have a "swipe" removed instead).
  let mediaFormat: MediaFormat = planned
  if (
    !options.regenerate &&
    !options.chosenMedia &&
    planned !== 'carousel' &&
    carouselWording(postFullText(draft))
  ) {
    mediaFormat = 'carousel'
  }

  // ------------------------------------------------------------------- lint
  // Only at drafting time: when a post is edited later its own ask is already
  // in the history and would be flagged as a repeat of itself.
  const recentCtas = recentCtasOf(ctx)
  const linkSources = collectLinkSources(ctx, idea, reviewerTexts(options))
  const platform = platformOf(ctx).id
  const variety = varietyLintOptions(ctx, platform, { ideaId: idea.id })
  const ownTexts = pickedTexts(options)
  const lintOptions = (d: DraftGenerationResult): LintOptions => ({
    ...buildPostLintOptions(ctx, idea, d),
    ownTexts,
    linkSources,
    recentCtas,
    ...variety,
    mediaFormat
  })
  // Earlier posts of other ideas it must not retell (~/lib/diversity/post-repeats).
  const earlier = earlierPostsOf(ctx, { ideaId: idea.id })

  const lintStart = Date.now()
  let lintFindings: LintFinding[] = runLinter(lintOptions(draft))
  let revised = false
  ;({ draft, lintFindings } = clearMarkdown(draft, lintFindings, lintOptions))
  let repeat = await checkRepeat(draft, earlier)
  const firstRepeat = repeat
  lintFindings = withRepeat(lintFindings, repeat)

  // ------------------------------------------------ LinkedIn humanizer & revision
  // Automatic deterministic anti-AI humanizer check for LinkedIn posts only
  // (non-LinkedIn formats use draftVariant and never run this). Zero extra AI
  // cost unless a severe issue (or opt-in judge) triggers up to 2 revisions.
  const humanizerOpts = {
    allowBodyLink: resolveLinkPlacement(ctx.primaryGoal) === 'body',
    hasSuppliedPersonalStory: Boolean(
      options.regenerate?.instruction || ctx.samplePosts.length > 0
    )
  }
  let humanizer = runLinkedInHumanizerLint(postFullText(draft), humanizerOpts)
  let judgeRan = false
  let judgeVerdict: Awaited<ReturnType<typeof judgeLinkedInDraft>>['verdict'] | null =
    null
  let revisionsUsed = 0
  const judgeEnabled = isLinkedInJudgeEnabled(ctx.prefs)

  if (judgeEnabled) {
    try {
      const judged = await judgeLinkedInDraft({
        ctx,
        draftText: postFullText(draft),
        evidenceSummary: (idea.supportingEvidence || [])
          .map(e => `${e.claim}${e.sourceUrl ? ` (${e.sourceUrl})` : ''}`)
          .join('\n'),
        precomputedHumanizer: humanizer
      })
      judgeRan = true
      judgeVerdict = judged.verdict
    } catch (err) {
      console.warn('Opt-in LinkedIn judge failed; continuing with deterministic checks:', err)
    }
  }

  const blocking = lintFindings.filter(f => f.severity === 'error' && !f.passed)
  let currentBlockingCount = blocking.length
  let currentSevereCount = humanizer.severe.length
  const needsHumanizerRevision =
    humanizer.severe.length > 0 ||
    humanizer.mild.length > 5 ||
    Boolean(judgeVerdict && !judgeVerdict.passesTarget)

  if (blocking.length > 0 || needsHumanizerRevision) {
    const evidenceSummary = (idea.supportingEvidence || [])
      .map(e => `${e.claim}${e.sourceUrl ? ` (${e.sourceUrl})` : ''}`)
      .join('\n')

    while (revisionsUsed < MAX_LINKEDIN_JUDGE_REVISIONS) {
      const activeBlocking = lintFindings.filter(
        f => f.severity === 'error' && !f.passed
      )
      const activeIssues = [
        ...activeBlocking.map(f => f.message),
        ...humanizer.severe.map(i => `[SEVERE ${i.code}] ${i.message}`),
        ...(humanizer.mild.length > 5
          ? humanizer.mild.slice(0, 6).map(i => `[MILD ${i.code}] ${i.message}`)
          : []),
        ...(judgeVerdict
          ? [
              ...judgeVerdict.severe.map(
                i => `[JUDGE SEVERE] ${i.message}${i.suggestedFix ? ` Fix: ${i.suggestedFix}` : ''}`
              ),
              ...judgeVerdict.mild.slice(0, 4).map(i => `[JUDGE MILD] ${i.message}`)
            ]
          : [])
      ]
      if (activeIssues.length === 0) break

      try {
        revisionsUsed++
        const revision = await writeDraft(
          { ctx, idea, mediaFormat, mediaFixed: true },
          { previous: draft, failedChecks: activeIssues },
          // A rewrite from picked versions is fixed with them in sight.
          options.regenerate
        )
        revisionUsage = addUsage(revisionUsage, revision.usage)
        const revisedRepeat = await checkRepeat(revision.draft, earlier)
        const revisedFindings = withRepeat(
          runLinter(lintOptions(revision.draft)),
          revisedRepeat
        )
        const revisedHumanizer = runLinkedInHumanizerLint(
          postFullText(revision.draft),
          humanizerOpts
        )
        const revisedBlocking = blockingCount(revisedFindings)
        const improved =
          revisedBlocking < currentBlockingCount ||
          (revisedBlocking === currentBlockingCount &&
            revisedHumanizer.severe.length < currentSevereCount) ||
          (revisedBlocking === currentBlockingCount &&
            revisedHumanizer.severe.length === currentSevereCount &&
            revisedHumanizer.score > humanizer.score)

        if (improved) {
          draft = revision.draft
          lintFindings = revisedFindings
          repeat = revisedRepeat
          humanizer = revisedHumanizer
          currentBlockingCount = revisedBlocking
          currentSevereCount = revisedHumanizer.severe.length
          revised = true
        } else {
          break
        }

        if (judgeEnabled) {
          try {
            const rejudged = await judgeLinkedInDraft({
              ctx,
              draftText: postFullText(draft),
              evidenceSummary,
              precomputedHumanizer: humanizer
            })
            judgeVerdict = rejudged.verdict
            if (judgeVerdict.passesTarget && currentBlockingCount === 0) break
          } catch (err) {
            console.warn('Opt-in LinkedIn re-judge failed:', err)
            break
          }
        } else if (currentBlockingCount === 0 && humanizer.passesTarget) {
          break
        }
      } catch (err) {
        // The revision call is a full second draft; a failed one still cost.
        if (err instanceof SkillError) revisionUsage = addUsage(revisionUsage, err.usage)
        console.warn('Revision pass failed; keeping the best draft so far:', err)
        break
      }
    }
  }

  // Written from picked versions: one last edit takes out what it says twice.
  const edit = await editFromVersions(
    options,
    ctx,
    DEFAULT_FORMAT,
    { draft, lintFindings, repeat },
    async d => {
      const editedRepeat = await checkRepeat(d, earlier)
      return { lintFindings: withRepeat(runLinter(lintOptions(d)), editedRepeat), repeat: editedRepeat }
    }
  )
  ;({ draft, lintFindings, repeat } = edit)
  const checkUsage = addUsage(revisionUsage, edit.usage)

  await recordStep({
    stage: 'linting',
    status: 'completed',
    startedAt: new Date(lintStart),
    completedAt: new Date(),
    durationMs: Date.now() - lintStart,
    requestSummary: `${
      revised
        ? 'Checked platform rules, then revised once to clear blocking findings'
        : 'Checked platform rules, character limits, guardrails and citations'
    }${edit.edited ? ', then edited out repeats' : ''}`,
    tokens: checkUsage.totalTokens,
    costUsd: checkUsage.costUsd.toFixed(4),
    responseJson: {
      revised,
      revisionsUsed,
      // The revision pass is a full second draft call; its cost belongs here.
      revisionAttempted: revisionUsage.calls > 0,
      edited: edit.edited,
      failed: lintFindings.filter(f => !f.passed).map(f => f.rule),
      errors: blockingCount(lintFindings),
      humanizer: {
        score: humanizer.score,
        passesTarget: humanizer.passesTarget,
        severeCount: humanizer.severe.length,
        mildCount: humanizer.mild.length,
        hookFormula: humanizer.hookClassification.formulaId,
        needsHumanReview: Array.from(
          new Set([
            ...humanizer.needsHumanReview,
            ...(judgeVerdict?.needsHumanReview ?? [])
          ])
        ),
        judgeRan,
        judgePassesTarget: judgeVerdict?.passesTarget ?? null
      },
      usage: checkUsage
    }
  })

  const variantLimit = Math.max(1, Math.min(constraints.variants_per_post, 5))
  const prepared = (
    draftId: string,
    media: PreparedPost['media'],
    slides: NewPostSlide[] | null = null
  ): PreparedPost => ({
    formatId: DEFAULT_FORMAT,
    values: {
      id: draftId,
      accountId: ctx.account.id,
      ideaId: idea.id,
      platform: platformOf(ctx).id,
      // Set only for a carousel; every other post follows its image.
      mediaFormat: slides ? 'carousel' : undefined,
      skillsUsed: postSkillsUsed(ctx, platformOf(ctx).id, slides ? 'carousel' : mediaFormat, {
        image: Boolean(media)
      }),
      hook: draft.hook,
      body: draft.body,
      originalHook: draft.hook,
      originalBody: draft.body,
      cta: draft.cta,
      firstComment: draft.firstComment || null,
      hashtags: draft.hashtags,
      format: idea.format || 'thought_leadership',
      formatId: DEFAULT_FORMAT,
      formatVersion: FORMATS[DEFAULT_FORMAT].version,
      charCount: postCharCount(draft),
      selfScores: draft.selfScores,
      selfFlags: draft.selfFlags,
      lintFindings,
      guidance: draftGuidance(
        ctx,
        platform,
        steeredRewrite(options) ? null : postVariety(ctx, idea, platform),
        draft.hook,
        repeat,
        firstRepeat
      ),
      status: 'awaiting_review'
    },
    alternateHooks: (draft.alternateHooks || []).slice(0, variantLimit),
    media,
    slides,
    lintErrorsCount: blockingCount(lintFindings)
  })
  const newId = options.draftId ?? crypto.randomUUID()
  if (options.withMedia === false) return prepared(newId, null)
  if (mediaFormat === 'carousel') {
    const carousel = await makeCarousel(
      ctx,
      idea,
      DEFAULT_FORMAT,
      postFullText(draft),
      recordStep,
      newId
    )
    if (carousel) return prepared(carousel.draftId, null, carousel.slides)
    // No slides: the post gets a single image, and its caption is checked
    // again for promising slides it no longer has.
    mediaFormat = 'image'
    lintFindings = withRepeat(runLinter(lintOptions(draft)), repeat)
  }
  const { draftId, media } = await planPostImage(
    ctx,
    idea,
    DEFAULT_FORMAT,
    postFullText(draft),
    recordStep,
    undefined,
    newId
  )
  return prepared(draftId, media)
}

/**
 * A new post's image: designed from its text, in the brand colours with the
 * logo (or a stock photo when the idea asks for one), and stored under the id
 * the post will be saved with. Never throws: a failure leaves the post text
 * only, with the reason recorded for the review screen.
 */
async function planPostImage(
  ctx: GenerationContext,
  idea: Idea,
  /** Its format: the image is made in that format's shape (imageShape). */
  formatId: FormatId,
  postText: string,
  recordStep: RecordStep,
  /** The post's own picture idea (an Instagram post's visualIdea). */
  visualIdea?: string,
  /** The id the post will be saved with; a new one when absent. */
  draftId: string = crypto.randomUUID()
): Promise<{ draftId: string; media: NonNullable<PreparedPost['media']> }> {
  // ------------------------------------------------------------------ media
  const suggested = (idea.suggestedMedia || {}) as {
    mode?: 'ai_generated' | 'stock' | 'none'
    brief?: string
  }
  // Every post starts with an image designed from its own text, in the brand
  // colours with the logo; the reviewer can replace or remove it on the
  // review screen. An idea that asks for a stock photo gets one instead.
  const mediaMode = suggested.mode === 'stock' ? 'stock' : 'ai_generated'

  // The brand is read while the recent images are; awaited below, where a
  // failure leaves the post text only as before.
  const brandJob = loadBrandRendering(
    ctx.account.id,
    ctx.brand ?? DEFAULT_BRAND_THEME
  )
  brandJob.catch(() => {})
  let previousVersions = undefined
  if (mediaMode === 'ai_generated') {
    try {
      const recentMediaRows = await db
        .select({
          status: postMediaTable.status,
          version: postMediaTable.version,
          promptOrQuery: postMediaTable.promptOrQuery,
          metadata: postMediaTable.metadata
        })
        .from(postMediaTable)
        .innerJoin(
          postDraftsTable,
          eq(postMediaTable.draftId, postDraftsTable.id)
        )
        .where(
          and(
            eq(postDraftsTable.accountId, ctx.account.id),
            eq(postMediaTable.status, 'active')
          )
        )
        .orderBy(desc(postMediaTable.createdAt))
        .limit(4)
      previousVersions = priorVisualsOf(recentMediaRows)
    } catch {
      // Best-effort history lookup
    }
  }

  const mediaStart = Date.now()
  // A post is never lost to its image: a failure leaves it text only, with
  // the reason shown on the review screen.
  let mediaPlan: MediaPlanResult
  try {
    const brandRendering = await brandJob
    // Like my posts follows the identity's example posts for this platform;
    // without them it draws in the default style.
    const platformId = FORMATS[formatId].platform
    const likeMyPosts =
      mediaMode === 'ai_generated' &&
      brandRendering.theme.visualStyle === LIKE_MY_POSTS
    // The looks of the account's latest posts here, so this one differs
    // from them; they stand in for previousVersions, which are other posts'.
    // Read alongside the examples, and used only when there are some.
    const [examples, latestLooks] = likeMyPosts
      ? await Promise.all([
          loadLookExamples(ctx.account.id, platformId).catch(err => {
            console.warn('The example posts could not be loaded:', err)
            return []
          }),
          loadRecentLooks(ctx.account.id, platformId).catch(err => {
            console.warn('The latest looks could not be loaded:', err)
            return []
          })
        ])
      : [[], []]
    const recentLooks = examples.length ? latestLooks : []
    mediaPlan = await createMediaPlan({
      mode: mediaMode,
      postText,
      shape: FORMATS[formatId].imageShape,
      // Briefed for the post's own platform, so a fun Instagram post gets a
      // playful picture, not LinkedIn's style.
      context: buildMediaBriefContext(
        { ...ctx, platform: getPlatform(FORMATS[formatId].platform) },
        idea
      ),
      brand: brandRendering,
      platform: platformId,
      examples,
      previousVersions: examples.length ? undefined : previousVersions,
      recentLooks,
      // The post's own picture idea when it has one, else the idea's visual
      // direction, written at ideation.
      direction: visualIdea || suggested.brief || undefined
    })
  } catch (err) {
    mediaPlan = {
      mode: 'none',
      error: err instanceof Error ? err.message : 'The image could not be made.'
    }
  }

  await recordStep({
    stage: 'media',
    status: planHasImage(mediaPlan) ? 'completed' : 'failed',
    startedAt: new Date(mediaStart),
    completedAt: new Date(),
    durationMs: Date.now() - mediaStart,
    requestSummary: `Media plan (${mediaPlan.mode})`,
    error: planHasImage(mediaPlan)
      ? null
      : mediaPlan.error || 'No image produced',
    tokens: mediaPlan.usage?.totalTokens ?? 0,
    costUsd: (mediaPlan.usage?.costUsd ?? 0).toFixed(4),
    responseJson: {
      mode: mediaPlan.mode,
      relevanceScore: mediaPlan.relevanceScore,
      concept: mediaPlan.mediaBrief?.primaryConcept,
      imageAttempts: mediaPlan.imageAttempts ?? 0,
      model: mediaPlan.modelId,
      review: mediaPlan.review,
      logo: mediaPlan.logo,
      usage: mediaPlan.usage ?? EMPTY_USAGE
    }
  })

  // ---------------------------------------------------------------- prepare
  // The draft's id is chosen before its image is made, so the image can be
  // uploaded under it before the transaction, which should not wait on the
  // network.
  const storedImages = await storeMediaImages(draftId, mediaPlan)

  return {
    draftId,
    media: { plan: mediaPlan, mode: mediaMode, stored: storedImages }
  }
}

/**
 * A post in any other format: the variant-drafting skill, the format's
 * checks with one revision pass. A format that is a picture with its caption
 * (an Instagram post) then gets its picture, as a LinkedIn post does; the
 * others have none, and the reviewer can add one.
 */
async function prepareFormatPost(
  ctx: GenerationContext,
  idea: Idea,
  formatId: FormatId,
  recordStep: RecordStep,
  options: PrepareOptions = {}
): Promise<PreparedPost> {
  const spec = FORMATS[formatId]
  const handle = getLanguageModel('drafting')
  const draftStart = Date.now()
  let draftUsage: CallUsage = EMPTY_USAGE
  let revisionUsage: CallUsage = EMPTY_USAGE

  const recordDraftStep = (error: string | null) =>
    recordStep({
      stage: 'drafting',
      status: error ? 'failed' : 'completed',
      startedAt: new Date(draftStart),
      completedAt: new Date(),
      durationMs: Date.now() - draftStart,
      requestSummary: `${options.regenerate ? 'Regenerating' : 'Drafting'} the ${spec.label} for "${idea.title || idea.hook}"`,
      error,
      tokens: draftUsage.totalTokens,
      costUsd: draftUsage.costUsd.toFixed(4),
      responseJson: { model: handle?.modelId ?? null, usage: draftUsage, formatId }
    })

  // What goes out with the text: what Create posts chose, else the idea's
  // carousel, or the format's default. A new single-image post not chosen
  // so may become a carousel if the writer finds the idea is best told as
  // slides.
  const planned = options.mediaFormat ?? options.chosenMedia ?? plannedMediaFormat(formatId, idea)
  const mayChooseCarousel =
    !options.regenerate &&
    !options.chosenMedia &&
    planned === 'image' &&
    supportsMediaFormat(formatId, 'carousel')

  let draft: VariantDraft
  try {
    const written = await writeVariant(
      {
        ctx,
        idea,
        formatId,
        siblingOpenings: options.siblingOpenings,
        approvedSiblings: options.approvedSiblings,
        media: { format: planned, mayChooseCarousel }
      },
      undefined,
      options.regenerate
    )
    draftUsage = written.usage
    draft = written.draft
  } catch (err: any) {
    if (err instanceof SkillError) draftUsage = err.usage
    const message = err?.message || `The ${spec.label} could not be written`
    await recordDraftStep(message)
    throw new Error(message)
  }
  await recordDraftStep(null)

  // A carousel when the writer asked for one in its visual idea, or its
  // caption tells readers to swipe, and the format takes one. A rewrite
  // keeps the post's own media, and so does a post whose media was chosen.
  const visualIdeaOf = (d: VariantDraft) => {
    const value = (d.payload as { visualIdea?: unknown } | null)?.visualIdea
    return typeof value === 'string' ? value : ''
  }
  let mediaFormat: MediaFormat = planned
  if (
    !options.regenerate &&
    !options.chosenMedia &&
    planned !== 'carousel' &&
    supportsMediaFormat(formatId, 'carousel') &&
    (suggestsCarousel(visualIdeaOf(draft)) ||
      carouselWording(postTexts(formatId, draft).join('\n')))
  ) {
    mediaFormat = 'carousel'
  }

  const formatCtx = forFormat(ctx, formatId)
  const recentCtas = recentCtasOf(formatCtx)
  const linkSources = collectLinkSources(formatCtx, idea, reviewerTexts(options))
  const variety = varietyLintOptions(formatCtx, spec.platform, { ideaId: idea.id })
  const ownTexts = pickedTexts(options)
  const lintOptions = (d: VariantDraft): LintOptions => ({
    ...buildFormatLintOptions(ctx, formatId, idea, d),
    ownTexts,
    linkSources,
    recentCtas,
    ...variety,
    mediaFormat
  })
  // This format's earlier posts of other ideas, which it must not retell.
  const earlier = earlierPostsOf(formatCtx, { ideaId: idea.id })

  const lintStart = Date.now()
  let lintFindings = runLinter(lintOptions(draft))
  let revised = false
  ;({ draft, lintFindings } = clearMarkdown(draft, lintFindings, lintOptions))
  let repeat = await checkRepeat(draft, earlier)
  const firstRepeat = repeat
  lintFindings = withRepeat(lintFindings, repeat)
  const blocking = lintFindings.filter(f => f.severity === 'error' && !f.passed)
  if (blocking.length > 0) {
    try {
      const revision = await writeVariant(
        {
          ctx,
          idea,
          formatId,
          siblingOpenings: options.siblingOpenings,
          approvedSiblings: options.approvedSiblings,
          media: { format: mediaFormat }
        },
        { previous: draft, failedChecks: blocking.map(f => f.message) },
        // A rewrite from picked versions is fixed with them in sight.
        options.regenerate
      )
      revisionUsage = revision.usage
      const revisedRepeat = await checkRepeat(revision.draft, earlier)
      const revisedFindings = withRepeat(runLinter(lintOptions(revision.draft)), revisedRepeat)
      if (blockingCount(revisedFindings) < blocking.length) {
        draft = revision.draft
        lintFindings = revisedFindings
        repeat = revisedRepeat
        revised = true
      }
    } catch (err) {
      if (err instanceof SkillError) revisionUsage = err.usage
      console.warn(`Revision of the ${spec.label} failed; keeping the first draft:`, err)
    }
  }

  // Written from picked versions: one last edit takes out what it says twice.
  const edit = await editFromVersions(
    options,
    ctx,
    formatId,
    { draft, lintFindings, repeat },
    async d => {
      const editedRepeat = await checkRepeat(d, earlier)
      return { lintFindings: withRepeat(runLinter(lintOptions(d)), editedRepeat), repeat: editedRepeat }
    }
  )
  ;({ draft, lintFindings, repeat } = edit)
  const checkUsage = addUsage(revisionUsage, edit.usage)

  await recordStep({
    stage: 'linting',
    status: 'completed',
    startedAt: new Date(lintStart),
    completedAt: new Date(),
    durationMs: Date.now() - lintStart,
    requestSummary: `${
      revised
        ? `Checked the ${spec.label} against its platform rules, then revised it once`
        : `Checked the ${spec.label} against its platform rules`
    }${edit.edited ? ', then edited out repeats' : ''}`,
    tokens: checkUsage.totalTokens,
    costUsd: checkUsage.costUsd.toFixed(4),
    responseJson: {
      formatId,
      revised,
      revisionAttempted: revisionUsage.calls > 0,
      edited: edit.edited,
      failed: lintFindings.filter(f => !f.passed).map(f => f.rule),
      errors: blockingCount(lintFindings),
      usage: checkUsage
    }
  })

  options.onWritten?.(draft.hook)

  const caption = postTexts(formatId, draft).join('\n\n')
  // A carousel's slides, written beside the caption; without them, the
  // format's single image (and the caption checked again for slides it no
  // longer has).
  const carousel =
    mediaFormat === 'carousel' && options.withMedia !== false
      ? await makeCarousel(ctx, idea, formatId, caption, recordStep, options.draftId)
      : null
  if (mediaFormat === 'carousel' && options.withMedia !== false && !carousel) {
    mediaFormat = spec.withImage ? 'image' : 'text'
    lintFindings = withRepeat(runLinter(lintOptions(draft)), repeat)
  }

  // An image when Create posts asked for one ("Add an image": an X or a
  // Facebook post too). Without that choice, only a format that is a
  // picture: an Instagram post, even in a casual or fun style, as it cannot
  // go out without one (the reviewer can swap in their own photo).
  const visualIdea = visualIdeaOf(draft)
  const image =
    (options.withMedia ?? Boolean(spec.withImage)) && !carousel
      ? await planPostImage(
          ctx,
          idea,
          formatId,
          caption,
          recordStep,
          visualIdea || undefined,
          options.draftId
        )
      : null

  return {
    formatId,
    values: {
      id: carousel?.draftId ?? image?.draftId ?? options.draftId ?? crypto.randomUUID(),
      accountId: ctx.account.id,
      ideaId: idea.id,
      // Where it goes out. Publishing (src/lib/publishing) only takes the
      // platforms it has a provider for, so this post is never sent to LinkedIn.
      platform: spec.platform,
      // Set only for a carousel; every other post follows its image.
      mediaFormat: carousel ? 'carousel' : undefined,
      skillsUsed: postSkillsUsed(ctx, spec.platform, carousel ? 'carousel' : mediaFormat, {
        script: spec.structure === 'script',
        image: Boolean(image?.media)
      }),
      hook: draft.hook,
      body: draft.body,
      originalHook: draft.hook,
      originalBody: draft.body,
      cta: draft.cta,
      firstComment: draft.firstComment || null,
      hashtags: draft.hashtags,
      format: idea.format || 'thought_leadership',
      formatId,
      formatVersion: spec.version,
      payload: draft.payload,
      charCount: formatCharCount(formatId, draft),
      selfScores: draft.selfScores,
      selfFlags: draft.selfFlags,
      guidance: draftGuidance(
        formatCtx,
        spec.platform,
        steeredRewrite(options) ? null : postVariety(formatCtx, idea, spec.platform),
        draft.hook,
        repeat,
        firstRepeat
      ),
      lintFindings,
      status: 'awaiting_review'
    },
    alternateHooks: draft.alternateHooks.slice(0, 3),
    media: image?.media ?? null,
    slides: carousel?.slides ?? null,
    lintErrorsCount: blockingCount(lintFindings)
  }
}

type Settled = { post: PreparedPost } | { formatId: FormatId; error: string }

const settle = (formatId: FormatId, work: Promise<PreparedPost>): Promise<Settled> =>
  work.then(
    post => ({ post }),
    (err: unknown) => ({
      formatId,
      error: err instanceof Error ? err.message : String(err)
    })
  )

/**
 * Every requested format of one idea. LinkedIn runs alongside the others;
 * of the others, the first is written alone so the shared part of their
 * prompt is in the model's cache before the rest are written together. The
 * rest wait only for the first's text, not its image.
 * `existing` is what the idea's posts from before say (drafted again for
 * more platforms), so the new ones open differently and keep what the
 * reviewer approved, as "Add a version" does.
 */
async function prepareFormats(
  ctx: GenerationContext,
  idea: Idea,
  formats: FormatId[],
  recordStep: RecordStep,
  existing?: Required<
    Pick<PrepareOptions, 'siblingOpenings' | 'approvedSiblings'>
  >
): Promise<Settled[]> {
  const linkedIn = formats.includes(DEFAULT_FORMAT)
    ? settle(
        DEFAULT_FORMAT,
        asNewPost(draftId =>
          // LinkedIn reads its own sample posts once others are tagged.
          prepareLinkedInPost(forFormat(ctx, DEFAULT_FORMAT), idea, recordStep, {
            // As ticked in Create posts. Without that choice, casual or fun
            // posts carry the author's own photos and videos: no generated graphic.
            withMedia: imageChosenFor(idea, DEFAULT_FORMAT) ?? !linkedInIsCasual(ctx),
            chosenMedia: mediaChosenFor(idea, DEFAULT_FORMAT),
            draftId
          })
        )
      )
    : null
  const others = formats.filter(f => f !== DEFAULT_FORMAT)
  const otherResults = (async () => {
    if (others.length === 0) return []
    const [first, ...rest] = others
    // The rest start once the first's text is written (its prompt prefix is
    // then in the cache, and its opening known), not after its image.
    let announce: (hook: string | null) => void = () => {}
    const written = new Promise<string | null>(resolve => {
      announce = resolve
    })
    const firstSettled = settle(
      first!,
      asNewPost(draftId =>
        prepareFormatPost(ctx, idea, first!, recordStep, {
          ...existing,
          withMedia: imageChosenFor(idea, first!),
          chosenMedia: mediaChosenFor(idea, first!),
          draftId,
          onWritten: hook => announce(hook)
        })
      )
    )
    // Failed before its text was written: the rest go ahead without it.
    void firstSettled.then(result =>
      announce('post' in result ? result.post.values.hook : null)
    )
    const firstHook = await written
    // The rest are told how the first opens, so they open differently.
    const firstOpening = firstHook ? [firstHook] : []
    const restSettled = Promise.all(
      rest.map(f =>
        settle(
          f,
          asNewPost(draftId =>
            prepareFormatPost(ctx, idea, f, recordStep, {
              ...(existing && { approvedSiblings: existing.approvedSiblings }),
              siblingOpenings: [
                ...(existing?.siblingOpenings ?? []),
                ...firstOpening
              ],
              withMedia: imageChosenFor(idea, f),
              chosenMedia: mediaChosenFor(idea, f),
              draftId
            })
          )
        )
      )
    )
    const [firstResult, restResults] = await Promise.all([firstSettled, restSettled])
    return [firstResult, ...restResults]
  })()
  const [linkedInResult, rest] = await Promise.all([linkedIn, otherResults])
  return [...(linkedInResult ? [linkedInResult] : []), ...rest]
}

/**
 * Starts the video of each Reel or Short just saved (src/lib/video). Only
 * started: it is recorded after the response, or by whoever looks next, the
 * post page or the job timers. A video that cannot start (no bucket) fails
 * no post: its post offers Record video instead.
 */
async function startDraftedVideos(
  accountId: string,
  posts: PreparedPost[]
): Promise<void> {
  if (!VIDEO_GENERATION_ENABLED) return
  const videos = posts.filter(
    post => post.values.id && isVideoFormat(post.values.formatId)
  )
  if (videos.length === 0) return
  const { startPostVideo } = await import('~/lib/video/post-video')
  // Each its own post, so all start at once.
  await Promise.all(
    videos.map(async post => {
      try {
        const outcome = await startPostVideo({
          accountId,
          draftId: post.values.id!,
          trigger: 'drafting'
        })
        if (outcome.status !== 'started') {
          console.warn(
            `No video started for draft ${post.values.id}: ${'error' in outcome ? outcome.error : outcome.status}`
          )
        }
      } catch (err) {
        console.warn(`No video started for draft ${post.values.id}:`, err)
      }
    })
  )
}

/**
 * The skills a post was written with, for "Written with": those for its
 * text (a carousel's caption also takes carousel skills, a script video
 * ones) and, when it got a new image, the image skills.
 */
function postSkillsUsed(
  ctx: GenerationContext,
  platform: PlatformId,
  mediaFormat: MediaFormat | null | undefined,
  options: { script?: boolean; image?: boolean } = {}
): SkillUse[] {
  return mergeSkillUses(
    skillsUsedFor(ctx.skills, {
      contentTypes: postContentTypes(mediaFormat, { script: options.script }),
      platforms: [platform]
    }),
    options.image || mediaFormat === 'carousel'
      ? skillsUsedFor(ctx.skills, { contentTypes: ['image'], platforms: [platform] })
      : []
  )
}

/** Saves prepared posts with their alternate hooks, citations and images. */
async function savePreparedPosts(
  tx: DraftingDb,
  idea: Idea,
  posts: PreparedPost[]
): Promise<void> {
  const evidence = idea.supportingEvidence || []
  for (const post of posts) {
    const [saved] = await tx
      .insert(postDraftsTable)
      .values(post.values)
      .returning({ id: postDraftsTable.id })
    if (!saved) throw new Error('Failed to create post draft record')

    if (post.alternateHooks.length > 0) {
      await tx.insert(postVariantsTable).values(
        post.alternateHooks.map(altHook => ({
          draftId: saved.id,
          variantType: 'hook',
          content: altHook
        }))
      )
    }

    if (evidence.length > 0) {
      await tx.insert(postCitationsTable).values(
        evidence.map(ev => ({
          draftId: saved.id,
          claim: ev.claim,
          quote: ev.quote || null,
          sourceUrl: ev.sourceUrl || null,
          sourceTitle: ev.sourceTitle || null
        }))
      )
    }

    if (post.slides && post.slides.length > 0) {
      await tx.insert(postSlidesTable).values(post.slides)
    }

    const media = post.media
    if (!media) continue
    if (media.plan.mode !== 'none' && planHasImage(media.plan)) {
      await tx.insert(postMediaTable).values({
        draftId: saved.id,
        mode: media.plan.mode,
        imageUrl: media.stored.imageUrl,
        baseImageUrl: media.stored.baseImageUrl,
        altText: media.plan.altText || null,
        promptOrQuery: media.plan.promptOrQuery || null,
        metadata: mediaPlanMetadata(media.plan)
      })
    } else {
      // No image, but the review screen should say why rather than show the
      // post as if it never wanted one.
      await tx.insert(postMediaTable).values({
        draftId: saved.id,
        mode: media.mode,
        status: FAILED_MEDIA_STATUS,
        imageUrl: null,
        metadata: { error: media.plan.error || 'No image was produced.' }
      })
    }
  }
}

async function draftClaimedIdea(ideaId: string): Promise<DraftPostResult> {
  const idea = await db.query.ideasTable.findFirst({
    where: eq(ideasTable.id, ideaId)
  })
  if (!idea) throw new Error(`Idea ${ideaId} not found`)
  // Stopped while it waited in the queue: no model call is made for it.
  if (idea.status !== 'drafting') throw new DraftingStoppedError(ideaId)
  // Drafting is the run's work, charged to its identity's owner.
  return withAiSpend(
    { source: 'runs', accountId: idea.accountId, runId: idea.runId },
    () => draftLoadedIdea(idea)
  )
}

async function draftLoadedIdea(idea: Idea): Promise<DraftPostResult> {
  const ideaId = idea.id
  const runId = idea.runId
  // The idea's own goal and no other, so the post lands the message the idea
  // was made for. Loaded while the posts it already has are looked up;
  // awaited before writing, so a failure still stops it there.
  const ctxJob = loadIdeaContext(idea)
  ctxJob.catch(() => {})
  const recordStep = stepRecorder(runId)
  // Drafted before (selected again for more platforms): only the formats it
  // has no post in. LinkedIn has no unique index to stop a second post, so
  // this is what does.
  const existing = (await existingPostFormats(db, [ideaId])).get(ideaId) ?? []
  const formats = formatsToDraft(idea).filter(f => !existing.includes(f))
  if (formats.length === 0) {
    // Released after this: the idea is drafted again, with the posts it had.
    throw new Error('Every chosen platform already has a post of this idea.')
  }
  const siblings =
    existing.length > 0 ? await siblingsOf(ideaId, formats[0]!) : undefined
  const ctx = await ctxJob

  if (!getLanguageModel('drafting')) {
    const message =
      'No AI provider configured. Add ANTHROPIC_API_KEY or AI_GATEWAY_API_KEY to draft posts.'
    await recordStep({
      stage: 'drafting',
      status: 'failed',
      startedAt: new Date(),
      completedAt: new Date(),
      durationMs: 0,
      requestSummary: `Drafting "${idea.title || idea.hook}"`,
      error: message,
      tokens: 0,
      costUsd: '0.0000',
      responseJson: { model: null, usage: EMPTY_USAGE }
    })
    throw new Error(message)
  }

  const results = await prepareFormats(ctx, idea, formats, recordStep, siblings)
  const written = results.flatMap(r => ('post' in r ? [r.post] : []))
  const failures = results.flatMap(r => ('error' in r ? [r] : []))
  // Nothing written: the claim is released and the idea can be drafted again.
  if (written.length === 0) {
    throw new Error(failures[0]?.error || 'Draft generation failed')
  }
  // Some formats failed: the others are kept, and a missing one can be added
  // from the post's page.
  for (const failure of failures) {
    console.warn(
      `The ${FORMATS[failure.formatId].label} of idea ${ideaId} was not written: ${failure.error}`
    )
  }

  // One transaction: saved piece by piece, a failure part-way left a draft
  // missing its citations while the idea stayed approved, so drafting it
  // again produced a second copy. The idea is marked drafted first: that
  // locks its row, so a second save for the same idea fails and rolls back.
  // Under that lock, a format "Add a version" saved meanwhile is dropped
  // rather than repeated (which would roll the whole save back).
  const posts = await db.transaction(async tx => {
    await markIdeaDrafted(tx, ideaId)
    const taken = (await existingPostFormats(tx, [ideaId])).get(ideaId) ?? []
    const fresh = written.filter(
      p => !taken.includes(p.values.formatId ?? DEFAULT_FORMAT)
    )
    if (fresh.length === 0) {
      throw new Error('Every chosen platform already has a post of this idea.')
    }
    await savePreparedPosts(tx, idea, fresh)
    return fresh
  })

  // A Reel or a Short: its video starts now, made while the reviewer reads.
  await startDraftedVideos(idea.accountId, posts)

  // ----------------------------------------------------- run bookkeeping
  if (runId) await updateRunAfterDrafting(runId, { batchRunning: true })

  const first = posts[0]!
  return {
    draftId: first.values.id,
    charCount: first.values.charCount ?? 0,
    lintErrorsCount: first.lintErrorsCount,
    status: 'awaiting_review'
  }
}

/**
 * Writes one more format of an idea that already has posts, for "Add a
 * version" on the review screen. The idea is not claimed (it is drafted);
 * its row is locked while saving, so two requests for the same format save
 * one post, and the database refuses a second post per idea and format.
 */
export async function draftAdditionalFormat(
  accountId: string,
  ideaId: string,
  formatId: FormatId,
  /**
   * "Add an image" in the Add a version menu. A format that needs one always
   * gets one, and a video script never does. Undefined: the format's default.
   */
  withImage?: boolean
): Promise<{ draftId: string }> {
  const chosenImage =
    withImage === undefined
      ? undefined
      : canHaveImage(formatId) && (needsImage(formatId) || withImage)
  const idea = await db.query.ideasTable.findFirst({
    where: and(eq(ideasTable.id, ideaId), eq(ideasTable.accountId, accountId))
  })
  if (!idea) throw new Error('The idea behind this post no longer exists.')

  const exists = async (database: DraftingDb) =>
    (
      await database
        .select({ id: postDraftsTable.id })
        .from(postDraftsTable)
        .where(
          and(
            eq(postDraftsTable.ideaId, ideaId),
            eq(postDraftsTable.formatId, formatId)
          )
        )
        .limit(1)
    ).length > 0
  if (await exists(db)) {
    throw new Error(`This idea already has a ${FORMATS[formatId].label}.`)
  }

  const ctx = await loadIdeaContext(idea)
  const recordStep = stepRecorder(idea.runId)
  const siblings = formatId === DEFAULT_FORMAT ? null : await siblingsOf(ideaId, formatId)
  const post = await asNewPost(draftId =>
    formatId === DEFAULT_FORMAT
      ? prepareLinkedInPost(forFormat(ctx, DEFAULT_FORMAT), idea, recordStep, {
          withMedia: chosenImage ?? !linkedInIsCasual(ctx),
          draftId
        })
      : prepareFormatPost(ctx, idea, formatId, recordStep, {
          withMedia: chosenImage,
          ...siblings,
          draftId
        })
  )

  await db.transaction(async tx => {
    // Locked, and read again: the platforms may have changed while the post
    // was written (the idea drafted again for more of them).
    const [locked] = await tx
      .select({ targetFormats: ideasTable.targetFormats })
      .from(ideasTable)
      .where(eq(ideasTable.id, ideaId))
      .for('update')
    if (await exists(tx)) {
      throw new Error(`This idea already has a ${FORMATS[formatId].label}.`)
    }
    await savePreparedPosts(tx, idea, [post])
    await tx
      .update(ideasTable)
      .set({
        targetFormats: cleanFormats([
          ...(locked?.targetFormats ?? idea.targetFormats ?? []),
          formatId
        ]),
        updatedAt: new Date()
      })
      .where(eq(ideasTable.id, ideaId))
  })

  return { draftId: post.values.id }
}

/**
 * Before a post's text is replaced (regenerate, a version switch): a publication still
 * waiting is called off, as when a post is rejected, and a post that is out
 * on its platform (or going out now) is left alone, since its new text would
 * no longer match what was published. `database` may be a transaction; a
 * throw rolls the cancellation back.
 */
export async function stopPublishingBeforeRewrite(
  database: DraftingDb,
  draftId: string,
  what: 'rewritten' | 'switched to another version'
): Promise<void> {
  if (!isPublishingConfigured()) return
  await cancelPendingPublications(
    database,
    { draftId },
    { message: `Cancelled because the post was ${what}.`, code: 'not_approved' }
  )
  if (await hasLivePublication(database, draftId)) {
    throw new Error(
      'This post is published on its platform, so its text can no longer change.'
    )
  }
}

/** Whether the post has an image that would go out with it. */
async function hasActiveImage(draftId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: postMediaTable.id })
    .from(postMediaTable)
    .where(
      and(
        eq(postMediaTable.draftId, draftId),
        eq(postMediaTable.status, 'active'),
        isNotNull(postMediaTable.imageUrl)
      )
    )
    .limit(1)
  return Boolean(row)
}

/** The text a part regenerate keeps, to tell whether it changed meanwhile. */
const keptText = (row: {
  hook: string
  body: string
  cta: string | null
  firstComment: string | null
  hashtags: unknown
  payload: unknown
}) => [row.hook, row.body, row.cta ?? '', row.firstComment ?? '', row.hashtags ?? [], row.payload ?? null]

/** How the version a regenerate replaces is labelled, by the part written. */
const REPLACED_BY: Record<RegeneratePart, ReplacedBy> = {
  hook: 'regenerate_hook',
  body: 'regenerate_body',
  post: 'regenerate'
}

/**
 * Writes a new version of a post from its idea, with what the reviewer wants
 * changed ("make it shorter"), or simply another take. The version it
 * replaces is kept and can be restored. The image is left alone, and the
 * post goes back to review.
 *
 * `part` writes only the hook or only the body (a thread's first post, or
 * the posts after it): the rest of the text stays as it stands, the user's
 * edits included, and only that part is taken from what the model writes.
 */
export async function regenerateDraft(
  accountId: string,
  draftId: string,
  instruction: string | null,
  /** The skills picked in Regenerate; absent for the idea's own. */
  skillIds?: SkillChoice,
  part: RegeneratePart = 'post',
  /** Generate from versions: the versions to write the new one from. */
  versionNumbers?: readonly number[]
): Promise<void> {
  const draft = await db.query.postDraftsTable.findFirst({
    where: and(
      eq(postDraftsTable.id, draftId),
      eq(postDraftsTable.accountId, accountId)
    )
  })
  if (!draft) throw new Error('Draft not found')
  if (draft.postedAt) {
    throw new Error(
      'This post is marked as posted. A new version would no longer match what was published.'
    )
  }
  if (!draft.ideaId) {
    throw new Error('This post has no idea behind it to write again from.')
  }
  const idea = await db.query.ideasTable.findFirst({
    where: eq(ideasTable.id, draft.ideaId)
  })
  if (!idea) throw new Error('The idea behind this post no longer exists.')
  // Checked before the model is called too, so a published post costs nothing.
  if (isPublishingConfigured() && (await hasLivePublication(db, draftId))) {
    throw new Error(
      `This post is published on ${getPlatform(draft.platform).name}, so its text can no longer change.`
    )
  }

  const formatId = formatOf(draft.formatId)
  if (part !== 'post') {
    if (!regeneratesByPart(formatId)) {
      throw new Error(
        'A video script is written again as a whole. Regenerate the entire post instead.'
      )
    }
    if (!draft.hook.trim() && !draft.body.trim()) {
      throw new Error('This post has no text yet. Regenerate the entire post instead.')
    }
  }
  // Checked before anything else is read, so a bad pick fails at once.
  if (versionNumbers && part !== 'post') {
    throw new Error('Versions are combined into a whole new post, not one part.')
  }
  const picked = versionNumbers
    ? await loadPickedVersions(db, draft, versionNumbers)
    : undefined
  const loaded = await loadIdeaContext(
    idea,
    skillIds !== undefined ? { skills: skillIds } : undefined
  )
  // Written from its own versions: the post is not one of the earlier posts
  // the new version must differ from.
  const ctx = picked ? withoutPost(loaded, draftId) : loaded
  const recordStep = stepRecorder(idea.runId)
  // The new text is written for what goes out with it now: a carousel's
  // caption as one, a single post never promising slides.
  const mediaFormat = resolveMediaFormat(formatId, draft.mediaFormat, {
    image: await hasActiveImage(draftId)
  })
  const regenerate: RegenerateRequest = {
    current: { hook: draft.hook, body: draft.body, cta: draft.cta, payload: draft.payload },
    instruction: instruction?.trim() || null,
    part,
    ...(picked ? { versions: picked } : {})
  }
  const post =
    formatId === DEFAULT_FORMAT
      ? await prepareLinkedInPost(forFormat(ctx, DEFAULT_FORMAT), idea, recordStep, {
          regenerate,
          withMedia: false,
          mediaFormat
        })
      : await prepareFormatPost(ctx, idea, formatId, recordStep, {
          regenerate,
          // A rewrite keeps the post's image, or its slides.
          withMedia: false,
          mediaFormat,
          ...(await siblingsOf(idea.id, formatId))
        })

  // The reviewer's edits to the version being replaced are read for the
  // learning first: the rewrite resets what they are measured against.
  await harvestSignals(accountId).catch(err =>
    console.warn('Could not read the edits before the rewrite:', err)
  )

  const v = post.values
  // One part: only it comes from the new text, the rest is the post's own.
  // Counted and checked again as the post now reads.
  let partText: {
    text: Pick<
      typeof draft,
      'hook' | 'body' | 'cta' | 'firstComment' | 'hashtags' | 'payload'
    >
    charCount: number
    lintFindings: typeof v.lintFindings
  } | null = null
  if (part !== 'post') {
    const written = part === 'hook' ? v.hook : v.body
    if (!written.trim()) {
      throw new Error(`The new ${part} came back empty. Try again.`)
    }
    const text = {
      hook: part === 'hook' ? v.hook : draft.hook,
      body: part === 'body' ? v.body : draft.body,
      cta: draft.cta,
      firstComment: draft.firstComment,
      hashtags: draft.hashtags,
      payload: draft.payload
    }
    const checked = await recheckPostText(draft, text)
    partText = {
      text,
      charCount: checked.charCount,
      lintFindings: checked.lintFindings as typeof v.lintFindings
    }
  }
  await db.transaction(async tx => {
    const current = await lockPost(tx, draftId)
    if (!current) throw new Error('Draft not found')
    // Edited (or regenerated elsewhere) while this was written: the new
    // part was written against text that is gone, and would overwrite it.
    if (
      partText &&
      JSON.stringify(keptText(current)) !== JSON.stringify(keptText(draft))
    ) {
      throw new Error('The post changed while the new text was being written. Try again.')
    }
    await stopPublishingBeforeRewrite(tx, draftId, 'rewritten')
    // Anything the model left unset stays as the post has it.
    const text = partText
      ? { ...partText.text, charCount: partText.charCount }
      : {
          hook: v.hook,
          body: v.body,
          cta: v.cta === undefined ? current.cta : v.cta,
          firstComment:
            v.firstComment === undefined ? current.firstComment : v.firstComment,
          hashtags: v.hashtags === undefined ? current.hashtags : v.hashtags,
          payload: v.payload ?? null,
          charCount: v.charCount ?? current.charCount
        }
    // A rewrite keeps the post's media, so only its text's skills; a part
    // keeps the rest, written with the skills it was written with.
    const skillsUsed = mergeSkillUses(
      partText ? cleanSkillUses(current.skillsUsed) : null,
      skillsUsedFor(ctx.skills, {
        contentTypes: postContentTypes(mediaFormat, {
          script: FORMATS[formatId].structure === 'script'
        }),
        platforms: [getPlatform(draft.platform).id]
      })
    )
    // A new version, made from the one in use; the others stay as they are.
    const versionNumber = await createVersion(
      tx,
      current,
      { ...text, skillsUsed },
      rewriteHow(REPLACED_BY[part], regenerate.instruction, picked)
    )
    await tx
      .update(postDraftsTable)
      .set({
        ...text,
        ...(partText
          ? {
              // What the model wrote for the part it wrote, so edits made to
              // it are measured against its text, as for a first draft.
              originalHook: part === 'hook' ? v.hook : current.originalHook,
              originalBody: part === 'body' ? v.body : current.originalBody,
              lintFindings: partText.lintFindings
            }
          : {
              // What the model wrote for this version, so edits made to it
              // are measured against the model's text, as for a first draft.
              originalHook: v.hook,
              originalBody: v.body,
              lintFindings: v.lintFindings,
              formatVersion: v.formatVersion
            }),
        // One part: the scores were for a version mostly thrown away.
        selfScores: partText ? current.selfScores : v.selfScores,
        selfFlags: partText ? current.selfFlags : v.selfFlags,
        // What the text was written with, for the Learning page. A new body
        // keeps the hook, so the record of how that hook was written stays.
        guidance: partText && part === 'body' ? current.guidance : (v.guidance ?? null),
        skillsUsed,
        versionNumber,
        // A new hook leaves the body, and the user's edit of it, as it was.
        editedBody: part === 'hook' ? current.editedBody : null,
        status: 'awaiting_review',
        approvedAt: null,
        updatedAt: new Date()
      })
      .where(eq(postDraftsTable.id, draftId))
    // A new body keeps the openings offered with the hook it keeps.
    if (part === 'body') return
    // The alternate openings belong to the version they were written with.
    await tx
      .delete(postVariantsTable)
      .where(
        and(
          eq(postVariantsTable.draftId, draftId),
          eq(postVariantsTable.variantType, 'hook')
        )
      )
    if (post.alternateHooks.length > 0) {
      await tx.insert(postVariantsTable).values(
        post.alternateHooks.map(content => ({
          draftId,
          variantType: 'hook',
          content
        }))
      )
    }
  })
}

/**
 * Puts one of a post's versions in use: its text is what is approved,
 * scheduled and published from now on. No version is added or changed; the
 * one in use until now stays in the list. The checks run again on its text,
 * and the post goes back to review, any scheduled publishing called off,
 * since the text approved is no longer the one it holds.
 */
export async function switchPostVersion(
  accountId: string,
  draftId: string,
  number: number
): Promise<void> {
  const draft = await db.query.postDraftsTable.findFirst({
    where: and(
      eq(postDraftsTable.id, draftId),
      eq(postDraftsTable.accountId, accountId)
    )
  })
  if (!draft) throw new Error('Draft not found')
  if (draft.postedAt) {
    throw new Error(
      'This post is marked as posted. Another version would no longer match what was published.'
    )
  }
  if (draft.versionNumber === number) return
  const version = await findVersion(db, draftId, number)
  if (!version) throw new Error('That version no longer exists.')

  const text = {
    hook: version.hook,
    body: version.body,
    cta: version.cta,
    firstComment: version.firstComment,
    hashtags: version.hashtags ?? [],
    payload: version.payload ?? null
  }
  const { charCount, lintFindings } = await recheckPostText(draft, text)

  // The reviewer's edits to the version in use are read for the learning
  // first: the switch resets what they are measured against.
  await harvestSignals(accountId).catch(err =>
    console.warn('Could not read the edits before the switch:', err)
  )

  await db.transaction(async tx => {
    const current = await lockPost(tx, draftId)
    if (!current) throw new Error('Draft not found')
    if (current.versionNumber === number) return
    await stopPublishingBeforeRewrite(tx, draftId, 'switched to another version')
    // The text in use until now keeps its place in the list.
    await ensureVersionSaved(tx, current)
    await tx
      .update(postDraftsTable)
      .set({
        ...text,
        charCount,
        lintFindings,
        skillsUsed: version.skillsUsed ?? null,
        editedBody: version.body,
        // Edits from now on are measured against the version put in use: left
        // at the one before, the learning read the switch as an edit.
        originalHook: version.hook,
        originalBody: version.body,
        versionNumber: number,
        // A post still being made (Create from media) stays one.
        status: current.status === 'draft' ? 'draft' : 'awaiting_review',
        approvedAt: current.status === 'draft' ? current.approvedAt : null,
        updatedAt: new Date()
      })
      .where(eq(postDraftsTable.id, draftId))
  })
}
