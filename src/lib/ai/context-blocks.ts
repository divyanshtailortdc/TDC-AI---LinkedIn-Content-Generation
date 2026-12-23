import type {
  Account,
  Audience,
  Goal,
  GoalSnapshot,
  Guardrails,
  Idea,
  KnowledgeDocument,
  Offering,
  PostConstraints,
  preferencesTable,
  SamplePost,
  VoiceConfig
} from '@/db/schema'
import type { ResolvedBrandTheme } from '@/lib/brand/theme'
import {
  getPlatform,
  isPlatformId,
  type PlatformId,
  type PlatformSpec
} from '@/lib/platforms'
import { parseAccountType } from '@/lib/identity-profile'
import { goalActionsOf, goalCtasOf, type GoalCta } from '@/lib/goal-ctas'
import { otherProfileLink, profileLinksOf } from '@/lib/profile-links'
import type { PlatformInsights } from '@/lib/profile-insights/render'
import type { ActiveSkill } from '@/lib/skill-library'
import { resolveAiSkills, type ResolvedAiSkills } from '@/lib/ai-skills/registry'
import type { CompetitorIntel } from '@/lib/competitors/render'
import {
  goalServes,
  isCasualStyle,
  mixOf,
  PLATFORMS,
  resolveChannels,
  styleOf,
  type ContentStyle,
  type EmojiLevel,
  type ResolvedChannels,
  type StyleMix
} from '@/lib/formats'
import { parseHashtagPolicy, type HashtagRange } from './hashtags'
import { recurringMotifs, type Motif } from './recurring-motifs'
import { renderLearnedBlock } from '@/lib/learning/render'
import type { LearningContext, LearningSurface } from '@/lib/learning/types'
import { renderPerformanceForIdeas, renderPerformanceForPosts } from '@/lib/performance/render'
import type { PerformanceContext } from '@/lib/performance/types'

export { parseHashtagPolicy }

/**
 * The pure half of ./context: the resolved settings shape and the prompt
 * blocks built from it. No database access, so tests can import it; stages
 * import both halves through ./context.
 *
 * Before ./context existed each stage reached into `preferences` directly and
 * used a handful of fields, so research policy, media policy and guardrails
 * were configured in the UI but never reached the model.
 */

export const DEFAULT_IDEAS_PER_RUN = 5

/**
 * Research is not a per-account choice: every run reads the knowledge base,
 * and searches the web whenever a search key is configured.
 */
export const RESEARCH_SETTINGS = {
  use_web_search: true,
  freshness_days: 30,
  max_searches_per_run: 3,
  min_citations_per_post: 1
}

export const DEFAULT_POST_CONSTRAINTS: PostConstraints = {
  cta_required: true
}

export type LinkPlacement = 'body' | 'first_comment'

/**
 * Link placement is set on the goal, beside the link it applies to. Without a
 * goal, links go in the first comment, which protects reach.
 */
export function resolveLinkPlacement(goal: Goal | null | undefined): LinkPlacement {
  return goal?.linkStrategy === 'body' ? 'body' : 'first_comment'
}

/** The limits a post's platform imposes, plus the alternate hooks every draft gets. */
export type PostLimits = {
  /** The length a draft aims for. */
  target_chars: number
  /** The platform's hard cap on a post. */
  max_chars: number
  /** Roughly where the platform folds a post behind its "see more". */
  hook_max_chars: number
  variants_per_post: number
}

export function postLimitsFor(platform: PlatformSpec): PostLimits {
  return {
    target_chars: platform.limits.targetChars,
    max_chars: platform.limits.maxChars,
    hook_max_chars: platform.limits.hookMaxChars,
    variants_per_post: 2
  }
}

/** The platform a context writes for; absent means the default platform. */
export const platformOf = (ctx: { platform?: PlatformSpec }): PlatformSpec =>
  ctx.platform ?? getPlatform()

export const DEFAULT_GUARDRAILS: Guardrails = {
  banned_topics: [],
  compliance_notes: ''
}

export type { EmojiLevel }

/** What a voice config starts with, for accounts whose voice is not set up yet. */
const DEFAULT_EMOJI_LEVEL: EmojiLevel = 'bullets_only'
const DEFAULT_HASHTAG_POLICY = '0-3, end of post'

export type ResolvedPostConstraints = PostConstraints &
  PostLimits & {
    /** From the voice config, so tone and formatting have one source. */
    emoji_level: EmojiLevel
    hashtag_policy: string
    /** Parsed from `hashtag_policy`; null when the policy names no count. */
    hashtags: HashtagRange | null
  }

/**
 * Content pillars are gone: what a run writes about comes from the goals
 * picked for it. Saved pillars stay in the database but are not read here.
 */
export interface ResolvedPreferences {
  ideasPerRun: number
  research: typeof RESEARCH_SETTINGS
  constraints: ResolvedPostConstraints
  guardrails: Guardrails
  /** The formats this identity drafts and what it said about each platform. */
  channels: ResolvedChannels
  /**
   * Which built-in AI capabilities are on (src/lib/ai-skills). Optional so
   * contexts built by hand keep compiling; read it through isAiSkillEnabled,
   * which gives today's defaults when it is absent.
   */
  aiSkills?: ResolvedAiSkills
}

export interface HistoryDraft {
  /** The post's id, so a rewrite of it can leave it out (withoutPost). */
  id?: string
  hook: string
  originalHook: string
  body: string
  /** The closing ask, so the next post can ask something different. */
  cta?: string | null
  status: string
  /**
   * The idea it was written from: an idea's posts for other platforms are
   * one piece, not habits to vary from (~/lib/diversity/brief).
   */
  ideaId?: string | null
}

