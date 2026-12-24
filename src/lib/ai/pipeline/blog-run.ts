import { cleanSkillChoice, skillsUsedFor } from '@/lib/skill-library'
import 'server-only'

import { db } from '@/db'
import { blogsTable, ideasTable, type Blog, type Idea } from '@/db/schema'
import {
  applySentenceFixes,
  checkCitations,
  citedClaims,
  docSentences,
  figureText as figureTextOf,
  sentenceRanges,
  statesFigure,
  unlinkSentences,
  wholeSentence,
  type CitationProblem
} from '@/lib/blogs/citations'
import {
  failBlogGeneration,
  recordCancelledBlogWork,
  saveGeneratedBlog,
  setBlogStage,
  type BlogClaim,
  type BlogDb,
  type GeneratedBlog
} from '@/lib/blogs/claim'
import {
  blogToMarkup,
  blogWordCount,
  docImages,
  docLinks,
  docOutline,
  docSections,
  docText,
  replaceSection,
  type BlogDoc,
  type BlogImageNode
} from '@/lib/blogs/doc'
import {
  makeFeaturedImage as makeImage,
  makeSupportingImage as makeSectionImage,
  type FeaturedImageRequest,
  type SupportingImageRequest
} from '@/lib/blogs/featured-image'
import { FEATURED_IMAGE_DEPS } from '@/lib/blogs/featured-image-deps'
import {
  carryPictures,
  keepSectionPicture,
  placePictures
} from '@/lib/blogs/pictures'
import {
  closingQuestion,
  findEchoedSentences,
  findFaqNonAnswers,
  findGenericWording,
  findInventedAttributions,
  findRepeatedFigures,
  findResearchNarration,
  findStackedQualifiers,
  findUnverifiedQuotes,
  findWeakSourceClaims,
  keywordStuffing,
  runQualityChecks
} from '@/lib/blogs/quality'
import { blogToText } from '@/lib/blogs/render'
import { runSeoChecks } from '@/lib/blogs/seo'
import {
  applySectionRewrite,
  findIdentityBlog,
  setBlogVerification,
  type SaveOutcome
} from '@/lib/blogs/store'
import {
  isGenerationStale,
  sourceQuotes,
  type BlogBrief,
  type BlogContent,
  type BlogImage,
  type BlogImageView,
  type BlogPlan,
  type BlogSource,
  type BlogVerification,
  type FaqItem,
  type FeaturedImage,
  type FeaturedImageView,
  type InternalLink,
  type LinkCandidate,
  type PlannedImage,
  type SearchQuestion,
  type VerificationIssueKind
} from '@/lib/blogs/types'
import { videoAuthorText } from '@/lib/blogs/video'
import { DEFAULT_BRAND_THEME } from '@/lib/brand/theme'
import { phrasesToAvoid } from '@/lib/learning/render'
import {
  blockingFindings,
  findLearnedWording,
  findRepeatedOpening,
  runBlogLinter
} from '@/lib/lint/blog-linter'
import type { LintFinding } from '@/lib/lint/run-linter'
import {
  findExperienceClaims,
  longestSharedRun
} from '@/lib/lint/writing-checks'
import {
  DEFAULT_WRITING_THRESHOLDS,
  writingSettingsForVoice
} from '@/lib/lint/writing-rules'
import { ownHosts } from '@/lib/research/source-credibility'
import { normalizeUrlForCompare } from '@/lib/urls'
import { and, eq } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import {
  collectBannedWords,
  loadGenerationContext,
  type GenerationContext
} from '../context'
import { SkillError } from '../run-skill'
import {
  BLOG_WRITING_TIMEOUT_MS,
  fixBlogSentences,
  SENTENCE_FIX_TIMEOUT_MS,
  writeBlog,
  writeBlogSection,
  type SentenceFix
} from '../skills/blog-drafting'
import {
  cleanBlogDraft,
  cleanSectionDraft,
  isAllowedLink,
  ownLinksOf
} from '../skills/blog-drafting/guard'
import type { BlogPromptInput } from '../skills/blog-drafting/prompt'
import { BLOG_PLANNING_TIMEOUT_MS, planBlog } from '../skills/blog-planning'
import {
  CITATION_CHECK_TIMEOUT_MS,
  judgeCitations,
  type JudgeClaim
} from '../skills/blog-verification'
import { extractNumbers } from '../skills/ideation/guard'
import { AiSpendLimitError } from '../spend'
import { addUsage, EMPTY_USAGE, type CallUsage } from '../usage'
import { gatherBlogSources, refreshAuthorLinks } from './blog-evidence'
import { gatherLinkCandidates } from './blog-links'
import { describeUploadedPicture } from './blog-pictures'
import { gatherSearchQuestions, type GatheredQuestions } from './blog-questions'
import { loadSearchLearning } from '@/lib/search-console/store'
import {
  figureSourcesText,
  readSourcesOnly,
  thirdPartyTexts
} from './blog-sources'
import { accountTextOf } from './grounding-corpus'

/**
 * Writing a blog or article, after its claim (src/lib/blogs/claim.ts):
 *
 *   1. the identity's context (its settings, the chosen goal);
 *   2. sources: web research and knowledge passages (blog-evidence.ts), or
 *      the stored ones when regenerating without new research, and beside
 *      them the pages of the identity's site it could link (blog-links.ts);
 *   3. a plan: intent, angle, outline with sources and elements, product
 *      role, call to action, featured image, internal links;
 *   4. the text, written from the plan, while the featured image is made;
 *   5. the checks: each cited sentence against its source (by figure, and
 *      by a model for meaning), the truth, writing and SEO checks; failing
 *      sentences rewritten once; links a source does not support taken off;
 *   6. the result, saved only while the claim still holds.
 *
 * Every model call is charged to the caller's withAiSpend scope ('blogs').
 * On Vercel a generation must finish inside the 300 s function limit: each
 * step gets what is left of GENERATION_BUDGET_MS, steps that cannot fit are
 * skipped, and the image is given up rather than the text.
 */

/**
 * Of the 300 s function limit, what a generation may spend before saving:
 * each step gets at most what is left of it, so a call cut off by the
 * platform never takes a finished draft with it.
 */
export const GENERATION_BUDGET_MS = 270_000
/** The least a writing call is given, however late it starts. */
const MIN_WRITING_MS = 20_000
/** Planning starts only with this much left for writing and checking after it. */
const PLAN_RESERVE_MS = 120_000
/** A plan shorter than this is not worth starting. */
const MIN_PLANNING_MS = 15_000
/** Kept back from writing for the checks and the save. */
const CHECK_RESERVE_MS = 20_000
/** The citation check runs only with this much left. */
const MIN_CHECK_MS = 25_000
/** Sentence fixes run only with this much left. */
const MIN_FIX_MS = 45_000
/** The image is waited for until this long before the budget ends. */
const IMAGE_MARGIN_MS = 5_000
/** Sentences sent to be fixed, at most. */
const MAX_FIXES = 24

export type BlogRunDeps = {
  db: BlogDb
  loadContext: (
    blog: Blog
  ) => Promise<{ ctx: GenerationContext; idea: Idea | null }>
  gatherSources: typeof gatherBlogSources
  /** The saved sources with the author's reference links read again. */
  refreshAuthorLinks: typeof refreshAuthorLinks
  gatherLinks: (
    ctx: GenerationContext,
    input: { blogId: string; abortSignal?: AbortSignal }
  ) => Promise<{ candidates: LinkCandidate[]; related: unknown[] }>
  planBlog: typeof planBlog
  writeBlog: typeof writeBlog
  writeBlogSection: typeof writeBlogSection
  fixBlogSentences: typeof fixBlogSentences
  judgeCitations: typeof judgeCitations
  makeFeaturedImage: (
    request: FeaturedImageRequest
  ) => Promise<{ image: FeaturedImage; usage: CallUsage }>
  /** The questions people search about the topic, beside research. */
  gatherQuestions: (
    ctx: GenerationContext,
    brief: BlogBrief,
    options?: { abortSignal?: AbortSignal }
  ) => Promise<GatheredQuestions>
  makeSupportingImage: (
    request: SupportingImageRequest
  ) => Promise<{ image: BlogImage | null; error?: string; usage: CallUsage }>
  /** Words for a picture the author uploaded; null text when it could not be read. */
  describePicture: typeof describeUploadedPicture
  /** What Google search shows the identity's blogs for (null: nothing read). */
  searchLearning: typeof loadSearchLearning
  /** How often to poll the DB for remote cancellation (0 disables). */
  pollClaimMs: number
  now: () => number
  /** Waits; tests resolve it at once. */
  sleep: (ms: number) => Promise<void>
}

/**
 * The identity's settings with the blog's chosen goal (none: no goal), and
 * the idea it came from while that idea still exists.
 */
