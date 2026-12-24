import type { Idea } from '@/db/schema'
import {
  FORMATS,
  PLATFORMS,
  formatCharCount,
  isCasualStyle,
  type ContentStyle,
  videoScriptOf,
  WORDS_PER_SECOND,
  type FormatId,
  type FormatSpec,
  type MediaFormat
} from '@/lib/formats'
import {
  renderInsightsForDrafting,
  renderInsightsForVideo
} from '@/lib/profile-insights/render'
import { channelNote, forFormat } from '../../channel-context'
import {
  describeCta,
  describeGoalLink,
  motifList,
  recentMotifs,
  renderAlsoSupportsBlock,
  renderAudienceBlock,
  renderGoalBlock,
  renderGuardrailsBlock,
  renderFeedbackSection,
  renderIdentityBlock,
  renderVoiceBlock,
  resolveLinkPlacement,
  styleFor,
  type GenerationContext
} from '../../context-blocks'
import { CASUAL_TRUTH_RULES, casualStyleRules } from '../shared/casual-rules'
import { renderIdeaEvidence } from '../shared/evidence'
import {
  partName,
  regeneratePartTask,
  type RegeneratePart
} from '../shared/regenerate-part'
import {
  fromVersionsTask,
  IDEA_AS_BACKGROUND,
  hashtagField,
  pickedVersionsPrompt,
  REVISE_FROM_VERSIONS,
  type FromVersions,
  type PickedVersion
} from '../shared/picked-versions'
import { findabilityRules } from '../shared/findability'
import { NATURAL_WRITING_RULES } from '../shared/natural-writing'
import { renderReferenceForDrafting } from '@/lib/reference-post/render'
import { TRUTH_RULES } from '../shared/truth-rules'
import { postContentTypes, renderSkillsBlock } from '@/lib/skill-library'
import type { VariantDraft } from './schema'
import { GOAL_HEADING } from '../post-drafting/prompt'
import { renderLearnedBlock } from '@/lib/learning/render'
import { renderPerformanceForPosts } from '@/lib/performance/render'
import { renderPostVariety } from '../../variety'

/**
 * The prompt for every non-LinkedIn format, in three parts sent in this
 * order so the model's prompt cache does the most work:
 *
 * 1. buildSharedInstructions: the author, readers, goal, voice and rules.
 *    The same for every format of every idea with this goal.
 * 2. buildIdeaBlock: the approved idea and its evidence. The same for every
 *    format of this idea.
 * 3. buildFormatPrompt: the platform, its rules and what to produce. The only
 *    part that differs between an idea's X thread and its Instagram caption.
 *
 * LinkedIn keeps its own prompt (../post-drafting), unchanged.
 */

/**
 * Another post of the same idea that the reviewer approved: its text is the
 * reviewed account of the idea (argument, example, facts) that this format
 * carries over, rewritten for its own platform.
 */
export interface ApprovedSibling {
  formatId: FormatId
  /** Plain text: a single post's parts, or a thread's posts split by "---". */
  text: string
}

/**
 * What goes out with the post's text, as drafting planned it, and whether
 * the writer may make a single-image post a carousel instead (a new post in
 * a format that takes one; never a rewrite, which keeps its media).
 */
export interface MediaPlan {
  format: MediaFormat
  mayChooseCarousel?: boolean
}

/** Starts a visual idea that asks for a carousel (see suggestsCarousel). */
export const CAROUSEL_VISUAL_PREFIX = 'Carousel:'

function mediaRule(media: MediaPlan | undefined): string | null {
  if (!media || media.format === 'video') return null
  if (media.format === 'carousel') {
    return 'This post goes out as a carousel: slides designed separately from this text. What you write is the caption beside them: open on the hook, give the context or story the slides do not, and say in a line what the slides walk through; you may invite people to swipe. Do not list every point the slides make, and do not number points.'
  }
  if (media.format === 'image' && media.mayChooseCarousel) {
    return `This post goes out with one image. When the idea is clearly best told as slides (steps, a short list, a framework, a before and after), make it a carousel instead: start visualIdea with "${CAROUSEL_VISUAL_PREFIX}", say what the slides show, and write the caption for a carousel. Otherwise never mention swiping, slides or a carousel.`
  }
  if (media.format === 'image') {
    return 'This post goes out with one image. Never mention swiping, slides or a carousel.'
  }
  return 'Never mention swiping, slides or a carousel: this post has none.'
}