/**
 * What the reviewer has already seen and decided, newest first, so a run does
 * not repeat earlier work or ignore a rejection.
 */
export interface ReviewHistory {
  /**
   * LinkedIn posts only: what LinkedIn drafting and ideation have always read.
   * `originalHook` is what the model wrote; `hook` is the reviewer's version.
   */
  drafts: HistoryDraft[]
  /**
   * Posts in every other format, newest first, each tagged with its format;
   * forFormat (./channel-context) gives a format its own. Kept apart so a
   * LinkedIn post is never compared with its own X version.
   */
  otherDrafts?: Array<HistoryDraft & { formatId: string }>
  ideas: Array<{
    title: string
    hookConcept: string
    thesis: string
    coreArgument: string
    status: string
    runId: string | null
    /** The lens or format it used, so runs can rotate them. */
    perspectiveAngle?: string | null
  }>
  /** What the reviewer wrote when rejecting a post or an idea. */
  rejectionReasons: string[]
  /**
   * The identity's latest blogs and articles, newest first: a new one must
   * not repeat their angle or open the way they did.
   */
  blogs?: Array<{ id: string; title: string; keyword: string; opening: string }>
}

export const EMPTY_HISTORY: ReviewHistory = {
  drafts: [],
  ideas: [],
  rejectionReasons: []
}

/**
 * A knowledge document without its full text, which can run to tens of
 * thousands of characters: prompts use its summary and claims, and only
 * embedding (~/lib/ai/embeddings) reads the text, loading it itself.
 */
export type ContextKnowledgeDocument = Omit<
  KnowledgeDocument,
  'content' | 'contentHash'
>

/** An approved import is a style example, never a claim or evidence source. */
export type GenerationSamplePost = SamplePost & {
  exampleSource?: 'ai-import'
}

export interface GenerationContext {
  account: Account
  voice: VoiceConfig | null
  offerings: Offering[]
  audiences: Audience[]
  knowledgeDocs: ContextKnowledgeDocument[]
  samplePosts: GenerationSamplePost[]
  /** Every goal the account has. Only goal suggestions read it, to avoid repeats. */
  goals: Goal[]
  /**
   * The goals this generation serves, and the only ones any prompt sees: the
   * goals picked for the run during ideation, the idea's own goal during
   * drafting.
   */
  selectedGoals: Goal[]
  /** The first selected goal; drafting has exactly one. */
  primaryGoal: Goal | null
  /**
   * True when the author picked primaryGoal (or picked no goal) for this
   * piece of work themselves: posts made from uploaded media then serve it
   * (2026-12-14). Absent, primaryGoal is only the identity's newest goal,
   * which such a post follows where its media is about the same thing.
   */
  goalChosen?: boolean
  preferencesId: string | null
  prefs: ResolvedPreferences
  history: ReviewHistory
  /** How generated images look. Absent means the defaults (nothing saved). */
  brand?: ResolvedBrandTheme
  /**
   * The platform the posts are written for: its limits are in
   * prefs.constraints. Absent means the default platform (read it through
   * platformOf).
   */
  platform?: PlatformSpec
  /**
   * What the identity's public profile on each platform shows about how it
   * posts there (src/lib/profile-insights). A platform missing, or all of
   * them, means nothing was learned there: prompts read as they did before.
   */
  platformInsights?: PlatformInsights
  /**
   * The identity's competitor research summary (src/lib/competitors), set by
   * ideation runs only while Competitor Intelligence is on and a brief
   * exists. Absent, every prompt reads as it did without it.
   */
  competitorIntel?: CompetitorIntel
  /**
   * What the author's own feedback taught (src/lib/learning): preferences
   * every prompt follows, and recent feedback in their words. Absent (tests,
   * a database without the learning tables) or turned off, prompts carry the
   * raw reviewer feedback they always did (renderReviewerFeedbackBlock).
   */
  learning?: LearningContext
  /**
   * What the results of its published posts taught, per platform
   * (src/lib/performance): lessons, measured comparisons and the best posts'
   * openings. Absent when nothing was learned: prompts read as before.
   */
  performance?: PerformanceContext
  /**
   * The identity's skills this generation uses (src/lib/skill-library): its
   * "always on" ones, or those picked for the work. Each prompt keeps those
   * for its content and platform (renderSkillsBlock); absent or empty,
   * prompts read as they did before skills existed.
   */
  skills?: ActiveSkill[]
}

/**
 * Merges a stored jsonb policy over its defaults, tolerating null shapes.
 * Only keys the defaults declare are read, so settings that were removed from
 * the form cannot resurface from older rows.
 */
function merge<T extends object>(defaults: T, stored: unknown): T {
  const merged = { ...defaults } as Record<string, unknown>
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) {
    return merged as T
  }
  const values = stored as Record<string, unknown>
  for (const key of Object.keys(defaults)) {
    if (values[key] !== undefined) merged[key] = values[key]
  }
  return merged as T
}

function toEmojiLevel(policy: string | null | undefined): EmojiLevel {
  if (policy === 'none') return 'none'
  if (policy === 'liberal') return 'liberal'
  if (policy === 'bullets only' || policy === 'bullets_only') return 'bullets_only'
  return DEFAULT_EMOJI_LEVEL
}

/**
 * Also used by the Preferences page, so the form starts from exactly what the
 * pipeline sees. Emoji and hashtags come from `voice`; without it they fall
 * back to the defaults a new voice config starts with.
 */
type PreferencesRow = typeof preferencesTable.$inferSelect
type OptionalPreferenceColumns =
  | 'enabledFormats'
  | 'channelSettings'
  | 'identitySkills'
  | 'disabledSkills'
  | 'aiSkills'

