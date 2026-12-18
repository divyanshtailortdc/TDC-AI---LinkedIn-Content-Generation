import type { MediaFormat } from '@/lib/formats/types'
import type { Idea } from '@/db/schema'
import {
  describeCta,
  describeGoalLink,
  describeHashtags,
  motifList,
  platformOf,
  recentMotifs,
  renderAlsoSupportsBlock,
  renderAudienceBlock,
  renderConstraintsBlock,
  renderGoalBlock,
  renderGuardrailsBlock,
  renderFeedbackSection,
  renderIdentityBlock,
  renderVoiceBlock,
  resolveLinkPlacement,
  styleFor,
  type GenerationContext
} from '../../context-blocks'
import {
  DEFAULT_FORMAT,
  isCasualStyle,
  PLATFORMS as FORMAT_PLATFORMS
} from '@/lib/formats'
import { renderInsightsForDrafting } from '@/lib/profile-insights/render'
import {
  CASUAL_TRUTH_RULES,
  casualPersona,
  casualStyleRules
} from '../shared/casual-rules'
import { renderIdeaEvidence } from '../shared/evidence'
import {
  partName,
  regeneratePartTask,
  type RegeneratePart
} from '../shared/regenerate-part'
import { findabilityRules } from '../shared/findability'
import {
  fromVersionsTask,
  IDEA_AS_BACKGROUND,
  hashtagField,
  pickedVersionsPrompt,
  REVISE_FROM_VERSIONS,
  type FromVersions,
  type PickedVersion
} from '../shared/picked-versions'
import { NATURAL_WRITING_RULES } from '../shared/natural-writing'
import { renderReferenceForDrafting } from '@/lib/reference-post/render'
import { TRUTH_RULES } from '../shared/truth-rules'
import { postContentTypes, renderSkillsBlock } from '@/lib/skill-library'
import type { DraftGenerationResult } from './schema'
import { renderPostVariety } from '../../variety'

/** The exemplars that teach rhythm better than any slider can. */
export function renderExemplars(ctx: GenerationContext): string {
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

  return exemplars
    .map((s, i) => {
      const label = s.exampleSource === 'ai-import'
        ? `Approved writing example ${i + 1}`
        : s.performedWell
        ? `Example ${i + 1} (performed well${s.engagementNote ? `: ${s.engagementNote}` : ''})`
        : `Example ${i + 1}`
      return `${label}:\n"""\n${s.content}\n"""`
    })
    .join('\n\n')
}

/**
 * Where the instructions turn from the author to the goal: drafting cuts them
 * here into two cached blocks (splitForCache), so drafts of ideas with
 * different goals still share the part before it.
 */
export const GOAL_HEADING = 'GOAL THIS POST SERVES\n'

/**
 * Everything stable for this account and goal, sent as cached blocks: every
 * draft after the first in a run reads the author's part from cache, and the
 * rest too when its idea has the same goal.
 */
export function buildInstructions(ctx: GenerationContext): string {
  const goal = ctx.primaryGoal
  const exemplars = renderExemplars(ctx)
  const guardrails = renderGuardrailsBlock(ctx)
  // What learning taught for this platform, or the raw corrections without it.
  const feedback = renderFeedbackSection(
    ctx,
    'posts',
    platformOf(ctx).id,
    "REVIEWER FEEDBACK ON EARLIER POSTS — the author's own corrections; apply them"
  )
  const alsoSupports = renderAlsoSupportsBlock(ctx)
  // A casual or fun platform gets posts for followers; a professional one
  // the prompt it always had.
  const style = styleFor(ctx, platformOf(ctx).id)
  const casual = isCasualStyle(style) ? style : null
  // How the author's public posts here already read; only when known, so
  // the prompt is otherwise the one it always was.
  const profile = renderInsightsForDrafting(
    ctx.platformInsights?.[platformOf(ctx).id],
    platformOf(ctx).id
  )

  return `${
    casual
      ? casualPersona(platformOf(ctx).name, casual)
      : `You are a ghostwriter producing a finished ${platformOf(ctx).name} post for one specific author. You write in their voice, not yours, and you never invent facts.`
  }

AUTHOR
${renderIdentityBlock(ctx)}

READER
${renderAudienceBlock(ctx)}

${GOAL_HEADING}${renderGoalBlock(goal)}
${alsoSupports ? `\nIT ALSO SUPPORTS these goals: reinforce their messages where the argument meets them, with no second call to action or link:\n${alsoSupports}\n` : ''}
VOICE — match this precisely
${renderVoiceBlock(ctx)}

PLATFORM AND FORMAT RULES
${renderConstraintsBlock(ctx)}
${guardrails ? `\nGUARDRAILS\n${guardrails}` : ''}

TRUTH RULES
${casual ? CASUAL_TRUTH_RULES : TRUTH_RULES}

HOW IT SHOULD READ
${
  casual
    ? casualStyleRules(casual)
    : `- Open on one concrete thing: a specific moment, a figure from the evidence, or a claim a reader could disagree with. No throat-clearing, no "Ever wondered...", no definition of the topic.
- One idea per post, made through one specific example (a task, a decision, a scene), not a list of abstractions. If the idea asks for an example, include it.
- Vary sentence length. Use "it's not X, it's Y" at most twice in a post.
- Do not announce what the post is or is not ("this is not a pitch", "here's the thing", "let me be honest"). Show it.
- Do not summarise at the end. The last line before the call to action adds something new.
- Write the way this author would say it to one reader across a table, not the way a report is written.`
}
${NATURAL_WRITING_RULES}

BEING FOUND — in search and in AI answers
${findabilityRules(style)}
- On ${platformOf(ctx).name}: ${FORMAT_PLATFORMS[platformOf(ctx).id].discovery}
${feedback}${profile ? `\n${profile}\n` : ''}${exemplars ? `\nHOW THIS AUTHOR WRITES — match the voice, rhythm and idiom of these examples. They are style references only: do not reuse their claims, names, numbers or links unless the evidence below supports them.\n\n${exemplars}` : ''}`
}