/** The style a format's posts are written in: its platform's. */
export const styleOfFormat = (ctx: GenerationContext, formatId: FormatId): ContentStyle =>
  styleFor(ctx, FORMATS[formatId].platform)

/**
 * The shared block for one style. Formats of the same style share it (and its
 * cache entry); a professional one is the block every format had before
 * styles existed.
 */
export function buildSharedInstructions(
  ctx: GenerationContext,
  style: ContentStyle = 'professional'
): string {
  const guardrails = renderGuardrailsBlock(ctx)
  // Shared by every platform: what learning taught that holds on all of
  // them (each request adds its own platform's), or the raw corrections.
  const feedback = renderFeedbackSection(
    ctx,
    'posts',
    null,
    "REVIEWER FEEDBACK ON EARLIER POSTS — the author's own corrections; apply them"
  )
  const alsoSupports = renderAlsoSupportsBlock(ctx)
  const casual = isCasualStyle(style) ? style : null

  return `You are a ghostwriter who writes finished social media posts for one specific author${casual ? `, for the people who follow them: ${casual === 'fun' ? 'fun and playful' : 'casual and personal'}, never corporate` : ''}, one platform at a time. You write in their voice, not yours, and you never invent facts${casual ? ' about them' : ''}. Each request names the platform and its rules; the facts, the goal and the author's voice stay the same on every platform, while the length, shape and register change to suit it.

AUTHOR
${renderIdentityBlock(ctx)}

READER (the author's audience in general; a request may name who follows them on its platform)
${renderAudienceBlock(ctx)}

${GOAL_HEADING}${renderGoalBlock(ctx.primaryGoal)}
${alsoSupports ? `\nIT ALSO SUPPORTS these goals: reinforce their messages where the argument meets them, with no second call to action or link:\n${alsoSupports}\n` : ''}
VOICE — the author's core voice, on every platform
${renderVoiceBlock(ctx)}
${guardrails ? `\nGUARDRAILS\n${guardrails}\n` : ''}
TRUTH RULES
${casual ? CASUAL_TRUTH_RULES : TRUTH_RULES}

HOW EVERY POST SHOULD READ
${
  casual
    ? casualStyleRules(casual)
    : `- Open on one concrete thing: a specific moment, a figure from the evidence, or a claim a reader could disagree with. No throat-clearing, no "Ever wondered...", no definition of the topic.
- One idea per post, made through one specific example rather than a list of abstractions. If the idea asks for an example, include it.
- When the platform is short, keep the core argument and its strongest piece of evidence; cut words, never the argument.
- Do not announce what the post is or is not ("this is not a pitch", "here's the thing"). Show it.
- Do not summarise at the end; the last line adds something.
- Never ask for engagement for its own sake ("comment YES", "tag a friend", "like if you agree").
- Write the way this author would say it to one reader, not the way a report is written.`
}
${NATURAL_WRITING_RULES}

BEING FOUND — in search and in AI answers (each request says how its platform's search works)
${findabilityRules(style)}
${feedback}`
}

/**
 * `fromVersions`: for Generate from versions, the idea as background
 * (IDEA_AS_BACKGROUND), without its opening concept.
 */