export function resolvePreferences(
  // The channel columns are optional so a row read before they existed (or
  // built by a caller that does not care about channels) still resolves; so
  // are the unused skill columns (see preferencesTable).
  row:
    | (Omit<PreferencesRow, OptionalPreferenceColumns> &
        Partial<Pick<PreferencesRow, OptionalPreferenceColumns>>)
    | undefined
    | null,
  voice?: VoiceConfig | null,
  platform: PlatformSpec = getPlatform()
): ResolvedPreferences {
  const hashtagPolicy = voice?.hashtagPolicy?.trim() || DEFAULT_HASHTAG_POLICY

  return {
    ideasPerRun: row?.ideasPerRun ?? DEFAULT_IDEAS_PER_RUN,
    research: RESEARCH_SETTINGS,
    constraints: {
      ...merge(DEFAULT_POST_CONSTRAINTS, row?.postConstraints),
      ...postLimitsFor(platform),
      emoji_level: toEmojiLevel(voice?.emojiPolicy),
      hashtag_policy: hashtagPolicy,
      hashtags: parseHashtagPolicy(hashtagPolicy)
    },
    guardrails: merge(DEFAULT_GUARDRAILS, row?.guardrails),
    channels: resolveChannels(row),
    aiSkills: resolveAiSkills(row?.aiSkills)
  }
}

// ---------------------------------------------------------------------------
// Prompt fragments — one place that turns settings into instructions
// ---------------------------------------------------------------------------

const list = (values?: string[] | null) =>
  (values || []).filter(Boolean).join(', ')

/** Free text saved from a textarea, one item per line, as an indented block. */
const multiline = (text: string, indent: string) =>
  text.replace(/\r\n?/g, '\n').trim().replace(/\n+/g, `\n${indent}`)

/** How posts on this platform should sound for this identity. */
export function styleFor(
  ctx: Pick<GenerationContext, 'prefs'>,
  platform: PlatformId
): ContentStyle {
  return styleOf(ctx.prefs.channels?.settings ?? {}, platform)
}

/**
 * Whether the given platforms (by default every platform the identity drafts
 * for) are all professional, all casual or fun, or a mix.
 */
export function styleMixFor(
  ctx: Pick<GenerationContext, 'prefs'>,
  platforms?: PlatformId[]
): StyleMix {
  const scope =
    platforms && platforms.length > 0
      ? platforms
      : (ctx.prefs.channels?.platforms ?? [getPlatform().id])
  return mixOf(scope.map(p => styleFor(ctx, p)))
}

export function renderIdentityBlock(ctx: GenerationContext): string {
  const a = ctx.account
  const lines = [
    `Name: ${a.name}`,
    `Type: ${parseAccountType(a.accountType)}`,
    `Headline: ${a.headline}`
  ]
  if (a.company) lines.push(`Company: ${a.company}`)
  if (a.industry) lines.push(`Industry: ${a.industry}`)
  if (a.bio) lines.push(`Bio: ${a.bio}`)
  if (a.websiteUrl) lines.push(`Website: ${a.websiteUrl}`)
  // A profile link per platform, named for it; a link saved before those
  // were kept per platform, on no platform's site, as just a profile.
  const links = Object.entries(profileLinksOf(a)) as Array<[PlatformId, string]>
  for (const [platform, url] of links) lines.push(`${PLATFORMS[platform].label}: ${url}`)
  const other = otherProfileLink(a)
  if (links.length === 0 && other) lines.push(`Profile: ${other}`)

  if (ctx.offerings.length > 0) {
    lines.push('', 'What they offer:')
    for (const o of ctx.offerings) {
      const parts = [`- ${o.name} (${o.type})`]
      if (o.tagline) parts.push(`  Tagline: ${o.tagline}`)
      // The profile's offerings text lives here, one offering per line; the
      // name is only its first line.
      const details = o.description?.trim()
      if (details && details !== o.name.trim()) {
        parts.push(`  Details: ${multiline(details, '    ')}`)
      }
      if (o.whoItIsFor) parts.push(`  For: ${o.whoItIsFor}`)
      if (o.problemSolved) parts.push(`  Problem solved: ${o.problemSolved}`)
      const diff = list(o.differentiators)
      if (diff) parts.push(`  Differentiators: ${diff}`)
      const proof = (o.proofPoints || [])
        .map(p => (p.detail ? `${p.label} — ${p.detail}` : p.label))
        .filter(Boolean)
      if (proof.length > 0) {
        // The only numbers the model is allowed to state about this business.
        parts.push(`  Verified proof points: ${proof.join('; ')}`)
      }
      lines.push(parts.join('\n'))
    }
  }

  return lines.join('\n')
}

/**
 * The column default. No form sets sophistication, so every audience carries
 * it; stating it told the model that consumers and executives alike were
 * "practitioners". Only a value someone actually chose is rendered.
 */
const DEFAULT_SOPHISTICATION = 'practitioner'

const sophisticationOf = (a: Audience) =>
  a.sophisticationLevel && a.sophisticationLevel !== DEFAULT_SOPHISTICATION
    ? a.sophisticationLevel
    : null

/** The structured details saved on an audience row, one per line. */
function audienceDetails(a: Audience): string[] {
  const lines: string[] = []
  const titles = list(a.jobTitles)
  if (titles) lines.push(`Job titles: ${titles}`)
  const seniority = list(a.seniority)
  if (seniority) lines.push(`Seniority: ${seniority}`)
  const industries = list(a.industries)
  if (industries) lines.push(`Industries: ${industries}`)
  const pains = list(a.painPoints)
  if (pains) lines.push(`Pain points: ${pains}`)
  const desires = list(a.desires)
  if (desires) lines.push(`Desires: ${desires}`)
  const objections = list(a.objections)
  if (objections) lines.push(`Objections: ${objections}`)
  if (a.whatTheyDontBelieveYet) {
    lines.push(
      `Belief to move (aim the post at this, not at the topic): ${a.whatTheyDontBelieveYet}`
    )
  }
  return lines
}

