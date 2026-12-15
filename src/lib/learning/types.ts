/**
 * What an identity's writer learns from the author: the feedback it reads
 * (learning signals) and the preferences it keeps (writing preferences). Plain
 * constants and types, so the schema, the pure helpers and the UI share them
 * without a database or model import.
 */

/**
 * One piece of feedback, read from what the author already does in the app
 * (src/lib/learning/harvest.ts):
 * - post_edit: the author's net change to a post the model wrote
 *   (original_hook/original_body against the text as it stands);
 * - post_instruction: what they asked for when rewriting a post, or its hook
 *   or body;
 * - post_approved / post_rejected: their verdict on a post, with the reason
 *   given when rejecting;
 * - idea_approved / idea_rejected: the same for an idea;
 * - blog_edit: their net change to a blog or article the model wrote;
 * - blog_instruction: what they asked for when regenerating a blog or
 *   rewriting a section of it.
 */
export const LEARNING_SIGNAL_KINDS = [
  'post_edit',
  'post_instruction',
  'post_approved',
  'post_rejected',
  'idea_approved',
  'idea_rejected',
  'blog_edit',
  'blog_instruction'
] as const
export type LearningSignalKind = (typeof LEARNING_SIGNAL_KINDS)[number]

/** Where generated work is used: ideas, social posts, or blogs and articles. */
export const LEARNING_SURFACES = ['ideas', 'posts', 'blogs'] as const
export type LearningSurface = (typeof LEARNING_SURFACES)[number]

/** What a preference is about; decides which prompts read it by default. */
export const PREFERENCE_CATEGORIES = [
  'hook',
  'tone',
  'wording',
  'structure',
  'length',
  'formatting',
  'cta',
  'content'
] as const
export type PreferenceCategory = (typeof PREFERENCE_CATEGORIES)[number]

export const PREFERENCE_CATEGORY_LABELS: Record<PreferenceCategory, string> = {
  hook: 'Openings',
  tone: 'Tone',
  wording: 'Wording',
  structure: 'Structure',
  length: 'Length',
  formatting: 'Formatting',
  cta: 'Calls to action',
  content: 'Topics and angles'
}

/**
 * Which surfaces read a preference of each category when it names none. An
 * opening matters to an idea's hook concept as much as to a post; length,
 * formatting and the call to action are a social post's.
 */
export const CATEGORY_SURFACES: Record<PreferenceCategory, LearningSurface[]> = {
  hook: ['ideas', 'posts'],
  tone: ['posts', 'blogs'],
  wording: ['posts', 'blogs'],
  structure: ['posts'],
  length: ['posts'],
  formatting: ['posts'],
  cta: ['posts'],
  content: ['ideas', 'posts', 'blogs']
}

/**
 * - learned: distilled by the model from the author's words and edits;
 * - pattern: counted in code from edits (a phrase cut from several posts,
 *   posts made shorter again and again), no model involved;
 * - user: written by the author on the Learning page.
 */
export const PREFERENCE_ORIGINS = ['learned', 'pattern', 'user'] as const
export type PreferenceOrigin = (typeof PREFERENCE_ORIGINS)[number]

/**
 * - active: prompts follow it;
 * - candidate: seen once, waiting for a second piece of feedback (one that
 *   came from the author's own words is shown softly, see render.ts);
 * - off: the author turned it off; never applied or proposed again;
 * - retired: later feedback went against it, or it went stale.
 */
export const PREFERENCE_STATUSES = ['active', 'candidate', 'off', 'retired'] as const
export type PreferenceStatus = (typeof PREFERENCE_STATUSES)[number]

/** How the model judged one piece of feedback when distilling it. */
export const SIGNAL_OUTCOMES = [
  'preference',
  'one_off',
  'unclear',
  'trivial',
  'counted'
] as const
export type SignalOutcome = (typeof SIGNAL_OUTCOMES)[number]

/** A changed passage: what the model wrote and what the author made of it. */
export interface EditHunk {
  before: string
  after: string
}

/**
 * What changed in an edit, measured in code (src/lib/learning/edit-features.ts):
 * the patterns in patterns.ts count these, and the model reads the hunks.
 */