export function buildIdeaBlock(idea: Idea, fromVersions = false): string {
  // Only for an idea made from a shared post, so every other prompt stays as it was.
  const reference = renderReferenceForDrafting(idea.reference)
  return `${fromVersions ? IDEA_AS_BACKGROUND : 'THE APPROVED IDEA'}
Title: ${idea.title}
Thesis: ${idea.thesis || ''}
Angle: ${idea.angle || ''}
Why now: ${idea.whyNow || ''}${
    fromVersions
      ? ''
      : `\nOpening idea (adapt it to the platform; do not copy it verbatim): ${idea.hookConcept || idea.hook}`
  }
Core argument: ${idea.coreArgument || ''}
Reader takeaway: ${idea.audienceTakeaway || ''}

EVIDENCE YOU MAY USE (nothing outside this${fromVersions ? ' and the versions picked' : ''}):
${renderIdeaEvidence(idea.supportingEvidence)}${reference ? `\n\n${reference}` : ''}`
}

function describeRange(range: { min: number; max: number }): string {
  if (range.max === 0) return 'none at all'
  if (range.min === range.max) return `exactly ${range.min}, at the end`
  return `between ${range.min} and ${range.max}, at the end`
}

function emojiRule(ctx: GenerationContext, spec: FormatSpec): string {
  const level = ctx.prefs.constraints.emoji_level
  if (level === 'none') return 'Use no emoji at all.'
  if (level === 'liberal') return 'Emoji are welcome where they add warmth.'
  // X posts have no lists to mark, and each emoji costs two of 280 characters.
  if (spec.platform === 'x') return 'At most one emoji, never mid-sentence.'
  return 'Emoji only as list markers, never mid-sentence.'
}

/** Where the goal's link goes on this platform, if it has one. */
function linkRule(ctx: GenerationContext, spec: FormatSpec): string {
  const link = describeGoalLink(ctx.primaryGoal)
  const comment = spec.commentLabel.toLowerCase()
  if (spec.links.inBody === 'not_clickable') {
    return link
      ? `Links are not clickable here. Never write a URL in the caption; when the post leads to the goal's action, say the link is in the bio. Leave linkComment empty.`
      : 'Links are not clickable here. Never write a URL. Leave linkComment empty.'
  }
  const inBody =
    spec.links.inBody === 'ok' && resolveLinkPlacement(ctx.primaryGoal) === 'body'
  const parts: string[] = []
  if (spec.links.note) parts.push(spec.links.note)
  if (!link) {
    parts.push(`No link is needed. Leave linkComment empty unless a source is worth linking in the ${comment}.`)
  } else if (inBody) {
    parts.push(`Include this link once in the post, near the call to action: ${link}. Leave linkComment empty.`)
  } else {
    parts.push(`Keep links out of the post itself. Put the goal's link in linkComment (the ${comment}): ${link}`)
  }
  return parts.join(' ')
}

function renderExemplars(ctx: GenerationContext, spec: FormatSpec): string {
  const platform = spec.platform
  const exemplars = ctx.samplePosts
    .slice()
    .sort(
      (a, b) =>
        Number(b.exampleSource === 'ai-import') -
          Number(a.exampleSource === 'ai-import') ||
        Number(b.performedWell) - Number(a.performedWell)
    )
    .slice(0, 4)
  if (exemplars.length === 0) return ''
  const fromElsewhere = exemplars.some(s => (s.platform || 'linkedin') !== platform)
  const label = PLATFORMS[platform].label
  const intro = fromElsewhere
    ? `HOW THIS AUTHOR WRITES — approved writing examples, some written for other platforms. Match the voice and idiom, not their length or layout; this is a ${spec.label}. Use these as style references only, not as evidence for facts or links.`
    : `HOW THIS AUTHOR WRITES ON ${label.toUpperCase()} — match the rhythm, structure and idiom of these approved writing examples. Use them as style references only, not as evidence for facts or links:`
  return `${intro}\n\n${exemplars
    .map((s, i) => {
      const tag = s.exampleSource === 'ai-import'
        ? `Approved writing example ${i + 1}`
        : s.performedWell
        ? `Example ${i + 1} (performed well${s.engagementNote ? `: ${s.engagementNote}` : ''})`
        : `Example ${i + 1}`
      return `${tag}:\n"""\n${s.content}\n"""`
    })
    .join('\n\n')}`
}