export function renderAudienceBlock(ctx: GenerationContext): string {
  if (ctx.audiences.length === 0) return 'Audience: not yet defined.'

  return ctx.audiences
    .map(a => {
      const level = sophisticationOf(a)
      // The profile saves the whole target-audience text as the name.
      const lines = [
        `- ${multiline(a.name, '  ')}${level ? ` (sophistication: ${level})` : ''}`
      ]
      for (const detail of audienceDetails(a)) lines.push(`  ${detail}`)
      return lines.join('\n')
    })
    .join('\n')
}

/** One reader group an idea can be written for. */
export interface AudienceSegment {
  /** The group in the profile's own words. */
  label: string
  /** Details saved on its audience row, if any. */
  details: string[]
  /**
   * The platform whose followers this group is ("Instagram"), when it is
   * who the identity said follows it there (channelAudience).
   */
  followersOn?: string
}

/**
 * The id of the audience row a platform's own followers are offered as
 * (channelAudience), so the reader groups can say whose followers they are.
 */
export const channelAudienceId = (platform: PlatformId) => `channel-${platform}`

/** The platform a channel audience row is for, by its id. */
function followedPlatform(audience: Pick<Audience, 'id'>): string | undefined {
  if (!audience.id.startsWith('channel-')) return undefined
  const platform = audience.id.slice('channel-'.length)
  return isPlatformId(platform) ? PLATFORMS[platform].label : undefined
}

/** More groups than this is a paragraph split wrongly, not a list. */
const MAX_AUDIENCE_SEGMENTS = 8
/** Lines, semicolons and inline bullets separate groups; commas do not. */
const SEGMENT_BREAK = /\r?\n|;|\s+[•|]\s+/
const LIST_MARKER = /^\s*(?:[-*•–]|\d+[.)])\s*/

/**
 * The reader groups in the account's audiences. The profile saves its whole
 * target-audience text as one row, one group per line, and ideation used to
 * show it as a single audience: a run for a brand selling to consumers and to
 * IT buyers wrote ideas aimed at both at once. Header lines such as "Primary
 * audiences:" introduce groups rather than name one.
 */
export function audienceSegments(
  ctx: Pick<GenerationContext, 'audiences'>
): AudienceSegment[] {
  const segments: AudienceSegment[] = []
  const seen = new Set<string>()
  for (const a of ctx.audiences) {
    const level = sophisticationOf(a)
    const details = [
      ...(level ? [`Sophistication: ${level}`] : []),
      ...audienceDetails(a)
    ]
    const followersOn = followedPlatform(a)
    for (const part of a.name.split(SEGMENT_BREAK)) {
      const label = part.replace(LIST_MARKER, '').trim().replace(/[.,]+$/, '')
      if (!label || label.endsWith(':') || seen.has(label.toLowerCase())) continue
      seen.add(label.toLowerCase())
      segments.push({ label, details, ...(followersOn ? { followersOn } : {}) })
    }
  }
  return segments.slice(0, MAX_AUDIENCE_SEGMENTS)
}

/**
 * The groups as ideation shows them, each with the label an idea cites. A
 * platform's own followers say so: unmarked, a run for Instagram wrote for
 * the account's other groups (families, professionals) while the review
 * judged by who follows it there, and dropped 5 of 9 ideas (2026-11-24).
 */
export function renderAudienceSegmentsBlock(segments: AudienceSegment[]): string {
  if (segments.length === 0) return 'Audience: not yet defined.'
  return segments
    .map((s, i) =>
      [
        `[A${i + 1}] ${s.label}`,
        ...(s.followersOn ? [`    ${followersNote(s.followersOn)}`] : []),
        ...s.details.map(d => `    ${d}`)
      ].join('\n')
    )
    .join('\n')
}

/** What a platform's followers are told apart by, in ideation and its review. */
export const followersNote = (platform: string) =>
  `Who follows this account on ${platform}: write ${platform} ideas for them unless the goal names other people.`

/**
 * An idea's takeaway as saved, led by the reader group it was written for.
 * Ideas have no column for the group; here the reviewer sees it on the card
 * and the drafting brief reads it as the reader to write for.
 */
export function withReaderGroup(takeaway: string, group?: string): string {
  const text = takeaway.trim()
  return group ? `For ${group}: ${text}` : text
}

export function renderGoalBlock(goal: Goal | null): string {
  if (!goal) return 'No goal was set for this post. Aim for credible authority.'

  const lines = [
    `Title: ${goal.title}`,
    `Objective: ${goal.objective}`,
    goal.keyMessage
      ? `The one message to land: ${goal.keyMessage}`
      : 'Key message: not specified.'
  ]
  const actions = goalActionsOf(goal)
  if (actions.length === 1) lines.push(`Desired reader action: ${actions[0]}`)
  if (actions.length > 1) {
    lines.push(
      'Desired reader actions (a piece asks for one, the one it leads to):',
      ...actions.map(a => `- ${a}`)
    )
  }
  return lines.join('\n')
}

/** The label a prompt shows for the goal at `index`, which ideas cite. */
export const goalLabel = (index: number) => `G${index + 1}`

/**
 * The goals a run serves, each under the label an idea cites in goalRefs. The
 * link is left out: ideation decides what to argue, drafting places links.
 * `platforms` are those of a run across more than one: a goal meant for only
 * some of them says which.
 */