/** The approved idea, its evidence, and exactly what to produce. */
/**
 * What a LinkedIn post that goes out as a carousel is told about its text:
 * it is the caption above the slides, which are designed separately. Only
 * added for a carousel, so every other LinkedIn prompt stays as it was.
 */
export const LINKEDIN_CAROUSEL_BLOCK = `THIS POST IS A CAROUSEL
It goes out with a document carousel: slides designed separately from this text, which LinkedIn shows page by page. The text you write is the caption above them. Open on the hook, give the context or story the slides do not, and say in one line what the slides walk through; you may invite the reader to click through them. Do not list every point the slides make, and do not number points.`

/**
 * Said when the post's media is settled and has no slides (a rewrite, or
 * media the user chose): a new post that promises slides is given them
 * instead, but here "swipe" fails the carousel_wording check and costs a
 * second, full draft call.
 */
export const NO_SLIDES_LINE =
  'This post goes out without slides: never mention swiping, slides or a carousel.'

export function buildPrompt(
  ctx: GenerationContext,
  idea: Idea,
  /** 'carousel' for a post that goes out with slides; anything else changes nothing. */
  mediaFormat?: MediaFormat | null,
  /** The media is settled: a post without slides is told so (NO_SLIDES_LINE). */
  mediaFixed = false,
  /**
   * Ask for the opening style and shape that differ from the recent posts
   * (../../variety). Off for a rewrite the reviewer gave instructions for:
   * theirs come first.
   */
  variety = true,
  /**
   * Generate from versions: the post is written from the versions shown
   * after this brief (fromVersionsTask), so it is not asked to open or
   * illustrate differently from the author's recent posts.
   */
  fromVersions = false
): string {
  const constraints = ctx.prefs.constraints
  const goal = ctx.primaryGoal
  const linkPlacement = resolveLinkPlacement(goal)
  const goalLink = describeGoalLink(goal)

  const recentHooks = ctx.history.drafts
    .map(d => d.hook.trim())
    .filter(Boolean)
    .slice(0, 5)
  const recent =
    recentHooks.length > 0 && !fromVersions
      ? `\nThis author's latest posts opened with the lines below. Open differently, and do not reuse their phrasing or signature lines:\n${recentHooks.map(h => `- ${h}`).join('\n')}\n`
      : ''
  // Only when the history shows a habit, so other prompts stay as they were.
  const overused = recentMotifs(ctx, { drafts: 'own' })
  const habits =
    overused.length > 0 && !fromVersions
      ? `\nThis author's recent ideas and posts keep using the same specifics: ${motifList(overused)}. Use other examples, objects, places and situations in this post, unless the idea is about one of them.\n`
      : ''
  // Only for an idea made from a shared post, so every other prompt stays as it was.
  const reference = renderReferenceForDrafting(idea.reference)
  // Only with three or more earlier posts here, so a new account's prompt
  // stays as it was.
  const brief = variety ? renderPostVariety(ctx, idea) : ''
  // In the prompt, not the cached instructions: a carousel's skills differ
  // from its run's other posts, whose instructions it shares.
  const skills = renderSkillsBlock(ctx.skills, {
    contentTypes: postContentTypes(mediaFormat),
    platforms: [platformOf(ctx).id]
  })

  return `${fromVersions ? fromVersionsTask('post') : 'Write the post for this approved idea.'}
${recent}${habits}${brief ? `\n${brief}\n` : ''}${fromVersions ? `\n${IDEA_AS_BACKGROUND}` : ''}
Title: ${idea.title}
Thesis: ${idea.thesis || ''}
Angle: ${idea.angle || ''}
Why now: ${idea.whyNow || ''}${
    fromVersions
      ? ''
      : `\nHook concept (turn this into real copy, do not copy it verbatim): ${idea.hookConcept || idea.hook}`
  }
Core argument: ${idea.coreArgument || ''}
Reader takeaway: ${idea.audienceTakeaway || ''}

EVIDENCE YOU MAY USE (nothing outside this${fromVersions ? ' and the versions picked below' : ''}):
${renderIdeaEvidence(idea.supportingEvidence)}
${reference ? `\n${reference}\n` : ''}${skills ? `\n${skills}\n` : ''}
Produce:
1. hook — at most ${constraints.hook_max_chars} characters, a complete thought that survives the fold
2. body — the rest of the post after the hook; do not repeat the hook. Plain text; hook and body together about ${constraints.target_chars} characters${
    goalLink && linkPlacement === 'body'
      ? `; include this link once, near the call to action: ${goalLink}`
      : ''
  }
3. cta — ${describeCta(ctx)}
4. firstComment — ${
    linkPlacement === 'first_comment'
      ? `place any link here${goalLink ? ` (use ${goalLink})` : ''}`
      : 'optional: leave it empty, or name a source the post draws on, with its link from the evidence. No new claims, figures or offers'
  }
5. hashtags — ${describeHashtags(constraints)}, without the # symbol
6. alternateHooks — ${Math.max(2, Math.min(constraints.variants_per_post, 3))} genuinely different openings
7. selfScores — honest 1-10 ratings${mediaFormat === 'carousel' ? `\n\n${LINKEDIN_CAROUSEL_BLOCK}` : mediaFixed ? `\n\n${NO_SLIDES_LINE}` : ''}`
}