/**
 * A new post built like the author's own post that did well on this same
 * platform keeps near that post's length (src/lib/performance/repeat.ts):
 * the length was part of what worked. Null otherwise.
 */
function ownPostLength(spec: FormatSpec, idea?: { reference?: Idea['reference'] }): number | null {
  const ref = idea?.reference
  if (!ref?.own || ref.own.mode !== 'like' || ref.source !== spec.platform || spec.structure !== 'single') return null
  return Math.min(spec.limits.maxChars, Math.max(80, ref.text.length))
}

function renderProduceList(
  ctx: GenerationContext,
  spec: FormatSpec,
  media?: MediaPlan,
  /** Their posts on this platform were analyzed (WHAT THEIR … ALREADY LOOKS LIKE). */
  analyzed = false,
  /** ownPostLength: the length to aim for in place of the format's. */
  ownLength: number | null = null
): string {
  const hashtags =
    spec.hashtags === 'voice'
      ? `follow the author's policy: "${ctx.prefs.constraints.hashtag_policy}"`
      : describeRange(spec.hashtags)
  const cta = describeCta(ctx)

  if (spec.structure === 'script') {
    const seconds = spec.limits.seconds!
    const words = Math.round(seconds.target * WORDS_PER_SECOND)
    const shots = spec.limits.shots ?? { min: 4, max: 8 }
    // A video the app records (shots set) is its on-screen text: each shot a
    // slide (src/lib/video/render).
    const each = spec.limits.shots
      ? "say (the shot's line, shown as the caption under the slide, written as natural spoken words), show (a short phrase naming what the slide is about) and onScreenText (2 to 6 words, the shot's point, shown big on its slide; never empty)."
      : 'say (the words spoken, written to be said aloud), show (what is on screen, described so a video model can show it) and, when it helps, onScreenText (a few words of overlay).'
    return `Produce:
1. shots — the video in order, usually ${shots.min} to ${shots.max} shots. Each has: ${each} The first shot is the hook. All the spoken words together take about ${seconds.target} seconds (about ${words} words), never over ${seconds.max} seconds. The last shot carries the call to action: ${cta}
2. caption — the text posted with the video, about ${spec.limits.targetChars} characters, never over ${spec.limits.maxChars}${spec.limits.foldChars ? `; its first ${spec.limits.foldChars} characters show before "more"` : ''}
${spec.platform === 'youtube' ? '3. title — at most 100 characters: exactly what the viewer gets, in the words they would search' : '3. title — leave empty'}
4. hashtags — ${hashtags}, without the # symbol; they go after the caption
5. alternateHooks — 2 to 3 genuinely different spoken first lines
6. linkComment — as the link rule above says
7. hook, body, cta, posts and visualIdea — leave empty; the shots carry them
8. selfScores — honest 1-10 ratings`
  }

  if (spec.structure === 'thread') {
    const parts = spec.limits.parts!
    return `Produce:
1. posts — ${parts.min} to ${parts.max} posts, each about ${spec.limits.targetChars} characters and never over ${spec.limits.maxChars}. The last post carries the call to action: ${cta}
2. hook, body and cta — leave empty; the posts carry them
3. linkComment — as the link rule above says
4. hashtags — ${hashtags}, without the # symbol
5. alternateHooks — 2 to 3 genuinely different first posts
6. visualIdea, shots, caption and title — leave empty
7. selfScores — honest 1-10 ratings`
  }

  const fold = spec.limits.foldChars
  return `Produce:
1. hook — the opening line${fold ? `, a complete thought within ${fold} characters` : ''}
2. body — the rest of the post; do not repeat the hook. Hook, body, call to action and hashtags together about ${ownLength ?? spec.limits.targetChars} characters${ownLength ? ", the length of the author's own post this one is built like" : analyzed ? `, and no longer than their own ${PLATFORMS[spec.platform].label} captions run (see what their ${PLATFORMS[spec.platform].label} already looks like): an account that posts one-liners gets a short caption` : ''}, never over ${spec.limits.maxChars}
3. cta — ${cta}
4. linkComment — as the link rule above says
5. hashtags — ${hashtags}, without the # symbol
6. alternateHooks — 2 to 3 genuinely different openings
7. visualIdea — ${
    media?.format === 'carousel'
      ? "what the carousel's slides show, in one sentence"
      : spec.id === 'instagram.caption'
        ? media?.mayChooseCarousel
          ? 'the image this caption goes with, or the carousel as the media rule says'
          : 'the image this caption goes with'
        : isCasualStyle(styleOfFormat(ctx, spec.id))
        ? 'what the author should photograph or film to go with this post, in one or two sentences'
        : 'leave empty'
  }
8. posts, shots, caption and title — leave empty; this is a single post
9. selfScores — honest 1-10 ratings`
}