export function renderGoalsBlock(
  goals: Goal[],
  platforms: PlatformId[] = []
): string {
  if (goals.length === 0) return 'No goals were selected.'
  return goals
    .map((goal, i) =>
      [
        `[${goalLabel(i)}] ${goal.title}`,
        `    Objective: ${goal.objective}`,
        goal.keyMessage
          ? `    The one message to land: ${goal.keyMessage}`
          : '    Key message: not specified.',
        ...goalActionLines(goal),
        ...goalPlatformLine(goal, platforms)
      ].join('\n')
    )
    .join('\n')
}

/** What a goal asks readers to do, indented under it in the goals block. */
function goalActionLines(goal: Goal): string[] {
  const actions = goalActionsOf(goal)
  if (actions.length === 0) return []
  if (actions.length === 1) return [`    Desired reader action: ${actions[0]}`]
  return [
    `    Desired reader actions (a post asks for one): ${actions.join('; ')}`
  ]
}

/** Where a goal's posts go, when that is only some of the run's platforms. */
function goalPlatformLine(goal: Goal, platforms: PlatformId[]): string[] {
  if (platforms.length < 2) return []
  const own = platforms.filter(p => goalServes(goal, p))
  // A goal for every platform says nothing; one for none of these platforms
  // is written as if it were for all of them.
  if (own.length === 0 || own.length === platforms.length) return []
  const labels = own.map(p => PLATFORMS[p].label).join(', ')
  return [
    `    Posts only on: ${labels}. An idea whose main goal this is names only ${own.length === 1 ? "that platform's" : "those platforms'"} formats.`
  ]
}

/** The words a goal is stated in: what research and retrieval look for. */
export function goalText(goal: Goal): string {
  return [goal.title, goal.keyMessage, ...goalActionsOf(goal)]
    .map(part => part?.trim())
    .filter(Boolean)
    .join('\n')
}

/** What an idea keeps of the goal it was made for. */
export function snapshotGoal(goal: Goal): GoalSnapshot {
  return {
    title: goal.title,
    objective: goal.objective,
    keyMessage: goal.keyMessage,
    ctas: goalCtasOf(goal),
    linkStrategy: goal.linkStrategy === 'body' ? 'body' : 'first_comment'
  }
}

/**
 * The context for writing up one idea: the idea's own goals and no others,
 * its main goal first (primaryGoal), which sets the call to action and link.
 * The live goal is used when it still exists, so a corrected link or call to
 * action reaches the post; once the main goal is deleted, the copy kept on the
 * idea stands in. An idea made without a goal is written without one, never
 * with whichever goal happens to be active now.
 */
export function withIdeaGoal(
  ctx: GenerationContext,
  idea: Pick<Idea, 'id' | 'accountId' | 'goalId' | 'goalIds' | 'goalSnapshot'>
): GenerationContext {
  const live = idea.goalId
    ? ctx.goals.find(g => g.id === idea.goalId)
    : undefined
  const snapshot = idea.goalSnapshot
  const main: Goal | null = live
    ? live
    : snapshot
      ? {
          ...snapshot,
          // A copy from before goals had several keeps the one it had.
          ctas: goalCtasOf(snapshot),
          desiredAction: null,
          targetUrl: null,
          id: idea.goalId ?? idea.goalIds?.[0] ?? `snapshot-${idea.id}`,
          accountId: idea.accountId,
          // The copy does not keep them; drafting does not read them.
          platforms: [],
          skillIds: [],
          isActive: false,
          createdAt: new Date(0),
          updatedAt: new Date(0)
        }
      : null
  // The other goals the idea also serves, as they are now; one deleted since
  // is left out rather than guessed at.
  const mainId = idea.goalId ?? idea.goalIds?.[0]
  const others = (idea.goalIds ?? [])
    .filter(id => id !== mainId)
    .map(id => ctx.goals.find(g => g.id === id))
    .filter((g): g is Goal => Boolean(g))
  const goals = main ? [main, ...others] : others
  return {
    ...ctx,
    selectedGoals: goals,
    primaryGoal: goals[0] ?? null
  }
}

/**
 * The goals an idea serves besides the post's main one, for the drafting
 * brief: messages to reinforce where the argument meets them. The main goal
 * alone sets the call to action and the link.
 */
export function renderAlsoSupportsBlock(ctx: GenerationContext): string {
  return ctx.selectedGoals
    .filter(g => g.id !== ctx.primaryGoal?.id)
    .map(g => `- ${g.title}${g.keyMessage ? `: ${g.keyMessage}` : ''}`)
    .join('\n')
}

/**
 * The titles of the goals an idea serves, main goal first, for its card. The
 * main goal shows as titled now, or by the copy the idea kept once deleted;
 * another goal deleted since is left out.
 */
export function ideaGoalTitles(
  idea: Pick<Idea, 'goalId' | 'goalIds' | 'goalSnapshot'>,
  goals: Array<Pick<Goal, 'id' | 'title'>>
): string[] {
  const titleOf = (id: string | null | undefined) =>
    id ? goals.find(g => g.id === id)?.title : undefined
  const mainId = idea.goalId ?? idea.goalIds?.[0]
  const main = titleOf(mainId) ?? idea.goalSnapshot?.title
  const others = (idea.goalIds ?? [])
    .filter(id => id !== mainId)
    .map(titleOf)
    .filter((t): t is string => Boolean(t))
  return Array.from(new Set([...(main ? [main] : []), ...others]))
}