/** A LinkedIn post's text as a rewrite prompt shows it. */
const renderPostText = (post: { hook: string; body: string; cta?: string | null }) =>
  `Hook: ${post.hook}\nBody:\n${post.body}\nCTA: ${post.cta || ''}`

/**
 * The same brief, plus the post as it stands and what the reviewer wants
 * changed. Without an instruction the reviewer just wants another take.
 */
export function buildRegeneratePrompt(
  ctx: GenerationContext,
  idea: Idea,
  current: { hook: string; body: string; cta?: string | null },
  instruction: string | null,
  mediaFormat?: MediaFormat | null,
  mediaFixed = false,
  /** Only this part is written again; the rest stays as it is. */
  part: RegeneratePart = 'post',
  /** Generate from versions: written from these instead of `current`. */
  picked?: readonly PickedVersion[]
): string {
  if (picked?.length) {
    return `${buildPrompt(ctx, idea, mediaFormat, mediaFixed, false, true)}

${pickedVersionsPrompt(picked, 'post', v => `${renderPostText(v)}\n${hashtagField(v.hashtags)}`, instruction)}`
  }
  const task = regeneratePartTask(DEFAULT_FORMAT, part, current)
  return `${buildPrompt(ctx, idea, mediaFormat, mediaFixed, !instruction)}

${
    task
      ? `The reviewer asked for a new ${partName(DEFAULT_FORMAT, part)} for this post.`
      : `The reviewer asked for a new version of this post.${
          instruction
            ? ' Keep what works and change what they ask for.'
            : ' Write a genuinely different take: a different opening and a different example, with the same argument and evidence.'
        }`
  }

CURRENT VERSION
${renderPostText(current)}${
    task
      ? `

${task}`
      : ''
  }${
    instruction
      ? `

WHAT THE REVIEWER WANTS CHANGED — follow it, within the truth rules:
${instruction}${task ? `\nIt is about the ${partName(DEFAULT_FORMAT, part)}: change nothing else.` : ''}`
      : ''
  }`
}

/** The same brief, plus the previous draft and the checks it failed. */
export function buildRevisionPrompt(
  ctx: GenerationContext,
  idea: Idea,
  previous: DraftGenerationResult,
  failedChecks: string[],
  mediaFormat?: MediaFormat | null,
  mediaFixed = false,
  /** Generate from versions: the draft was written from these, and keeps to them. */
  from?: FromVersions
): string {
  return `${
    from
      ? buildRegeneratePrompt(ctx, idea, previous, from.instruction, mediaFormat, mediaFixed, 'post', from.versions)
      : buildPrompt(ctx, idea, mediaFormat, mediaFixed)
  }

Your previous draft failed these checks. Rewrite it so every one passes, keeping the argument and the voice intact.${from ? REVISE_FROM_VERSIONS : ''}

PREVIOUS DRAFT
Hook: ${previous.hook}
Body:
${previous.body}
CTA: ${previous.cta}

FAILED CHECKS
${failedChecks.map(m => `- ${m}`).join('\n')}`
}