export interface EditFeatures {
  /** Share of words changed, 0 to 1. */
  changeRatio: number
  hookChanged: boolean
  charsBefore: number
  charsAfter: number
  emojiBefore: number
  emojiAfter: number
  hashtagsBefore: number
  hashtagsAfter: number
  exclaimBefore: number
  exclaimAfter: number
  bulletsBefore: number
  bulletsAfter: number
  /** "I", "me", "my" */
  singularBefore: number
  singularAfter: number
  /** "we", "us", "our" */
  pluralBefore: number
  pluralAfter: number
  hookStyleBefore: string
  hookStyleAfter: string
  /** Phrases the author took out, and never kept elsewhere in the text: the longest, as written. */
  removed: string[]
  added: string[]
  /**
   * Every distinctive run of words the author cut (normalised, without
   * ordinary words at its ends): "has been a game-changer" and "is a
   * game-changer" share "game changer", so two edits are seen to cut the same
   * thing. Absent on feedback read before 2026-12-15.
   */
  cut?: string[]
  /** The changed passages, at most a few. */
  hunks: EditHunk[]
  /**
   * Only punctuation, case, spacing or a word or two, and no change to emoji,
   * hashtags, exclamation marks or lists: nothing to learn.
   */
  trivial: boolean
  /** Only figures, names or links changed: a correction of this piece. */
  factual: boolean
}

/** Structured hints a preference carries beyond its words. */
export interface PreferenceData {
  /** Opening styles (src/lib/diversity/hook-style.ts) to avoid or to favour. */
  avoidHookStyles?: string[]
  preferHookStyles?: string[]
  /** A literal phrase never to write; checked on new drafts. */
  phrase?: string
  /** The median length change the author made, e.g. -0.2 for a fifth shorter. */
  lengthChange?: number
}

/** Why a preference exists: the feedback behind it. */
export interface PreferenceEvidence {
  /** learning_signals ids. */
  signals: string[]
  /** The posts, ideas and blogs that feedback was about: support counts these. */
  subjects: string[]
  /** A few short examples to show the author. */
  examples: Array<{ kind: LearningSignalKind; before?: string; after?: string; note?: string }>
}

export const EMPTY_EVIDENCE: PreferenceEvidence = { signals: [], subjects: [], examples: [] }

/** A preference as prompts read it. */
export interface LearnedRule {
  id: string
  category: PreferenceCategory
  rule: string
  origin: PreferenceOrigin
  status: PreferenceStatus
  /** Empty: the category's default surfaces (CATEGORY_SURFACES). */
  surfaces: LearningSurface[]
  /** Platform ids, or 'blog'; empty means every platform. */
  platforms: string[]
  support: number
  /** The author said it in words (an instruction or a reason), not only by editing. */
  fromWords: boolean
  data: PreferenceData
}

/**
 * What generation reads of the identity's learning: the preferences in use,
 * and feedback in the author's words that has not been distilled yet.
 */
export interface LearningContext {
  enabled: boolean
  /** Active and candidate preferences; off and retired ones are never loaded. */
  rules: LearnedRule[]
  /** Instructions and rejection reasons not distilled yet, newest first. */
  recent: Array<{
    kind: LearningSignalKind
    note: string
    surface: LearningSurface
    platform: string | null
  }>
  /** Bumped whenever the preferences change. */
  version: number
}

/** What a draft was written with, for measuring what the guidance changed. */
export interface DraftGuidance {
  /** The opening style asked for (src/lib/diversity/brief.ts). */
  hookStyle?: string
  /** The opening style the draft actually has. */
  hookStyleWritten?: string
  /** A structure the brief steered away from, when one dominated. */
  avoidStructure?: string
  /** How many learned preferences the prompt carried. */
  learnedRules?: number
  /** The learning profile's version then. */
  learningVersion?: number
  /** The closest earlier post by meaning, when measured. */
  closestEarlier?: number
  /** The first draft said what an earlier post said, and was sent back to be retold. */
  repeatCaught?: boolean
}