/** Renders the voice settings and the rubric derived from real posts. */
export function renderVoiceBlock(ctx: GenerationContext): string {
  const v = ctx.voice
  if (!v) return 'Voice: not yet analyzed. Write clearly, concretely and without hype.'

  const scale = (n: number, low: string, high: string) =>
    `${n}/5 (1 = ${low}, 5 = ${high})`

  const lines = [
    `Tone: ${v.tone}`,
    `Perspective: write as "${v.perspective}"`,
    `Formality: ${scale(v.formality, 'very casual', 'strictly formal')}`,
    // Emoji and hashtags are rendered once, in the constraints block.
    `Directness: ${scale(v.directness, 'diplomatic', 'bluntly punchy')}`
  ]

  if (v.derivedStyleRubric) {
    lines.push('', `Style rubric derived from their real posts:\n${v.derivedStyleRubric}`)
  }

  return lines.join('\n')
}

/** The voice's banned words, deduplicated. Voice is their only home. */
export function collectBannedWords(ctx: GenerationContext): string[] {
  return Array.from(
    new Set(
      ((ctx.voice?.bannedWords as string[] | null) || [])
        .map(w => w.trim())
        .filter(Boolean)
    )
  )
}

/** The hashtag instruction, shared by the constraints block and the draft brief. */
export function describeHashtags(c: ResolvedPostConstraints): string {
  const range = c.hashtags
  if (!range) return `follow the author's policy: "${c.hashtag_policy}"`
  if (range.max === 0) return 'none at all'
  if (range.min === range.max) return `exactly ${range.min}, at the end`
  return `between ${range.min} and ${range.max}, at the end`
}

/** Closing asks of the account's latest posts, newest first, without repeats. */
export function recentCtasOf(ctx: GenerationContext, limit = 6): string[] {
  return unique(
    ctx.history.drafts.map(d => d.cta?.trim() || '').filter(Boolean)
  ).slice(0, limit)
}

/**
 * The context with one post left out of its history. A post written again
 * from its own versions is not one of the author's earlier posts: in the
 * history, its call to action is one the new version is told not to repeat
 * (describeCta) and is flagged for repeating, and it is the versions' own.
 */
export function withoutPost(ctx: GenerationContext, draftId: string): GenerationContext {
  const other = (d: HistoryDraft) => d.id !== draftId
  return {
    ...ctx,
    history: {
      ...ctx.history,
      drafts: ctx.history.drafts.filter(other),
      ...(ctx.history.otherDrafts
        ? { otherDrafts: ctx.history.otherDrafts.filter(other) }
        : {})
    }
  }
}

/**
 * The closing ask. Without the goal's action the model fell back to the same
 * "we would be glad to hear how you approach it" on every post, and an offer
 * the goal never names (a call, an audit, a template) is a promise the author
 * did not make. With it, every post ended on the same offer, so a feed of the
 * author's posts read as one advert: the goal's action is now used where it
 * follows from the post, and the recent asks are shown so this one differs.
 */
export function describeCta(ctx: GenerationContext): string {
  const actions = goalActionsOf(ctx.primaryGoal)
  const recent = recentCtasOf(ctx)
  return [
    ctx.prefs.constraints.cta_required
      ? 'required.'
      : 'optional; leave it empty when no ask follows naturally from the post.',
    actions.length === 1
      ? `Steer the reader toward: ${actions[0]}. Name it only when this post's argument leads to it; otherwise ask a question the reader can answer from their own work. Never use the same sentence as an earlier post.`
      : actions.length > 1
        ? `Steer the reader toward one of the goal's actions, the one this post's argument leads to: ${actions.map(a => `"${a}"`).join('; ')}. Ask for one only, and only when the argument leads to it; otherwise ask a question the reader can answer from their own work. When more than one fits, use one the recent asks below did not. Never use the same sentence as an earlier post.`
        : "Ask for something this reader can do or answer from their own work, and that follows from this post's argument.",
    'It is an ask, not a summary of the post. Never a generic "Thoughts?", "Agree?" or "What do you think?".',
    `Offer nothing the goal does not name: no call, demo, audit, download, template or DM offer${actions.length === 1 ? ' beyond the action above' : actions.length > 1 ? ' beyond the actions above' : ''}.`,
    recent.length > 0
      ? `Recent posts already ended with these asks, so do not repeat their wording or shape:\n${bullets(recent.map(r => `"${r}"`))}`
      : ''
  ]
    .filter(Boolean)
    .join(' ')
}

/**
 * The link a post carries for its goal, as the drafting prompts name it: the
 * link of the call to action the post asks for. With one link, that link;
 * with several, each beside its action, and the first when the post asks for
 * none of them (the goal's first call to action is its main one). Null when
 * the goal has no link.
 */
export function describeGoalLink(goal: Goal | null | undefined): string | null {
  const linked = goalCtasOf(goal).filter(
    (cta): cta is GoalCta & { url: string } => Boolean(cta.url)
  )
  const urls = unique(linked.map(cta => cta.url))
  if (urls.length === 0) return null
  if (urls.length === 1) return urls[0]!
  return `the link of the action the post asks for (${linked
    .map(cta => (cta.action ? `"${cta.action}": ${cta.url}` : cta.url))
    .join('; ')}); when it asks for none of them, ${urls[0]}`
}

export function renderGuardrailsBlock(ctx: GenerationContext): string {
  const g = ctx.prefs.guardrails
  const lines: string[] = []
  const banned = collectBannedWords(ctx)
  if (banned.length > 0) {
    lines.push(`Never use these words or phrases: ${banned.join(', ')}.`)
  }
  if ((g.banned_topics || []).length > 0) {
    lines.push(`Never write about: ${g.banned_topics.join(', ')}.`)
  }
  if (g.compliance_notes?.trim()) {
    lines.push(`Compliance: ${g.compliance_notes.trim()}`)
  }
  return lines.join('\n')
}