/**
 * The idea's approved posts on other platforms, to carry over: an X version
 * written after the reviewer approved (and perhaps corrected) the LinkedIn
 * post keeps that post's argument and facts instead of drifting from it.
 */
function renderApprovedSiblings(siblings: ApprovedSibling[], spec: FormatSpec): string {
  const one = siblings.length === 1
  return [
    `THIS IDEA, ALREADY APPROVED ELSEWHERE — the reviewer checked ${one ? 'this post' : 'these posts'}:`,
    ...siblings.map(s => `${FORMATS[s.formatId].label}:\n"""\n${s.text}\n"""`),
    `Carry over ${one ? 'its' : 'their'} argument, example and facts: you may use ${one ? 'its' : 'their'} facts as you use the evidence, leave out nothing the argument needs, and add nothing ${one ? 'it does' : 'they do'} not say and the evidence does not hold. Do not copy sentences or the opening; write the ${spec.label} fresh, within its rules and limits.`
  ].join('\n')
}

/** The platform, its rules and what to produce: the only per-format part. */
export function buildFormatPrompt(
  baseCtx: GenerationContext,
  formatId: FormatId,
  /** How this idea's posts on other platforms already open. */
  siblingOpenings: string[] = [],
  /** This idea's posts the reviewer approved on other platforms. */
  approvedSiblings: ApprovedSibling[] = [],
  /** What goes out with the text. */
  media?: MediaPlan,
  /**
   * The idea, for the opening style and shape to vary (../../variety); off
   * (`variety: false`) for a rewrite the reviewer gave instructions for.
   * `fromVersions`: Generate from versions, the post written from the
   * versions shown after this (fromVersionsTask), so it is not asked to open
   * or illustrate differently from the author's recent posts.
   */
  options: {
    idea?: Pick<Idea, 'id' | 'supportingEvidence'> & { reference?: Idea['reference'] }
    variety?: boolean
    fromVersions?: boolean
  } = {}
): string {
  const spec = FORMATS[formatId]
  const platform = PLATFORMS[spec.platform]
  const ctx = forFormat(baseCtx, formatId)
  const visual = mediaRule(media)
  const note = channelNote(ctx, spec.platform)
  // Only with three or more earlier posts here, so other prompts stay as they were.
  const brief =
    options.idea && options.variety !== false
      ? renderPostVariety(ctx, options.idea, spec.platform)
      : ''
  // What the author taught about this platform alone; the rest is shared.
  const learned = renderLearnedBlock(ctx.learning, 'posts', spec.platform, { scopedOnly: true })
  // What this platform's results taught (src/lib/performance).
  const performed = renderPerformanceForPosts(ctx.performance, spec.platform)

  const fromVersions = options.fromVersions === true
  const recentHooks = fromVersions
    ? []
    : ctx.history.drafts
        .map(d => d.hook.trim())
        .filter(Boolean)
        .slice(0, 5)
  // The specifics this account keeps reusing (a food, a setting, a joke).
  const overused = fromVersions ? [] : recentMotifs(ctx, { drafts: 'own' })
  const exemplars = renderExemplars(ctx, spec)
  // How the author's public posts on this platform already read, when known;
  // for a video script, also how they look, from their nearest account.
  const profile =
    spec.structure === 'script'
      ? renderInsightsForVideo(ctx.platformInsights, spec.platform)
      : renderInsightsForDrafting(ctx.platformInsights?.[spec.platform], spec.platform)
  // This format's skills: a video's script takes video skills, a post that
  // is or may become a carousel takes carousel skills too.
  const skills = renderSkillsBlock(ctx.skills, {
    contentTypes: postContentTypes(
      media?.mayChooseCarousel ? 'carousel' : media?.format,
      { script: spec.structure === 'script' }
    ),
    platforms: [spec.platform]
  })

  const lines = [
    fromVersions ? fromVersionsTask(spec.label) : `Write the ${spec.label} for this idea.`,
    ...(approvedSiblings.length > 0
      ? ['', renderApprovedSiblings(approvedSiblings, spec)]
      : []),
    '',
    `PLATFORM: ${platform.label}`,
    `How posts read here: ${spec.register ?? platform.register}`,
    `How posts open here: ${spec.opening ?? platform.opening} Do not reuse the idea's opening concept word for word.`,
    `How people find posts here: ${platform.discovery}`,
    ...(note?.audience
      ? [`Who follows this author on ${platform.label}: ${note.audience}. Write for them.`]
      : []),
    ...(note?.tone
      ? [
          `How this author sounds on ${platform.label}, beyond the core voice: ${note.tone}. These are traits of the feed as a whole: a recurring bit, shout-out or sign-off belongs in the posts it fits, not in every one.`
        ]
      : []),
    ...(note?.rubric
      ? [
          `How this author writes on ${platform.label}, learned from their own ${platform.label} posts. Where it differs from the core voice, follow this:`,
          note.rubric
        ]
      : []),
    ...(profile ? ['', profile] : []),
    '',
    'FORMAT RULES',
    ...spec.rules.map(r => `- ${r}`),
    `- ${emojiRule(ctx, spec)}`,
    `- Links: ${linkRule(ctx, spec)}`,
    ...(visual ? [`- Media: ${visual}`] : []),
    ...(skills ? ['', skills] : []),
    ...(siblingOpenings.length > 0
      ? [
          '',
          "This idea's posts on other platforms already open with the lines below. Someone who follows the author on both should not read the same opening twice, so open differently:",
          ...siblingOpenings.map(h => `- ${h}`)
        ]
      : []),
    ...(recentHooks.length > 0
      ? [
          '',
          `This author's latest ${spec.label}s opened with the lines below. Open differently, and do not reuse their phrasing:`,
          ...recentHooks.map(h => `- ${h}`)
        ]
      : []),
    ...(overused.length > 0
      ? [
          '',
          `This author's recent ideas and posts keep using the same specifics: ${motifList(overused)}. Use other examples, objects, places and situations in this ${spec.label}, unless the idea is about one of them.`
        ]
      : []),
    ...(brief ? ['', brief] : []),
    ...(learned ? ['', learned] : []),
    ...(performed ? ['', performed] : []),
    ...(exemplars ? ['', exemplars] : []),
    '',
    renderProduceList(ctx, spec, media, Boolean(profile), ownPostLength(spec, options.idea))
  ]
  return lines.join('\n')
}