export async function loadBlogContext(
  blog: Blog
): Promise<{ ctx: GenerationContext; idea: Idea | null }> {
  const [ctx, idea] = await Promise.all([
    loadGenerationContext(blog.accountId, {
      goalIds: blog.goalId ? [blog.goalId] : [],
      // The skills picked for it; null for the identity's "always on" ones.
      skills: cleanSkillChoice(blog.skillIds)
    }),
    blog.ideaId
      ? db.query.ideasTable.findFirst({
          where: and(
            eq(ideasTable.id, blog.ideaId),
            eq(ideasTable.accountId, blog.accountId)
          )
        })
      : undefined
  ])
  // The piece itself is not an earlier piece to differ from.
  const history = {
    ...ctx.history,
    blogs: (ctx.history.blogs ?? []).filter(b => b.id !== blog.id)
  }
  return { ctx: { ...ctx, history }, idea: idea ?? null }
}

const DEFAULT_DEPS: BlogRunDeps = {
  db,
  loadContext: loadBlogContext,
  gatherSources: gatherBlogSources,
  refreshAuthorLinks,
  gatherLinks: gatherLinkCandidates,
  planBlog,
  writeBlog,
  writeBlogSection,
  fixBlogSentences,
  judgeCitations,
  makeFeaturedImage: request => makeImage(request, FEATURED_IMAGE_DEPS),
  gatherQuestions: (ctx, brief, options) =>
    gatherSearchQuestions(ctx, brief, options),
  makeSupportingImage: request =>
    makeSectionImage(request, {
      ...FEATURED_IMAGE_DEPS,
      newId: () => randomUUID()
    }),
  describePicture: describeUploadedPicture,
  searchLearning: loadSearchLearning,
  pollClaimMs: 4_000,
  now: () => Date.now(),
  sleep: ms => new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * In-process abort controllers for running blog generations, keyed by
 * `${blogId}:${claimedAtMs}`. Allows same-process cancellation to stop
 * in-flight LLM, research, and image calls immediately.
 */
const activeGenerations = new Map<string, AbortController>()

const activeKey = (blogId: string, claimedAt: Date) =>
  `${blogId}:${claimedAt.getTime()}`

/** Aborts an in-process blog generation immediately when cancelled. */
export function abortActiveBlogGeneration(
  blogId: string,
  claimedAt?: Date | null
): boolean {
  if (claimedAt) {
    const controller = activeGenerations.get(activeKey(blogId, claimedAt))
    if (controller) {
      controller.abort()
      return true
    }
  }
  let aborted = false
  const prefix = `${blogId}:`
  for (const [key, controller] of activeGenerations) {
    if (key.startsWith(prefix)) {
      controller.abort()
      aborted = true
    }
  }
  return aborted
}

/** The author's own words: their details and what they wrote in the brief. */
function authorTexts(brief: BlogBrief): string[] {
  return [
    brief.instructions,
    brief.audience.note,
    brief.caseDetails ?? '',
    // The video it is written from: its figures and quotes are the author's.
    videoAuthorText(brief.video)
  ].filter(Boolean)
}

/** What the checks know besides the text: from the plan and the research. */
export type CheckExtras = {
  questions?: SearchQuestion[]
  definition?: string
}

/** The truth, writing, quality and SEO checks of a blog as it stands. */
export function blogChecksFor(
  ctx: GenerationContext,
  blog: BlogContent,
  brief: BlogBrief,
  extras: CheckExtras = {}
): LintFinding[] {
  const website = ctx.account.websiteUrl?.trim()
  return [
    ...runBlogLinter({
      title: blog.title,
      content: blog.content,
      faq: blog.faq,
      bannedWords: collectBannedWords(ctx),
      bannedTopics: ctx.prefs.guardrails.banned_topics,
      emojiLevel: ctx.prefs.constraints.emoji_level,
      figureSources: figureSourcesText(ctx, blog.sources, authorTexts(brief)),
      evidenceTexts: thirdPartyTexts(blog.sources),
      writing: writingSettingsForVoice(ctx.voice, ctx.samplePosts),
      brandNames: [ctx.account.name, ...ctx.offerings.map(o => o.name)],
      searchIntent: blog.searchIntent,
      citations: {
        sources: blog.sources,
        authorText: [accountTextOf(ctx), ...authorTexts(brief)].join('\n')
      },
      // Empty in a context loaded for the checks alone (an edit's recheck):
      // the author's own wording and opening are theirs to choose.
      ...learnedChecksOf(ctx)
    }),
    ...runSeoChecks({
      title: blog.title,
      metaTitle: blog.metaTitle,
      metaDescription: blog.metaDescription,
      slug: blog.slug,
      primaryKeyword: blog.primaryKeyword,
      keywords: blog.keywords,
      content: blog.content,
      faq: blog.faq,
      length: brief.length,
      faqWanted: brief.faq,
      researchUsed: blog.sources.some(source => source.origin === 'web'),
      searchIntent: blog.searchIntent,
      featuredImage: blog.featuredImage
        ? { alt: blog.featuredImage.alt }
        : null,
      ...(website && { internalLinkHosts: ownHosts([website]) })
    }),
    ...runQualityChecks({
      kind: blog.kind,
      content: blog.content,
      faq: blog.faq,
      sources: blog.sources,
      primaryKeyword: blog.primaryKeyword,
      keywords: blog.keywords,
      searchIntent: blog.searchIntent,
      authorText: [accountTextOf(ctx), ...authorTexts(brief)].join('\n'),
      authorPosts: authorPostsOf(ctx),
      formality: ctx.voice?.formality ?? null,
      researchUsed: blog.sources.some(source => source.origin === 'web'),
      questions: extras.questions ?? [],
      entities: blog.entities ?? [],
      definition: extras.definition ?? ''
    })
  ]
}

/**
 * What the author's learned preferences (~/lib/learning) and the identity's
 * earlier pieces ask of a new one's wording and opening.
 */
function learnedChecksOf(ctx: GenerationContext): {
  avoidPhrases: string[]
  earlierOpenings: string[]
} {
  return {
    avoidPhrases: phrasesToAvoid(ctx.learning, 'blogs', 'blog'),
    earlierOpenings: (ctx.history.blogs ?? [])
      .map(blog => blog.opening)
      .filter(Boolean)
  }
}

/** The author's own posts as one text: phrases there are their voice. */
function authorPostsOf(ctx: GenerationContext): string {
  return ctx.samplePosts.map(post => post.content).join('\n')
}

/** The extras the checks read, from a saved blog. */
export const checkExtrasOf = (
  blog: Pick<Blog, 'searchQuestions' | 'plan'>
): CheckExtras => ({
  questions: blog.searchQuestions ?? [],
  definition: blog.plan?.definition ?? ''
})

/** The section pictures as renderers and checks see them: each by id, with its size. */
export function imagesView(
  images: BlogImage[] | null | undefined,
  resolve: (image: BlogImage) => string = image => image.src
): Record<string, BlogImageView> {
  return Object.fromEntries(
    (images ?? []).map(image => [
      image.id,
      { src: resolve(image), width: image.width, height: image.height }
    ])
  )
}

/** Why a generation failed, in words the page can show as they are. */
export function friendlyBlogError(error: unknown): string {
  if (error instanceof SkillError) {
    switch (error.reason) {
      case 'spend_limit':
        return error.message
      case 'quota_exceeded':
        return 'The AI budget is used up for now. Try again later.'
      case 'not_configured':
        return 'AI is not set up: add ANTHROPIC_API_KEY or AI_GATEWAY_API_KEY.'
      case 'timeout':
        return 'Writing took too long and was stopped. Try again, or choose a shorter length.'
      default:
        return `The blog could not be written: ${error.message}`.slice(0, 400)
    }
  }
  if (error instanceof AiSpendLimitError) return error.message
  const message = error instanceof Error ? error.message : 'unknown error'
  return `The blog could not be written: ${message}`.slice(0, 400)
}

/** The featured image as the checks and renderers see it (src for display). */
export function featuredImageView(
  image: FeaturedImage | null | undefined,
  src?: string
): FeaturedImageView | null {
  if (image?.status !== 'ready') return null
  return {
    src: src ?? image.src,
    alt: image.alt,
    caption: image.caption,
    width: image.width,
    height: image.height
  }
}

/** A blog's fields as the checks and renderers read them. */
const contentOf = (blog: Blog): BlogContent => ({
  kind: blog.kind,
  title: blog.title,
  slug: blog.slug,
  metaTitle: blog.metaTitle,
  metaDescription: blog.metaDescription,
  primaryKeyword: blog.primaryKeyword,
  keywords: blog.keywords,
  searchIntent: blog.searchIntent ?? '',
  content: blog.content,
  faq: blog.faq,
  sources: blog.sources,
  featuredImage: featuredImageView(blog.featuredImage),
  verification: blog.verification ?? null,
  images: imagesView(blog.images),
  entities: blog.plan?.entities ?? [],
  mainEntity: blog.plan?.mainEntity ?? ''
})

const sectionHeadings = (blog: Blog) =>
  docOutline(blog.content)
    .filter(heading => heading.level === 2)
    .map(heading => heading.text)

const excerpt = (sentence: string) =>
  sentence.length > 80 ? `${sentence.slice(0, 77)}…` : sentence

/** The claims to judge, each with its source's title and passages. */
function claimsToJudge(doc: BlogDoc, sources: BlogSource[]): JudgeClaim[] {
  const byId = new Map(sources.map(source => [source.id, source]))
  return citedClaims(doc, sources).map(claim => {
    const source = byId.get(claim.sourceId)!
    return {
      ...claim,
      sourceTitle: source.title,
      quotes: sourceQuotes(source)
    }
  })
}

type Judged = {
  verdicts: Map<
    string,
    {
      sourceId: string
      sentence: string
      verdict: BlogVerification['citations'][number]['verdict']
      reason: string
    }
  >
  issues: Array<{
    sentence: string
    issue: VerificationIssueKind
    note: string
  }>
}

/** Sentences that state a figure in no source and not in the author's details. */
function inventedFigureSentences(
  doc: BlogDoc,
  figureText: string
): Array<{ sentence: string; figures: string[] }> {
  const known = figureText.toLowerCase()
  const knownFigures = new Set(extractNumbers(figureTextOf(known)))
  return docSentences(doc)
    .filter(sentence => !sentence.inExample)
    .map(sentence => ({
      sentence: sentence.text,
      figures: extractNumbers(sentence.text).filter(
        figure => !knownFigures.has(figure) && !statesFigure(known, figure)
      )
    }))
    .filter(found => found.figures.length > 0)
}

/**
 * Sentences that repeat a run of another publisher's words without quotation
 * marks: the copied_source_text check, found per sentence so the fix pass can
 * rewrite them. Block quotes are quotations already.
 */
function copiedSentences(
  content: { doc: BlogDoc; faq: FaqItem[] },
  evidenceTexts: string[],
  minWords: number
): Array<{ sentence: string; text: string }> {
  if (evidenceTexts.length === 0) return []
  const sentences = [
    ...docSentences(content.doc)
      .filter(sentence => !sentence.inQuote)
      .map(sentence => sentence.text),
    ...content.faq.flatMap(item =>
      sentenceRanges(item.answer).map(([from, to]) =>
        item.answer.slice(from, to).trim()
      )
    )
  ]
  return sentences.flatMap(sentence => {
    const copied = longestSharedRun(sentence, evidenceTexts)
    return copied.length >= minWords ? [{ sentence, text: copied.text }] : []
  })
}

const ISSUE_PROBLEMS: Record<string, string> = {
  fact_without_source:
    'It states a specific fact with no source. Link the source that supports it, or remove the fact.',
  hypothetical_as_fact:
    'It presents a made-up scenario as something that happened. Remove it, or say plainly that it is an illustration.',
  sample_data_as_real:
    'It presents sample data from a product demo or screenshot as real. Remove the detail.',
  opinion_as_fact:
    'It states a contested judgment as established fact. Give the reason that supports it, or narrow the wording to what is defensible ("often", "for most distributors"); do not just add "in our view".',
  generic_passage:
    'It could sit in any article on this topic and tells this reader nothing. Replace it with the specific point, example or figure it gestures at, or drop it.',
  repeats_earlier_point:
    'It repeats a point the piece already made. Drop it, or make it add something new.',
  research_narration:
    'It talks about the research or the writing, not the subject. Say the point about the subject plainly, or drop the sentence.'
}

/** What the quality checks found sentence by sentence, for the fix pass. */
export type QualityFindings = {
  attributions: Array<{ sentence: string; name: string }>
  quotes: Array<{ sentence: string; quote: string }>
  weak: Array<{ sentence: string; sourceId: string; why: string }>
  generic: Array<{ sentence: string; phrases: string[] }>
  stuffed: string[]
  /** Sentences claiming first-hand experience the author's details do not give. */
  experience?: Array<{ sentence: string; phrases: string[] }>
  /** Sentences about the research instead of the subject. */
  narration?: Array<{ sentence: string; phrases: string[] }>
  /** "In our view" past the allowance. */
  qualifiers?: Array<{ sentence: string; phrase: string }>
  /** Sentences that say again what one just before them said. */
  echoed?: Array<{ sentence: string; echoes: string }>
  /** Statistics stated again past their second time. */
  restated?: Array<{ sentence: string; figure: string; first: string }>
  /** FAQ answers that open without answering. */
  nonAnswers?: Array<{ question: string; sentence: string }>
  /** The last sentence, when it is a question to the reader. */
  closingQuestion?: string | null
  /** Sentences using wording the author has taken out of earlier pieces. */
  learned?: Array<{ sentence: string; phrases: string[] }>
  /** The first sentence, when it starts the way an earlier piece did. */
  opening?: { sentence: string; earlier: string } | null
}

const NO_QUALITY: QualityFindings = {
  attributions: [],
  quotes: [],
  weak: [],
  generic: [],
  stuffed: []
}

/** What to rewrite, most serious first, each sentence once. */
export function fixesFor(input: {
  judged: Judged | null
  problems: CitationProblem[]
  invented: Array<{ sentence: string; figures: string[] }>
  copied: Array<{ sentence: string; text: string }>
  quality?: QualityFindings
}): SentenceFix[] {
  const quality = input.quality ?? NO_QUALITY
  const quoted = (figures: string[] = []) =>
    figures.map(f => `"${f}"`).join(', ')
  const candidates: Array<Omit<SentenceFix, 'id'>> = []
  for (const verdict of input.judged?.verdicts.values() ?? []) {
    if (verdict.verdict === 'unsupported') {
      candidates.push({
        sentence: verdict.sentence,
        problem: `The source it links [${verdict.sourceId}] does not support it: ${verdict.reason} Change the claim to what the source says, link a source that supports it, or remove it.`,
        sourceId: verdict.sourceId
      })
    }
  }
  for (const problem of input.problems) {
    if (problem.rule === 'figure_not_in_source') {
      candidates.push({
        sentence: problem.sentence,
        problem: `Its figure ${quoted(problem.figures)} is not in the source it links [${problem.sourceId}]. Link the source that gives the figure, or change it to what the source says.`,
        ...(problem.sourceId && { sourceId: problem.sourceId })
      })
    }
  }
  for (const found of input.invented) {
    candidates.push({
      sentence: found.sentence,
      problem: `${quoted(found.figures)} is in none of the sources or the author's details. Remove it, or use a figure a source gives (linked to that source).`
    })
  }
  for (const found of quality.attributions) {
    candidates.push({
      sentence: found.sentence,
      problem: `It credits ${found.name}, which none of the sources or the author's details mention. Credit the source that actually says it (and link it), or remove the attribution and the claim it carries.`
    })
  }
  for (const found of quality.quotes) {
    candidates.push({
      sentence: found.sentence,
      problem: `The quotation "${found.quote}" is in no source. Quote only words a source has, word for word, or say it in your own words without quotation marks and without putting it in anyone's mouth.`
    })
  }
  for (const issue of input.judged?.issues ?? []) {
    if (
      issue.issue === 'sample_data_as_real' ||
      issue.issue === 'hypothetical_as_fact'
    ) {
      candidates.push({
        sentence: issue.sentence,
        problem: ISSUE_PROBLEMS[issue.issue]!
      })
    }
  }
  for (const verdict of input.judged?.verdicts.values() ?? []) {
    if (verdict.verdict === 'partial') {
      candidates.push({
        sentence: verdict.sentence,
        problem: `The source it links [${verdict.sourceId}] supports only part of it: ${verdict.reason} Say only what the source supports.`,
        sourceId: verdict.sourceId
      })
    }
  }
  for (const problem of input.problems) {
    if (problem.rule === 'uncited_figure') {
      candidates.push({
        sentence: problem.sentence,
        problem: `It states ${quoted(problem.figures)} from a source without linking it. Name the source and link it in this sentence.`
      })
    } else if (problem.rule === 'unlabelled_specific') {
      candidates.push({
        sentence: problem.sentence,
        problem: `It gives ${quoted(problem.figures)} as if it happened. Remove the detail; an illustration belongs in a hypothetical example.`
      })
    }
  }
  for (const issue of input.judged?.issues ?? []) {
    if (
      issue.issue === 'fact_without_source' ||
      issue.issue === 'opinion_as_fact'
    ) {
      candidates.push({
        sentence: issue.sentence,
        problem: ISSUE_PROBLEMS[issue.issue]!
      })
    }
  }
  for (const found of quality.experience ?? []) {
    candidates.push({
      sentence: found.sentence,
      problem: `${quoted(found.phrases)} claims first-hand experience the author's details do not give. Say it without the claim, or attribute it to a source that reports it.`
    })
  }
  for (const found of quality.narration ?? []) {
    candidates.push({
      sentence: found.sentence,
      problem: `${quoted(found.phrases)} talks about the research or the writing, not the subject. Say the point about the subject plainly (keeping any supported fact and its link), or return an empty replacement to drop the sentence.`
    })
  }
  for (const found of quality.nonAnswers ?? []) {
    candidates.push({
      sentence: found.sentence,
      problem: `This opens the FAQ answer to "${found.question}" without answering it. Replace it with the direct answer: yes or no, a figure from the sources, a definition, a recommendation, or the two or three things the answer depends on and what each case looks like.`
    })
  }
  for (const found of quality.weak) {
    candidates.push({
      sentence: found.sentence,
      problem: `Its figure rests only on ${found.why}. Name the source in the sentence ("according to …"), link a stronger source that gives the figure, or remove the figure.`,
      sourceId: found.sourceId
    })
  }
  for (const found of input.copied) {
    candidates.push({
      sentence: found.sentence,
      problem: `"${found.text}" is word for word from a source. Say it in your own words and keep its link, or put the exact words in quotation marks and name the source.`
    })
  }
  for (const issue of input.judged?.issues ?? []) {
    if (
      issue.issue === 'generic_passage' ||
      issue.issue === 'repeats_earlier_point' ||
      issue.issue === 'research_narration'
    ) {
      candidates.push({
        sentence: issue.sentence,
        problem: ISSUE_PROBLEMS[issue.issue]!
      })
    }
  }
  for (const found of quality.echoed ?? []) {
    candidates.push({
      sentence: found.sentence,
      problem: `It says again what "${excerpt(found.echoes)}" just said. If it adds a fact that sentence lacks, keep only that fact, in a short sentence with its link; otherwise return an empty replacement to drop it.`
    })
  }
  for (const found of quality.restated ?? []) {
    candidates.push({
      sentence: found.sentence,
      problem: `It states ${found.figure} again, already given in "${excerpt(found.first)}". Build on it without restating the number or re-explaining its source, or drop the sentence.`
    })
  }
  for (const found of quality.qualifiers ?? []) {
    candidates.push({
      sentence: found.sentence,
      problem: `"${found.phrase}" is one qualifier too many: the piece already marks its contested views. State the judgment with its reason, without the qualifier.`
    })
  }
  if (quality.closingQuestion) {
    candidates.push({
      sentence: quality.closingQuestion,
      problem:
        'The piece ends on a question to the reader, who cannot answer it on a web page. Replace it with the next step stated as an invitation, or drop it.'
    })
  }
  for (const found of quality.generic) {
    candidates.push({
      sentence: found.sentence,
      problem: `${quoted(found.phrases)} is generic AI wording. Say the specific thing plainly, keeping the facts and links.`
    })
  }
  for (const found of quality.learned ?? []) {
    candidates.push({
      sentence: found.sentence,
      problem: `${quoted(found.phrases)} is wording the author has taken out of earlier pieces. Say it another way, keeping the facts and links.`
    })
  }
  if (quality.opening) {
    candidates.push({
      sentence: quality.opening.sentence,
      problem: `An earlier piece on this site opened with the same words ("${excerpt(quality.opening.earlier)}"). Start this sentence differently, keeping what it says, its facts and its links.`
    })
  }
  for (const sentence of quality.stuffed) {
    candidates.push({
      sentence,
      problem:
        'The keyword is repeated in sentence after sentence. Keep the meaning, but use a secondary keyword, a plain synonym or a pronoun instead of the exact phrase here.'
    })
  }
  const seen = new Set<string>()
  const fixes: SentenceFix[] = []
  for (const candidate of candidates) {
    if (seen.has(candidate.sentence)) continue
    seen.add(candidate.sentence)
    fixes.push({ id: `F${fixes.length + 1}`, ...candidate })
    if (fixes.length >= MAX_FIXES) break
  }
  return fixes
}

/** The quality checks' sentence findings, as the fix pass reads them. */
export function qualityForFixes(input: {
  doc: BlogDoc
  faq: FaqItem[]
  sources: BlogSource[]
  authorText: string
  authorPosts: string
  primaryKeyword: string
  keywords: string[]
  /** Wording the author's learned preferences rule out. */
  avoidPhrases?: string[]
  /** How the identity's earlier pieces opened. */
  earlierOpenings?: string[]
}): QualityFindings {
  const evidence = {
    doc: input.doc,
    faq: input.faq,
    sources: input.sources,
    authorText: input.authorText
  }
  const sentences = docSentences(input.doc)
    .filter(sentence => !sentence.inQuote && !sentence.inTable)
    .map(sentence => sentence.text)
  const faqSentences = input.faq.flatMap(item =>
    sentenceRanges(item.answer).map(([from, to]) =>
      item.answer.slice(from, to).trim()
    )
  )
  return {
    attributions: findInventedAttributions(evidence),
    quotes: findUnverifiedQuotes(evidence),
    weak: findWeakSourceClaims(input.doc, input.sources),
    generic: findGenericWording(sentences, input.authorPosts),
    experience: sentences.flatMap(sentence => {
      const phrases = findExperienceClaims(sentence).filter(
        phrase =>
          !`${input.authorText}\n${input.authorPosts}`
            .toLowerCase()
            .includes(phrase.toLowerCase())
      )
      return phrases.length > 0 ? [{ sentence, phrases }] : []
    }),
    stuffed: keywordStuffing({
      doc: input.doc,
      primaryKeyword: input.primaryKeyword,
      keywords: input.keywords
    }).sentences,
    narration: findResearchNarration([...sentences, ...faqSentences]),
    qualifiers: findStackedQualifiers(sentences),
    restated: findRepeatedFigures(input.doc),
    echoed: findEchoedSentences(input.doc),
    nonAnswers: findFaqNonAnswers(input.faq),
    closingQuestion: closingQuestion(input.doc),
    learned: findLearnedWording(
      [...sentences, ...faqSentences],
      input.avoidPhrases ?? []
    ),
    opening: findRepeatedOpening(input.doc, input.earlierOpenings ?? [])
  }
}

/** The problems a check found, as verification issues, for sentences still there. */
function issuesOf(
  problems: CitationProblem[],
  judged: Judged | null,
  doc: BlogDoc
): BlogVerification['issues'] {
  const present = new Set(docSentences(doc).map(s => s.text))
  const issues: BlogVerification['issues'] = []
  for (const problem of problems) {
    const issue: VerificationIssueKind =
      problem.rule === 'chart_value_not_in_source'
        ? 'figure_not_in_source'
        : problem.rule
    issues.push({
      sentence: problem.sentence,
      issue,
      note: problem.figures?.length
        ? `Figures: ${problem.figures.join(', ')}`
        : ''
    })
  }
  for (const issue of judged?.issues ?? []) {
    if (present.has(issue.sentence)) issues.push(issue)
  }
  return issues
}

/** One of the author's own pictures for the text, as the plan reads it. */
type OwnPicture = {
  id: string
  description: string
  alt: string
  caption: string
}

/**
 * The author's own pictures for this generation. A first generation reads
 * every picture uploaded with the form (and an uploaded featured image) with
 * a vision model for what it shows, its alt text and caption, using the
 * author's note; a regeneration takes the pictures its text shows with the
 * words they have there, and reads none again.
 */
async function gatherOwnPictures(
  row: Blog,
  regenerating: boolean,
  brief: BlogBrief,
  d: BlogRunDeps,
  abortSignal: AbortSignal
): Promise<{
  pictures: OwnPicture[]
  featured: {
    description: string
    text: { alt: string; caption: string } | null
  } | null
  usage: CallUsage
}> {
  let usage: CallUsage = EMPTY_USAGE
  const title = row.title || brief.topic
  const uploaded = (row.images ?? []).filter(image => image.origin === 'upload')
  const featured =
    row.featuredImage?.status === 'ready' &&
    row.featuredImage.origin === 'upload'
      ? row.featuredImage
      : null

  if (regenerating) {
    const shown = new Map(
      docImages(row.content).map(node => [node.attrs.imageId, node])
    )
    return {
      pictures: uploaded.flatMap(image => {
        const node = shown.get(image.id)
        if (!node) return []
        const { alt, caption } = node.attrs
        return [
          {
            id: image.id,
            description:
              [alt, caption].filter(Boolean).join(' ') || image.concept,
            alt,
            caption
          }
        ]
      }),
      featured: featured
        ? {
            description: [featured.alt, featured.caption]
              .filter(Boolean)
              .join(' '),
            text: null
          }
        : null,
      usage
    }
  }

  const describe = async (
    src: string,
    role: 'featured' | 'section',
    note: string
  ) => {
    const result = await d.describePicture({
      picture: src,
      title,
      role,
      note,
      abortSignal
    })
    usage = addUsage(usage, result.usage)
    return result.text
  }
  const [featuredText, ...texts] = await Promise.all([
    featured
      ? describe(featured.src, 'featured', featured.alt)
      : Promise.resolve(null),
    ...uploaded.map(image => describe(image.src, 'section', image.concept))
  ])
  return {
    pictures: uploaded.map((image, i) => {
      const text = texts[i]
      return {
        id: image.id,
        description: [
          text?.description,
          image.concept && `The author says: ${image.concept}`
        ]
          .filter(Boolean)
          .join(' '),
        alt: text?.alt || image.concept,
        caption: text?.caption ?? ''
      }
    }),
    featured: featured
      ? {
          description: [
            featuredText?.description,
            featured.alt && `The author says: ${featured.alt}`
          ]
            .filter(Boolean)
            .join(' '),
          text: featuredText
            ? { alt: featuredText.alt, caption: featuredText.caption }
            : null
        }
      : null,
    usage
  }
}

/**
 * Where the author's own pictures go: where the plan put them, or without
 * a plan one to a section from the first.
 */
function ownPlacements(
  plan: BlogPlan | null,
  pictures: OwnPicture[]
): Array<{ sectionIndex: number; node: BlogImageNode }> {
  const byId = new Map(pictures.map(picture => [picture.id, picture]))
  const placements = plan
    ? (plan.ownPictures ?? []).filter(p => byId.has(p.pictureId))
    : pictures.map((picture, i) => ({
        pictureId: picture.id,
        sectionIndex: i + 1,
        alt: picture.alt,
        caption: picture.caption
      }))
  return placements.map(p => ({
    sectionIndex: p.sectionIndex,
    node: {
      type: 'image',
      attrs: { imageId: p.pictureId, alt: p.alt, caption: p.caption }
    }
  }))
}

/**
 * Runs the generation `claim` holds: 'saved', 'failed' (recorded on the
 * blog), or 'lost' when a newer claim replaced it (nothing written).
 */
export async function runBlogGeneration(
  claim: BlogClaim,
  options: {
    instruction?: string | null
    researchAgain?: boolean
    /** Make a new featured image even though the blog has one. */
    newImage?: boolean
    /** The brief's reference links changed: read them again. */
    linksChanged?: boolean
  } = {},
  deps: Partial<BlogRunDeps> = {}
): Promise<'saved' | 'failed' | 'lost'> {
  const d: BlogRunDeps = { ...DEFAULT_DEPS, ...deps }
  const instruction = options.instruction ?? null
  let usage: CallUsage = EMPTY_USAGE
  const runAbort = new AbortController()
  const imageAbort = new AbortController()
  runAbort.signal.addEventListener('abort', () => imageAbort.abort(), {
    once: true
  })
  const runKey = activeKey(claim.blogId, claim.claimedAt)
  activeGenerations.set(runKey, runAbort)
  let watchTimer: ReturnType<typeof setInterval> | null = null
  // The image once it is made, so a failure later still keeps it.
  let madeImage: FeaturedImage | null = null
  // Section pictures made so far: kept with the blog even if writing fails.
  const madePictures: Array<{ planned: PlannedImage; image: BlogImage }> = []
  // Research done this time: kept with an unwritten blog if a later step
  // fails, so its retry need not research again.
  const researched: {
    sources?: BlogSource[]
    searchQuestions?: SearchQuestion[]
  } = {}
  try {
    const [row] = await d.db
      .select()
      .from(blogsTable)
      .where(eq(blogsTable.id, claim.blogId))
    if (
      !row ||
      row.generationStatus !== 'generating' ||
      row.generationStartedAt?.getTime() !== claim.claimedAt.getTime()
    ) {
      return 'lost'
    }
    if (d.pollClaimMs > 0) {
      watchTimer = setInterval(() => {
        if (runAbort.signal.aborted) return
        try {
          void Promise.resolve(
            d.db
              .select({
                generationStatus: blogsTable.generationStatus,
                generationStartedAt: blogsTable.generationStartedAt
              })
              .from(blogsTable)
              .where(eq(blogsTable.id, claim.blogId))
              .limit(1)
          )
            .then(([current]) => {
              if (
                !current ||
                current.generationStatus !== 'generating' ||
                current.generationStartedAt?.getTime() !==
                  claim.claimedAt.getTime()
              ) {
                runAbort.abort()
              }
            })
            .catch(() => {})
        } catch {
          // Ignore sync errors from partial test doubles.
        }
      }, d.pollClaimMs)
      watchTimer.unref?.()
    }
    // A blog with text is being regenerated: its text is kept as a version.
    const regenerating = row.wordCount > 0 || row.title.trim() !== ''
    // What the author wants changed, and the text it changes: a new version
    // with a request revises the current one; without, it is a fresh take.
    const request = regenerating ? instruction : null
    const currentText = request
      ? blogToMarkup({ title: row.title, content: row.content, faq: row.faq })
      : null
    // A regeneration writes for the keywords as they now stand (edited in
    // the SEO panel, or chosen by the model the first time), not as first asked.
    const brief: BlogBrief = {
      ...row.brief,
      caseDetails: row.brief.caseDetails ?? '',
      ...(regenerating && {
        primaryKeyword: row.primaryKeyword || row.brief.primaryKeyword,
        secondaryKeywords:
          row.keywords.length > 0 ? row.keywords : row.brief.secondaryKeywords
      })
    }
    const remaining = () =>
      GENERATION_BUDGET_MS - (d.now() - claim.claimedAt.getTime())
    // A newer claim (a restart or a regeneration), a cancellation, or a deleted blog:
    // the save would discard everything this run writes, so it stops before
    // paying for the next model calls, and its images stop too.
    const stillClaimed = async (stage: Parameters<typeof setBlogStage>[2]) => {
      if (runAbort.signal.aborted) return false
      if (await setBlogStage(d.db, claim, stage)) return true
      runAbort.abort()
      return false
    }
    const notes: string[] = []
    // The author's own pictures, described while the research runs.
    const ownJob = gatherOwnPictures(
      row,
      regenerating,
      brief,
      d,
      imageAbort.signal
    )
    // Awaited before planning; a failure meanwhile must not go unhandled.
    ownJob.catch(() => {})
    const { ctx, idea } = await d.loadContext(row)
    if (runAbort.signal.aborted) throw new Error('Generation cancelled')
    const ownLinks = ownLinksOf(ctx)

    // Sources, and beside them the pages of the site it could link to and
    // the questions people search (asked again only with new research).
    // Saved sources seen only in a search snippet (kept by versions before
    // snippets stopped counting) are not relied on again.
    let sources = readSourcesOnly(row.sources).kept.map(source => ({
      ...source,
      cited: false
    }))
    const links = d
      .gatherLinks(ctx, { blogId: row.id, abortSignal: runAbort.signal })
      .catch(() => ({ candidates: [] as LinkCandidate[], related: [] }))
    // What Google search shows the identity's blogs for, when it was read.
    const searchJob = d
      .searchLearning(row.accountId, { id: row.id, publishedUrl: row.publishedUrl })
      .catch(() => null)
    // Research is done when there is none yet or new research is asked for.
    // A first generation has none, unless an earlier attempt that failed
    // after its research kept it (failBlogGeneration): the brief is the same.
    const researching = sources.length === 0 || Boolean(options.researchAgain)
    const questionsJob: Promise<GatheredQuestions> = researching
      ? d
          .gatherQuestions(ctx, brief, { abortSignal: runAbort.signal })
          .catch(() => ({ questions: [], phrases: [], usage: EMPTY_USAGE }))
      : Promise.resolve({
          questions: row.searchQuestions ?? [],
          phrases: [],
          usage: EMPTY_USAGE
        })
    if (researching) {
      const gathered = await d.gatherSources(ctx, {
        brief,
        idea,
        kind: row.kind,
        abortSignal: runAbort.signal,
        onStage: stage => setBlogStage(d.db, claim, stage)
      })
      usage = addUsage(usage, gathered.usage)
      sources = gathered.sources
      researched.sources = gathered.sources
      notes.push(...gathered.notes)
    } else if (options.linksChanged) {
      // Only the author's links changed: the rest of the pool is kept.
      if (!(await stillClaimed('research'))) {
        if (runAbort.signal.aborted) throw new Error('Generation cancelled')
        return 'lost'
      }
      const refreshed = await d.refreshAuthorLinks(ctx, {
        brief,
        saved: sources
      })
      sources = refreshed.sources
      researched.sources = refreshed.sources
      notes.push(...refreshed.notes)
    }
    const { candidates } = await links
    const searchLearning = await searchJob
    const asked = await questionsJob
    usage = addUsage(usage, asked.usage)
    if (researching) researched.searchQuestions = asked.questions
    if (runAbort.signal.aborted) throw new Error('Generation cancelled')

    // A blog that has pictures keeps them on a regeneration unless new ones
    // are asked for; a first generation, or one with none, gets new ones.
    const hasPictures =
      row.featuredImage?.status === 'ready' || (row.images ?? []).length > 0
    const newPictures =
      !regenerating || Boolean(options.newImage) || !hasPictures
    const own = await ownJob
    usage = addUsage(usage, own.usage)
    if (runAbort.signal.aborted) throw new Error('Generation cancelled')

    // The plan.
    let plan: BlogPlan | null = null
    const planTime = Math.min(
      BLOG_PLANNING_TIMEOUT_MS,
      remaining() - PLAN_RESERVE_MS
    )
    if (planTime >= MIN_PLANNING_MS) {
      if (!(await stillClaimed('planning'))) {
        if (runAbort.signal.aborted) throw new Error('Generation cancelled')
        return 'lost'
      }
      try {
        const planned = await d.planBlog(
          {
            ctx,
            kind: row.kind,
            brief,
            sources,
            idea,
            candidates,
            allowedLinks: ownLinks,
            questions: asked.questions,
            phrases: asked.phrases,
            searchLearning,
            newPictures,
            ...(newPictures &&
              own.pictures.length > 0 && { ownPictures: own.pictures }),
            ...(own.featured && { ownFeatured: own.featured.description }),
            ...(request && { request, current: currentText })
          },
          { timeoutMs: planTime, abortSignal: runAbort.signal }
        )
        usage = addUsage(usage, planned.usage)
        plan = planned.plan
      } catch (error) {
        if (error instanceof SkillError) {
          usage = addUsage(usage, error.usage)
          if (
            runAbort.signal.aborted ||
            ['spend_limit', 'quota_exceeded', 'not_configured'].includes(
              error.reason
            )
          ) {
            throw error
          }
        }
        if (runAbort.signal.aborted) throw error
        console.warn(
          'Blog planning failed; the writer plans for itself:',
          error
        )
        notes.push('Planned while writing: the planning step did not finish.')
      }
    } else {
      notes.push(
        'Planned while writing: there was no time for a separate plan.'
      )
    }

    // The text, and the featured image beside it.
    if (!(await stillClaimed('writing'))) {
      if (runAbort.signal.aborted) throw new Error('Generation cancelled')
      return 'lost'
    }
    // An image the blog already has stays: one kept from a failed first
    // generation too. A regeneration makes a new one only when asked, and
    // never in place of the author's own.
    const keepImage =
      row.featuredImage?.status === 'ready' &&
      (!options.newImage || row.featuredImage.origin === 'upload')
    const theme = ctx.brand ?? DEFAULT_BRAND_THEME
    const look = plan?.imageDirection || undefined
    // The featured image's result (made or failed) once it is in.
    let featuredResult: FeaturedImage | null = null
    const image = keepImage
      ? null
      : d
          .makeFeaturedImage({
            blogId: row.id,
            title: plan?.workingTitle || brief.topic,
            concept:
              plan?.featuredImage.concept ||
              `An editorial picture about ${brief.topic}`,
            alt: plan?.featuredImage.alt || brief.topic,
            style: plan?.featuredImage.style ?? 'photo',
            theme,
            look,
            abortSignal: imageAbort.signal
          })
          .then(result => {
            usage = addUsage(usage, result.usage)
            const made: FeaturedImage =
              result.image.status === 'ready' && plan?.featuredImage.caption
                ? { ...result.image, caption: plan.featuredImage.caption }
                : result.image
            if (made.status === 'ready') madeImage = made
            featuredResult = made
            return made
          })
          .catch((error): FeaturedImage => {
            featuredResult = {
              status: 'failed',
              error:
                error instanceof Error
                  ? error.message
                  : 'The image could not be made.',
              alt: plan?.featuredImage.alt || brief.topic,
              prompt: ''
            }
            return featuredResult
          })
    // The section pictures the plan asked for, made beside the text.
    const pictureFailures: string[] = []
    const pictureJobs = (newPictures ? (plan?.supportingImages ?? []) : []).map(
      planned =>
        d
          .makeSupportingImage({
            blogId: row.id,
            title: plan?.workingTitle || brief.topic,
            section: plan?.sections[planned.sectionIndex - 1]?.heading ?? '',
            concept: planned.concept,
            alt: planned.alt,
            caption: planned.caption,
            style: planned.style,
            theme,
            look,
            abortSignal: imageAbort.signal
          })
          .then(result => {
            usage = addUsage(usage, result.usage)
            if (result.image)
              madePictures.push({ planned, image: result.image })
            else pictureFailures.push(result.error ?? 'it could not be made')
          })
          .catch(error => {
            pictureFailures.push(
              error instanceof Error ? error.message : 'it could not be made'
            )
          })
    )

    const input: BlogPromptInput = {
      ctx,
      kind: row.kind,
      brief,
      sources,
      idea,
      ownLinks,
      plan
    }
    const mode = regenerating
      ? {
          regenerate: {
            current: {
              title: row.title,
              outline: sectionHeadings(row),
              text: currentText
            },
            instruction: request
          }
        }
      : {}
    const writeTime = () =>
      Math.max(
        MIN_WRITING_MS,
        Math.min(BLOG_WRITING_TIMEOUT_MS, remaining() - CHECK_RESERVE_MS)
      )
    let written: Awaited<ReturnType<typeof writeBlog>>
    try {
      written = await d.writeBlog(input, {
        ...mode,
        timeoutMs: writeTime(),
        abortSignal: runAbort.signal
      })
      usage = addUsage(usage, written.usage)
    } catch (error) {
      if (error instanceof SkillError) usage = addUsage(usage, error.usage)
      // A failed answer (an incomplete blog, one that missed the schema; not
      // a limit, not the clock, not cancelled) is worth one more try while there is time:
      // the same call usually succeeds the second time, and the blog is
      // otherwise lost.
      const retry =
        !runAbort.signal.aborted &&
        error instanceof SkillError &&
        error.reason === 'failed' &&
        remaining() - CHECK_RESERVE_MS >= 60_000
      if (!retry) throw error
      written = await d.writeBlog(input, {
        ...mode,
        timeoutMs: writeTime(),
        abortSignal: runAbort.signal
      })
      usage = addUsage(usage, written.usage)
    }

    // The checks, and one round of fixes.
    if (!(await stillClaimed('checking'))) {
      if (runAbort.signal.aborted) throw new Error('Generation cancelled')
      return 'lost'
    }
    const clean = cleanBlogDraft(written.draft, {
      sources,
      ownLinks,
      // The author may ask a new version for an FAQ the brief did not want.
      faqWanted: brief.faq || request !== null,
      keyword: brief.primaryKeyword,
      briefKeywords: brief.secondaryKeywords,
      plan
    })
    const allowed = [
      ...sources.flatMap(source => (source.url ? [source.url] : [])),
      ...ownLinks,
      ...(plan?.internalLinks ?? []).map(link => link.url)
    ]
    const allow = (url: string) => isAllowedLink(url, allowed)
    const authorText = [accountTextOf(ctx), ...authorTexts(brief)].join('\n')
    const figureText = figureSourcesText(ctx, sources, authorTexts(brief))
    let doc = clean.doc
    let faq: FaqItem[] = clean.faq
    const flags = [...clean.flags]

    // `known`: verdicts already given, by source and sentence. A sentence the
    // fixes left as it was keeps its verdict, so only new ones are sent; the
    // whole article still is, for the issues the fixes may have changed.
    const judge = async (
      known?: Judged['verdicts']
    ): Promise<Judged | null> => {
      if (remaining() < MIN_CHECK_MS) return null
      const cited = claimsToJudge(doc, clean.sources)
      if (cited.length === 0) return { verdicts: new Map(), issues: [] }
      const claims = known
        ? cited.filter(
            claim => !known.has(`${claim.sourceId}\n${claim.sentence}`)
          )
        : cited
      try {
        const result = await d.judgeCitations(
          {
            claims,
            articleText: blogToText({ ...contentFor(), content: doc, faq })
          },
          {
            timeoutMs: Math.min(
              CITATION_CHECK_TIMEOUT_MS,
              remaining() - 15_000
            ),
            abortSignal: runAbort.signal
          }
        )
        usage = addUsage(usage, result.usage)
        const byId = new Map(claims.map(claim => [claim.id, claim]))
        const verdicts: Judged['verdicts'] = new Map()
        for (const verdict of result.verdicts) {
          const claim = byId.get(verdict.id)
          if (!claim) continue
          verdicts.set(`${claim.sourceId}\n${claim.sentence}`, {
            sourceId: claim.sourceId,
            sentence: claim.sentence,
            verdict: verdict.verdict,
            reason: verdict.reason
          })
        }
        // A checker may quote part of a sentence: the issue is the whole one,
        // or nothing when the quote is not in the piece.
        const issues = result.issues.flatMap(issue => {
          const sentence = wholeSentence(doc, issue.sentence)
          return sentence ? [{ ...issue, sentence }] : []
        })
        return { verdicts, issues }
      } catch (error) {
        if (error instanceof SkillError) usage = addUsage(usage, error.usage)
        if (runAbort.signal.aborted) throw error
        console.warn(
          'Blog citation check failed; keeping the checks without a model:',
          error
        )
        return null
      }
    }
    const contentFor = (): BlogContent => ({
      kind: row.kind,
      title: clean.title,
      slug: clean.slug,
      metaTitle: clean.metaTitle,
      metaDescription: clean.metaDescription,
      primaryKeyword: clean.primaryKeyword,
      keywords: clean.keywords,
      searchIntent: clean.searchIntent,
      content: doc,
      faq,
      sources: clean.sources,
      featuredImage: null,
      verification: null
    })

    let judged = await judge()
    let problems = checkCitations({ doc, sources: clean.sources, authorText })
    const fixes = fixesFor({
      judged,
      problems,
      invented: inventedFigureSentences(doc, figureText),
      copied: copiedSentences(
        { doc, faq },
        thirdPartyTexts(clean.sources),
        writingSettingsForVoice(ctx.voice, ctx.samplePosts).thresholds
          ?.copiedRunWords ?? DEFAULT_WRITING_THRESHOLDS.copiedRunWords
      ),
      quality: qualityForFixes({
        doc,
        faq,
        sources: clean.sources,
        authorText,
        authorPosts: authorPostsOf(ctx),
        primaryKeyword: clean.primaryKeyword,
        keywords: clean.keywords,
        ...learnedChecksOf(ctx)
      })
    })
    if (fixes.length > 0 && remaining() >= MIN_FIX_MS) {
      try {
        const fixed = await d.fixBlogSentences(
          { ctx, kind: row.kind, brief, sources: clean.sources, fixes },
          {
            timeoutMs: Math.min(
              SENTENCE_FIX_TIMEOUT_MS,
              remaining() - CHECK_RESERVE_MS
            ),
            abortSignal: runAbort.signal
          }
        )
        usage = addUsage(usage, fixed.usage)
        const byId = new Map(fixes.map(fix => [fix.id, fix]))
        const before = JSON.stringify({ doc, faq })
        const applied = applySentenceFixes(
          { doc, faq },
          fixed.replacements.flatMap(({ id, replacement }) => {
            const fix = byId.get(id)
            return fix ? [{ sentence: fix.sentence, replacement }] : []
          }),
          allow
        )
        doc = applied.doc
        faq = applied.faq
        flags.push(
          ...Array.from(new Set(applied.removedLinks)).map(
            url => `Removed a link to ${url} that was not among the sources.`
          )
        )
        // What changed is checked again; what did not keeps its verdict.
        // When no fix could be applied the text is the same, so the first
        // check still holds and is not paid for twice.
        const previous = judged
        const changed = JSON.stringify({ doc, faq }) !== before
        const again = changed ? await judge(previous?.verdicts) : null
        if (again) {
          for (const [key, verdict] of previous?.verdicts ?? []) {
            if (
              !again.verdicts.has(key) &&
              docSentences(doc).some(s => s.text === verdict.sentence)
            ) {
              again.verdicts.set(key, verdict)
            }
          }
          judged = again
        }
        problems = checkCitations({ doc, sources: clean.sources, authorText })
      } catch (error) {
        if (error instanceof SkillError) usage = addUsage(usage, error.usage)
        if (runAbort.signal.aborted) throw error
        console.warn(
          'Blog sentence fixes failed; keeping the text as written:',
          error
        )
      }
    }

    // A link whose source does not say what its sentence claims comes off.
    const sourceById = new Map(clean.sources.map(source => [source.id, source]))
    const present = new Set(docSentences(doc).map(s => s.text))
    const unsupported = [...(judged?.verdicts.values() ?? [])].filter(
      verdict =>
        verdict.verdict === 'unsupported' &&
        present.has(verdict.sentence) &&
        sourceById.get(verdict.sourceId)?.url
    )
    const removedLinks: BlogVerification['removedLinks'] = []
    if (unsupported.length > 0) {
      const result = unlinkSentences(
        doc,
        unsupported.map(verdict => ({
          sentence: verdict.sentence,
          url: sourceById.get(verdict.sourceId)!.url!
        }))
      )
      doc = result.doc
      for (const verdict of unsupported) {
        removedLinks.push({
          sourceId: verdict.sourceId,
          sentence: verdict.sentence
        })
        flags.push(
          `Took the link to ${sourceById.get(verdict.sourceId)!.title} off "${excerpt(verdict.sentence)}": the source does not say it. Check the sentence before publishing.`
        )
      }
      problems = checkCitations({ doc, sources: clean.sources, authorText })
    }
    const verification: BlogVerification = {
      checkedAt: new Date(d.now()).toISOString(),
      citations: [...(judged?.verdicts.values() ?? [])]
        .filter(verdict => present.has(verdict.sentence))
        .map(verdict => ({
          sourceId: verdict.sourceId,
          sentence: verdict.sentence,
          verdict: verdict.verdict,
          reason: verdict.reason
        })),
      issues: issuesOf(problems, judged, doc),
      removedLinks
    }
    if (!judged) {
      notes.push(
        'The citations were checked by figure only: the full source check did not run. Use Check sources in the editor.'
      )
    }

    // The pictures, waited for until the budget runs out; what is not in by
    // then is given up rather than the text.
    let featuredImage: FeaturedImage | null | 'keep' = 'keep'
    const pending: Array<Promise<unknown>> = [
      ...(image ? [image] : []),
      ...pictureJobs
    ]
    if (pending.length > 0) {
      await Promise.race([
        Promise.allSettled(pending),
        d.sleep(Math.max(0, remaining() - IMAGE_MARGIN_MS))
      ])
    }
    const unfinishedPictures =
      pictureJobs.length - madePictures.length - pictureFailures.length
    if (image) {
      featuredImage = featuredResult ?? {
        status: 'failed',
        error: 'Making the image took too long. Make it again from the editor.',
        alt: plan?.featuredImage.alt || brief.topic,
        prompt: ''
      }
    } else if (own.featured?.text && row.featuredImage?.status === 'ready') {
      // The author's own featured image, with the words written for it.
      featuredImage = {
        ...row.featuredImage,
        alt: own.featured.text.alt || row.featuredImage.alt,
        caption: own.featured.text.caption || row.featuredImage.caption
      }
    }
    if ((image && !featuredResult) || unfinishedPictures > 0) imageAbort.abort()
    const missedPictures =
      pictureFailures.length + Math.max(0, unfinishedPictures)
    if (missedPictures > 0) {
      notes.push(
        `${missedPictures} section picture${missedPictures === 1 ? '' : 's'} could not be made in time; the piece is complete without ${missedPictures === 1 ? 'it' : 'them'}.`
      )
    }
    const newImages = madePictures.map(made => made.image)
    if (madePictures.some(made => made.image.flagged)) {
      notes.push(
        'A section picture may still have stray marks: check the pictures and their alt text.'
      )
    }
    // New pictures go where the plan put them, the author's own first; a
    // regeneration that keeps its pictures carries the earlier ones into the
    // matching sections.
    doc = newPictures
      ? placePictures(doc, [
          ...ownPlacements(plan, own.pictures),
          ...madePictures
            .slice()
            .sort((a, b) => a.planned.sectionIndex - b.planned.sectionIndex)
            .map(made => ({
              sectionIndex: made.planned.sectionIndex,
              node: {
                type: 'image' as const,
                attrs: {
                  imageId: made.image.id,
                  alt: made.planned.alt,
                  caption: made.planned.caption
                }
              }
            }))
        ])
      : carryPictures(row.content, doc)

    const content: BlogContent = {
      ...contentFor(),
      sources: clean.sources.map(source => ({
        ...source,
        cited:
          source.cited ||
          (source.url !== null &&
            docLinks(doc).some(
              href =>
                normalizeUrlForCompare(href) ===
                normalizeUrlForCompare(source.url!)
            ))
      })),
      featuredImage: featuredImageView(
        featuredImage === 'keep' ? row.featuredImage : featuredImage
      ),
      verification,
      images: imagesView([...(row.images ?? []), ...newImages]),
      entities: plan?.entities ?? [],
      mainEntity: plan?.mainEntity ?? ''
    }
    const checks = blogChecksFor(ctx, content, brief, {
      questions: asked.questions,
      definition: plan?.definition ?? ''
    })
    const placed = new Set(docLinks(doc).map(normalizeUrlForCompare))
    const titles = new Map(
      candidates.map(c => [normalizeUrlForCompare(c.url), c.title])
    )
    const internalLinks: InternalLink[] = (plan?.internalLinks ?? []).map(
      link => ({
        url: link.url,
        title: titles.get(normalizeUrlForCompare(link.url)) ?? link.anchor,
        anchor: link.anchor,
        reason: link.reason,
        placed: placed.has(normalizeUrlForCompare(link.url))
      })
    )
    if (blockingFindings(checks).length > 0) {
      flags.push('Some checks still fail: see the SEO panel before publishing.')
    }

    const result: GeneratedBlog = {
      title: content.title,
      slug: content.slug,
      metaTitle: content.metaTitle,
      metaDescription: content.metaDescription,
      primaryKeyword: content.primaryKeyword,
      keywords: content.keywords,
      content: doc,
      faq,
      sources: content.sources,
      wordCount: blogWordCount(doc, faq),
      checks,
      selfFlags: Array.from(
        new Set([...(written.draft.selfFlags ?? []), ...flags, ...notes])
      ),
      usage,
      model: written.modelId,
      searchIntent: content.searchIntent,
      plan,
      featuredImage,
      verification,
      internalLinks,
      searchQuestions: asked.questions,
      newImages,
      // Planning and writing read the same instructions, so the same skills.
      skillsUsed: skillsUsedFor(ctx.skills, { contentTypes: ['blog'], platforms: [] })
    }
    if (runAbort.signal.aborted) throw new Error('Generation cancelled')
    const saved = await saveGeneratedBlog(d.db, claim, result, {
      keepRevision: regenerating,
      instruction
    })
    return saved ? 'saved' : 'lost'
  } catch (error) {
    const aborted = runAbort.signal.aborted
    runAbort.abort()
    const kept = {
      featuredImage: madeImage,
      images: madePictures.map(made => made.image),
      ...researched
    }
    if (aborted) {
      await recordCancelledBlogWork(d.db, claim, usage, kept, new Date()).catch(
        () => false
      )
      return 'lost'
    }
    console.error(`Blog ${claim.blogId} could not be written:`, error)
    const recorded = await failBlogGeneration(
      d.db,
      claim,
      friendlyBlogError(error),
      usage,
      new Date(),
      kept
    ).catch(() => false)
    return recorded ? 'failed' : 'lost'
  } finally {
    if (watchTimer) clearInterval(watchTimer)
    activeGenerations.delete(runKey)
  }
}

/**
 * Writes one section of the identity's blog again (index 1 = the first H2
 * section) while the user waits, checks the citations of the new section,
 * and saves it as a new version.
 */
export async function rewriteBlogSectionNow(
  input: {
    accountId: string
    blogId: string
    sectionIndex: number
    instruction: string | null
    lockVersion: number
  },
  deps: Partial<BlogRunDeps> = {}
): Promise<
  SaveOutcome | { ok: false; reason: 'bad_section' | 'failed'; error: string }
> {
  const d: BlogRunDeps = { ...DEFAULT_DEPS, ...deps }
  const row = await findIdentityBlog(d.db, input.accountId, input.blogId)
  if (!row) return { ok: false, reason: 'not_found' }
  if (row.generationStatus === 'generating' && !isGenerationStale(row))
    return { ok: false, reason: 'generating' }
  if (row.lockVersion !== input.lockVersion)
    return { ok: false, reason: 'conflict' }

  const sections = docSections(row.content)
  const section = sections[input.sectionIndex]
  if (
    !Number.isInteger(input.sectionIndex) ||
    input.sectionIndex < 1 ||
    !section
  ) {
    return {
      ok: false,
      reason: 'bad_section',
      error:
        'That section is not in the blog any more. Reload to see it as it is.'
    }
  }

  const { ctx, idea } = await d.loadContext(row)
  const brief: BlogBrief = {
    ...row.brief,
    caseDetails: row.brief.caseDetails ?? ''
  }
  const promptInput: BlogPromptInput = {
    ctx,
    kind: row.kind,
    brief,
    sources: row.sources,
    idea,
    ownLinks: ownLinksOf(ctx),
    plan: row.plan ?? null
  }
  let usage: CallUsage = EMPTY_USAGE
  let written: Awaited<ReturnType<typeof writeBlogSection>>
  try {
    written = await d.writeBlogSection({
      ...promptInput,
      outline: sections.slice(1).map(s => s.heading ?? ''),
      section: {
        heading: section.heading,
        text: docText({ type: 'doc', content: section.blocks.slice(1) })
      },
      instruction: input.instruction
    })
    usage = addUsage(usage, written.usage)
  } catch (error) {
    return { ok: false, reason: 'failed', error: friendlyBlogError(error) }
  }

  const clean = cleanSectionDraft(written.section, {
    sources: row.sources,
    ownLinks: promptInput.ownLinks,
    fallbackHeading: section.heading ?? '',
    extraLinks: (row.internalLinks ?? []).map(link => link.url)
  })
  let content = replaceSection(
    row.content,
    input.sectionIndex,
    keepSectionPicture(section.blocks, clean.blocks)
  )

  // The new section's citations, checked; an unsupported link comes off.
  const sectionDoc: BlogDoc = { type: 'doc', content: clean.blocks }
  const claims = claimsToJudge(sectionDoc, clean.sources)
  const verdicts: BlogVerification['citations'] = []
  if (claims.length > 0) {
    try {
      const judged = await d.judgeCitations(
        // Only the verdicts are kept here, so no issues are asked for.
        { claims, articleText: docText(sectionDoc), verdictsOnly: true },
        { timeoutMs: 20_000 }
      )
      usage = addUsage(usage, judged.usage)
      const byId = new Map(claims.map(claim => [claim.id, claim]))
      for (const verdict of judged.verdicts) {
        const claim = byId.get(verdict.id)
        if (claim) {
          verdicts.push({
            sourceId: claim.sourceId,
            sentence: claim.sentence,
            verdict: verdict.verdict,
            reason: verdict.reason
          })
        }
      }
    } catch (error) {
      if (error instanceof SkillError) usage = addUsage(usage, error.usage)
    }
  }
  const sourceById = new Map(clean.sources.map(source => [source.id, source]))
  const unsupported = verdicts.filter(
    v => v.verdict === 'unsupported' && sourceById.get(v.sourceId)?.url
  )
  if (unsupported.length > 0) {
    content = unlinkSentences(
      content,
      unsupported.map(v => ({
        sentence: v.sentence,
        url: sourceById.get(v.sourceId)!.url!
      }))
    ).doc
  }
  const present = new Set(docSentences(content).map(s => s.text))
  const previous = row.verification
  const verification: BlogVerification | null =
    previous || verdicts.length > 0
      ? {
          checkedAt: new Date(d.now()).toISOString(),
          citations: [
            ...(previous?.citations ?? []).filter(
              c =>
                present.has(c.sentence) &&
                !verdicts.some(v => v.sentence === c.sentence)
            ),
            ...verdicts.filter(v => present.has(v.sentence))
          ],
          issues: (previous?.issues ?? []).filter(issue =>
            present.has(issue.sentence)
          ),
          removedLinks: [
            ...(previous?.removedLinks ?? []),
            ...unsupported.map(v => ({
              sourceId: v.sourceId,
              sentence: v.sentence
            }))
          ]
        }
      : null
  const checks = blogChecksFor(
    ctx,
    { ...contentOf(row), content, sources: clean.sources, verification },
    brief,
    checkExtrasOf(row)
  )
  return applySectionRewrite(d.db, {
    accountId: input.accountId,
    blogId: input.blogId,
    lockVersion: input.lockVersion,
    content,
    sources: clean.sources,
    wordCount: blogWordCount(content, row.faq),
    checks,
    usage,
    instruction: input.instruction,
    verification
  })
}

/**
 * Checks the saved blog's citations again with the model (after the author
 * edited it), recording the verdicts and the checks without changing the
 * text: links stay for the author to decide.
 */
export async function checkBlogSourcesNow(
  input: { accountId: string; blogId: string; lockVersion: number },
  deps: Partial<BlogRunDeps> = {}
): Promise<SaveOutcome | { ok: false; reason: 'failed'; error: string }> {
  const d: BlogRunDeps = { ...DEFAULT_DEPS, ...deps }
  const row = await findIdentityBlog(d.db, input.accountId, input.blogId)
  if (!row) return { ok: false, reason: 'not_found' }
  if (row.generationStatus === 'generating' && !isGenerationStale(row))
    return { ok: false, reason: 'generating' }
  if (row.lockVersion !== input.lockVersion)
    return { ok: false, reason: 'conflict' }
  const { ctx } = await d.loadContext(row)
  const brief: BlogBrief = {
    ...row.brief,
    caseDetails: row.brief.caseDetails ?? ''
  }
  const content = contentOf(row)
  const cited = claimsToJudge(row.content, row.sources)
  // A sentence still linking the source it was judged against keeps that
  // verdict: only sentences written or relinked since are sent again. The
  // whole article still is, for the issues an edit may have made.
  const keyOf = (c: { sourceId: string; sentence: string }) =>
    `${c.sourceId}\n${c.sentence}`
  const known = new Map(
    (row.verification?.citations ?? []).map(citation => [
      keyOf(citation),
      citation
    ])
  )
  const claims = cited.filter(claim => !known.has(keyOf(claim)))
  let usage: CallUsage = EMPTY_USAGE
  let judged: Awaited<ReturnType<typeof judgeCitations>> | null = null
  try {
    judged = await d.judgeCitations(
      { claims, articleText: blogToText(content) },
      { timeoutMs: CITATION_CHECK_TIMEOUT_MS }
    )
    usage = addUsage(usage, judged.usage)
  } catch (error) {
    return { ok: false, reason: 'failed', error: friendlyBlogError(error) }
  }
  const byId = new Map(claims.map(claim => [claim.id, claim]))
  const authorText = [accountTextOf(ctx), ...authorTexts(brief)].join('\n')
  const problems = checkCitations({
    doc: row.content,
    sources: row.sources,
    authorText
  })
  const verification: BlogVerification = {
    checkedAt: new Date(d.now()).toISOString(),
    citations: [
      ...judged.verdicts.flatMap(verdict => {
        const claim = byId.get(verdict.id)
        return claim
          ? [
              {
                sourceId: claim.sourceId,
                sentence: claim.sentence,
                verdict: verdict.verdict,
                reason: verdict.reason
              }
            ]
          : []
      }),
      // Kept from the last check, for sentences that still cite their source.
      ...cited.flatMap(claim => {
        const kept = known.get(keyOf(claim))
        return kept ? [kept] : []
      })
    ],
    issues: [
      ...problems.map(problem => ({
        sentence: problem.sentence,
        issue: (problem.rule === 'chart_value_not_in_source'
          ? 'figure_not_in_source'
          : problem.rule) as VerificationIssueKind,
        note: problem.figures?.length
          ? `Figures: ${problem.figures.join(', ')}`
          : ''
      })),
      ...judged.issues
    ],
    removedLinks: row.verification?.removedLinks ?? []
  }
  return setBlogVerification(d.db, {
    accountId: input.accountId,
    blogId: input.blogId,
    lockVersion: input.lockVersion,
    verification,
    checks: blogChecksFor(
      ctx,
      { ...content, verification },
      brief,
      checkExtrasOf(row)
    ),
    usage
  })
}

export { contentOf as blogContentOf }