export function renderConstraintsBlock(ctx: GenerationContext): string {
  const c = ctx.prefs.constraints
  const platform = platformOf(ctx)
  const emoji =
    c.emoji_level === 'none'
      ? 'Use no emoji at all.'
      : c.emoji_level === 'liberal'
        ? 'Emoji are welcome where they add warmth.'
        : 'Emoji only as list markers, never mid-sentence.'

  return [
    `Hook: at most ${c.hook_max_chars} characters — this is the "${platform.foldLabel}" fold. Never break mid-word or mid-sentence.`,
    `Total length: aim for about ${c.target_chars} characters, hard maximum ${c.max_chars}.`,
    `Hashtags: ${describeHashtags(c)}.`,
    emoji,
    resolveLinkPlacement(ctx.primaryGoal) === 'first_comment'
      ? `Any external link goes in firstComment, never in the body${
          platform.bodyLinksCostReach
            ? ` — ${platform.name} suppresses reach on body links`
            : ''
        }.`
      : 'External links may appear in the body.',
    c.cta_required
      ? 'Close with a call to action.'
      : 'A call to action is optional; do not force one.',
    platform.plainTextOnly &&
      `${platform.name} renders plain text only. No markdown: no **bold**, no ## headings, no [text](url), no backtick code fences.`
  ]
    .filter(Boolean)
    .join('\n')
}

// ---------------------------------------------------------------------------
// Review history — what the reviewer already saw, approved and turned down
// ---------------------------------------------------------------------------

const unique = (values: string[]) =>
  Array.from(new Set(values.map(v => v.trim()).filter(Boolean)))

const bullets = (values: string[]) => values.map(v => `- ${v}`).join('\n')

/**
 * Earlier work, for ideation: angles already covered, ideas the reviewer
 * rejected, and what they said when rejecting. `currentRunId` leaves out the
 * run being generated, so a rerun does not treat its own ideas as history.
 */
/**
 * Everything the account says it is about: its profile, offerings, readers
 * and goals. Words from here are its subject, never a habit to break.
 */
export function accountSubjectText(ctx: GenerationContext): string {
  const strings = (value: object | null | undefined): string[] =>
    Object.entries(value ?? {}).flatMap(([key, v]) =>
      /(id|url|at)$/i.test(key)
        ? []
        : typeof v === 'string'
          ? [v]
          : Array.isArray(v)
            ? v.filter((x): x is string => typeof x === 'string')
            : []
    )
  return [
    ...strings(ctx.account),
    ...ctx.offerings.flatMap(strings),
    ...ctx.audiences.flatMap(strings),
    ...[...ctx.goals, ...ctx.selectedGoals].flatMap(goal => [
      ...strings(goal),
      ...goalActionsOf(goal)
    ])
  ].join(' ')
}

/**
 * The concrete things this account's recent ideas and posts keep returning
 * to (a food, a setting, a running joke), as recurringMotifs counts them.
 * `drafts`: 'all' reads posts in every format (ideation); 'own' only those
 * of the context's format (drafting, whose context forFormat narrowed).
 * Six items at least: a smaller history shows no habit.
 */
export function recentMotifs(
  ctx: GenerationContext,
  options: { drafts: 'all' | 'own'; excludeRunId?: string | null }
): Motif[] {
  const posts = [
    ...ctx.history.drafts,
    ...(options.drafts === 'all' ? (ctx.history.otherDrafts ?? []) : [])
  ]
  return recurringMotifs(
    [
      ...ctx.history.ideas
        .filter(i => !options.excludeRunId || i.runId !== options.excludeRunId)
        .map(i => `${i.title} ${i.hookConcept}`),
      ...posts.map(d => `${d.hook} ${d.body}`)
    ],
    { exclude: accountSubjectText(ctx), minTexts: 6, max: 6 }
  )
}

/** "fries (6), group chat (5)": a motif list for a prompt. */
export const motifList = (motifs: Motif[]) =>
  motifs.map(m => `${m.phrase} (${m.count})`).join(', ')