/** A post as the regenerate and revision prompts show it, in its own shape. */
function renderVersion(
  formatId: FormatId,
  post: { hook: string; body: string; cta?: string | null; payload?: Record<string, unknown> | null }
): string {
  const spec = FORMATS[formatId]
  if (spec.structure === 'thread') {
    return `Posts:\n${[post.hook, post.body].filter(Boolean).join('\n---\n')}`
  }
  if (spec.structure === 'script') {
    const script = videoScriptOf(post)
    const shots = script.shots
      .map(
        (shot, i) =>
          `${i + 1}. Say: ${shot.say}${shot.show ? `\n   Show: ${shot.show}` : ''}${shot.onScreenText ? `\n   On screen: ${shot.onScreenText}` : ''}`
      )
      .join('\n')
    return `${script.title ? `Title: ${script.title}\n` : ''}Shots (about ${script.seconds} seconds spoken):\n${shots}\nCaption: ${script.caption}`
  }
  return `Hook: ${post.hook}\nBody:\n${post.body}\nCTA: ${post.cta || ''}`
}

/**
 * The same request, plus the post as it stands and what the reviewer wants
 * changed. Without an instruction the reviewer just wants another take.
 */
export function buildRegeneratePrompt(
  baseCtx: GenerationContext,
  formatId: FormatId,
  current: {
    hook: string
    body: string
    cta?: string | null
    payload?: Record<string, unknown> | null
  },
  instruction: string | null,
  siblingOpenings: string[] = [],
  approvedSiblings: ApprovedSibling[] = [],
  media?: MediaPlan,
  idea?: Pick<Idea, 'id' | 'supportingEvidence'>,
  /** Only this part is written again; the rest stays as it is. */
  part: RegeneratePart = 'post',
  /** Generate from versions: written from these instead of `current`. */
  picked?: readonly PickedVersion[]
): string {
  const spec = FORMATS[formatId]
  if (picked?.length) {
    return `${buildFormatPrompt(baseCtx, formatId, siblingOpenings, approvedSiblings, media, { idea, variety: false, fromVersions: true })}

${pickedVersionsPrompt(picked, spec.label, v => `${renderVersion(formatId, v)}\n${hashtagField(v.hashtags)}`, instruction)}`
  }
  const shown = renderVersion(formatId, current)
  const task = regeneratePartTask(formatId, part, current)
  return `${buildFormatPrompt(baseCtx, formatId, siblingOpenings, approvedSiblings, media, { idea, variety: !instruction })}

${
    task
      ? `The reviewer asked for a new ${partName(formatId, part)} for this ${spec.label}.`
      : `The reviewer asked for a new version of this ${spec.label}.${
          instruction
            ? ' Keep what works and change what they ask for.'
            : ' Write a genuinely different take: a different opening and a different example, with the same argument and evidence.'
        }`
  }

CURRENT VERSION
${shown}${
    task
      ? `

${task}`
      : ''
  }${
    instruction
      ? `

WHAT THE REVIEWER WANTS CHANGED — follow it, within the truth rules:
${instruction}${task ? `\nIt is about the ${partName(formatId, part)}: change nothing else.` : ''}`
      : ''
  }`
}