export function renderIdeationHistoryBlock(
  ctx: GenerationContext,
  currentRunId?: string | null
): string {
  const earlier = ctx.history.ideas.filter(
    i => !currentRunId || i.runId !== currentRunId
  )
  const covered = unique([
    ...ctx.history.drafts.slice(0, 12).map(d => d.hook),
    // Posts in every other format too: an account on Instagram alone has
    // all its posts here.
    ...(ctx.history.otherDrafts ?? []).slice(0, 12).map(d => d.hook),
    // Drafted ideas as well: a post's opening line does not say what its
    // idea was about, so the idea came back in other words.
    ...earlier
      .filter(i => i.status !== 'rejected')
      .slice(0, 25)
      .map(i => i.title)
  ])
  const motifs = recentMotifs(ctx, { drafts: 'all', excludeRunId: currentRunId })
  const rejected = unique(
    earlier
      .filter(i => i.status === 'rejected')
      .slice(0, 10)
      .map(i => i.title)
  )
  // With learning on, reasons are distilled: a general one is a preference
  // below, one about a single piece is dropped, and one not distilled yet
  // is shown softly ("said once").
  const reasons = learningOn(ctx) ? [] : unique(ctx.history.rejectionReasons).slice(0, 6)
  const lenses = overusedLenses(earlier)
  const learned = renderLearnedBlock(ctx.learning, 'ideas', ctx.platform?.id ?? null)

  const sections: string[] = []
  if (covered.length > 0) {
    sections.push(
      `ALREADY COVERED FOR THIS ACCOUNT (drafted or awaiting review) — do not repeat these angles:\n${bullets(covered)}`
    )
  }
  if (rejected.length > 0) {
    sections.push(
      `IDEAS THE REVIEWER REJECTED — do not propose these again, and steer away from what they have in common:\n${bullets(rejected)}`
    )
  }
  if (reasons.length > 0) {
    sections.push(
      `WHAT THE REVIEWER SAID WHEN REJECTING EARLIER WORK — apply it:\n${bullets(reasons.map(r => `"${r}"`))}`
    )
  }
  if (motifs.length > 0) {
    sections.push(
      `RECURRING LATELY — this account's recent ideas and posts keep coming back to these (how many of them mention each). Stay on its subject and goals, but give every new idea a different moment, setting, example and joke, and no two ideas in this batch the same one. Use one of these only where an idea cannot exist without it:\n${bullets(motifs.map(m => `${m.phrase} (${m.count})`))}`
    )
  }
  if (lenses.length > 0) {
    sections.push(
      `LENSES AND FORMATS USED MOST LATELY — recent runs leaned on these (how many of the last ${LENS_WINDOW} ideas used each). Use them less this run, and favour lenses or formats the list above offers that recent ideas have not used:\n${bullets(lenses.map(l => `${l.angle.replace(/_/g, ' ')} (${l.count})`))}\nVary the side of the business each idea looks from as well: the customer's result, money (cost, price, return), risk and trust, time and speed, the people doing the work, how the work is done, the market and competitors.`
    )
  }
  if (learned) sections.push(learned)
  const performed = renderPerformanceForIdeas(ctx.performance)
  if (performed) sections.push(performed)
  return sections.join('\n\n')
}

/** Lenses counted over this many of the latest earlier ideas. */
const LENS_WINDOW = 20

/**
 * Lenses (or casual formats) the latest ideas used at least three times and
 * for at least a fifth of them: what runs keep leaning on. Ideas made before
 * lenses were recorded say nothing.
 */
export function overusedLenses(
  ideas: ReviewHistory['ideas']
): Array<{ angle: string; count: number }> {
  const recent = ideas
    .map(i => i.perspectiveAngle?.trim())
    .filter((a): a is string => !!a)
    .slice(0, LENS_WINDOW)
  if (recent.length < 6) return []
  const counts = new Map<string, number>()
  for (const a of recent) counts.set(a, (counts.get(a) ?? 0) + 1)
  return [...counts.entries()]
    .filter(([, n]) => n >= 3 && n / recent.length >= 0.2)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([angle, count]) => ({ angle, count }))
}

/** Learning is loaded and on: prompts read what it taught, not the raw feedback. */
export const learningOn = (ctx: Pick<GenerationContext, 'learning'>) =>
  !!ctx.learning?.enabled

/**
 * The section a drafting prompt carries about the author's feedback: what
 * learning taught for this surface and platform when it is on, else the raw
 * corrections under the heading the prompt always had. `platform` is a
 * platform id, 'blog', or null for what holds on every platform.
 */
export function renderFeedbackSection(
  ctx: GenerationContext,
  surface: LearningSurface,
  platform: string | null,
  heading: string
): string {
  // What this platform's results taught, after the author's own feedback.
  const performed =
    surface === 'posts' ? renderPerformanceForPosts(ctx.performance, platform) : ''
  const tail = performed ? `\n${performed}\n` : ''
  if (learningOn(ctx)) {
    const learned = renderLearnedBlock(ctx.learning, surface, platform)
    return (learned ? `\n${learned}\n` : '') + tail
  }
  const feedback = renderReviewerFeedbackBlock(ctx)
  return (feedback ? `\n${heading}\n${feedback}\n` : '') + tail
}

/**
 * The reviewer's corrections, for drafting: why posts were rejected and how
 * they rewrote the model's hooks. Only human actions change it, so the
 * drafting instructions stay cacheable across a run.
 */
export function renderReviewerFeedbackBlock(ctx: GenerationContext): string {
  const lines = unique(ctx.history.rejectionReasons)
    .slice(0, 5)
    .map(r => `- Rejected earlier work because: "${r}"`)

  const hookEdits = ctx.history.drafts
    .filter(d => d.originalHook.trim() && d.hook.trim() !== d.originalHook.trim())
    .slice(0, 3)
  for (const d of hookEdits) {
    lines.push(`- Rewrote the hook "${d.originalHook.trim()}" as "${d.hook.trim()}"`)
  }
  return lines.join('\n')
}

/**
 * Who posts and who reads, for the image brief. Without it every account got
 * the same dark technical diagram whatever its field or audience.
 */
export function renderMediaContext(ctx: GenerationContext): string {
  const a = ctx.account
  const org = a.company && a.company !== a.name ? ` (${a.company})` : ''
  const lines = [
    `Posted by: ${a.name}${org}, ${a.accountType === 'company' ? 'a company page' : 'a person'}`
  ]
  if (a.industry) lines.push(`Industry: ${a.industry}`)
  // The post's platform decides how it should feel: without this the art
  // director made a business graphic for a dancer's Instagram.
  const style = styleFor(ctx, platformOf(ctx).id)
  if (isCasualStyle(style)) {
    lines.push(
      `Style: for the people who follow them, not a business audience. Make it ${style === 'fun' ? 'playful, funny and bold' : 'warm, personal and natural'}, like their own feed; never corporate, never a diagram, chart or business layout.`
    )
  }
  const audiences = ctx.audiences
    .map(x => x.name.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
  if (audiences.length > 0) {
    lines.push(`Seen by: ${audiences.join('; ').slice(0, 400)}`)
  }
  return lines.join('\n')
}