/** The same request, plus the previous attempt and the checks it failed. */
export function buildRevisionPrompt(
  baseCtx: GenerationContext,
  formatId: FormatId,
  previous: VariantDraft,
  failedChecks: string[],
  siblingOpenings: string[] = [],
  approvedSiblings: ApprovedSibling[] = [],
  media?: MediaPlan,
  idea?: Pick<Idea, 'id' | 'supportingEvidence'>,
  /** Generate from versions: the draft was written from these, and keeps to them. */
  from?: FromVersions
): string {
  const spec = FORMATS[formatId]
  const shown = renderVersion(formatId, previous)
  const length = formatCharCount(formatId, previous)
  return `${
    from
      ? buildRegeneratePrompt(baseCtx, formatId, previous, from.instruction, siblingOpenings, approvedSiblings, media, idea, 'post', from.versions)
      : buildFormatPrompt(baseCtx, formatId, siblingOpenings, approvedSiblings, media, { idea })
  }

Your previous draft failed these checks. Rewrite it so every one passes, keeping the argument and the voice intact.${from ? REVISE_FROM_VERSIONS : ''}

PREVIOUS DRAFT (${length} characters as ${PLATFORMS[spec.platform].label} counts them)
${shown}

FAILED CHECKS
${failedChecks.map(m => `- ${m}`).join('\n')}`
}
