import type { Idea } from '@/db/schema'
import { renderVarietyBrief, varietyBrief, type VarietyBrief } from '@/lib/diversity/brief'
import { HOOK_STYLE_LABELS } from '@/lib/diversity/hook-style'
import { isCasualStyle } from '@/lib/formats'
import type { PlatformId } from '@/lib/platforms'
import { closestEarlierPost, POST_REPEAT_SIMILARITY } from '@/lib/diversity/post-repeats'
import { hookStylePreferences, phrasesToAvoid, rulesFor } from '@/lib/learning/render'
import type { DraftGuidance } from '@/lib/learning/types'
import type { LintFinding, LintOptions } from '@/lib/lint/run-linter'
import { hookStyleOf } from '@/lib/diversity/hook-style'
import { accountSubjectText, platformOf, styleFor, type GenerationContext } from './context-blocks'

/**
 * How the next post of an idea should differ from the author's recent posts
 * on its platform (~/lib/diversity/brief), from the context drafting already
 * has: the platform's recent posts, the author's learned opening
 * preferences, and the idea's evidence. Pure and deterministic, so the
 * prompt and the record of what was asked (DraftGuidance) always agree.
 * `ctx` is the format's own view (forFormat): its history.drafts are that
 * format's posts.
 */
export function postVariety(
  ctx: GenerationContext,
  idea: Pick<Idea, 'id' | 'supportingEvidence'> | null,
  /** The format's platform: a format's view (forFormat) still names LinkedIn's. */
  platform: PlatformId = platformOf(ctx).id
): VarietyBrief {
  const prefs = hookStylePreferences(ctx.learning, platform)
  const hasFigure = (idea?.supportingEvidence ?? []).some(e => /\d/.test(e.claim ?? ''))
  return varietyBrief({
    recent: ctx.history.drafts.map(d => ({ hook: d.hook, body: d.body, ideaId: d.ideaId ?? null })),
    ideaId: idea?.id ?? null,
    casual: isCasualStyle(styleFor(ctx, platform)),
    hasFigure,
    seed: `${idea?.id ?? 'post'}:${platform}`,
    avoidStyles: prefs.avoid,
    preferStyles: prefs.prefer,
    exclude: accountSubjectText(ctx)
  })
}

/** The brief as prompt text; '' when there is no history to differ from. */
export function renderPostVariety(
  ctx: GenerationContext,
  idea: Pick<Idea, 'id' | 'supportingEvidence'> | null,
  platform: PlatformId = platformOf(ctx).id
): string {
  return renderVarietyBrief(postVariety(ctx, idea, platform))
}

/** Earlier openings shown to a media post; clipped, newest first. */
const MEDIA_RECENT_HOOKS = 5
const HOOK_CLIP = 180

/**
 * For a post written about uploaded media, where the media's style decides
 * how the opening is built: the platform's recent openings to step away from,
 * and wording the recent posts keep reusing. Media posts bypass the idea
 * checks, and six posts of one account about one product retold the same
 * moment (0.77–0.88 similar, 2026-12-15). `ctx` is the format's own view
 * (forFormat); '' when it has no earlier posts.
 */
export function renderMediaVariety(
  ctx: GenerationContext,
  /** The hook of the post being rewritten, which is not an earlier post. */
  except?: string
): string {
  const own = except?.trim()
  const recent = ctx.history.drafts.filter(d => d.hook.trim() && d.hook.trim() !== own)
  if (recent.length === 0) return ''
  const brief = varietyBrief({
    recent: recent.map(d => ({ hook: d.hook, body: d.body, ideaId: d.ideaId ?? null })),
    casual: false,
    hasFigure: false,
    seed: 'media',
    exclude: accountSubjectText(ctx)
  })
  const hooks = recent.slice(0, MEDIA_RECENT_HOOKS).map(d => {
    const hook = d.hook.replace(/\s+/g, ' ').trim()
    return `- "${hook.length > HOOK_CLIP ? `${hook.slice(0, HOOK_CLIP - 1)}…` : hook}"`
  })
  const styles = brief.recentStyles
    .slice(0, 3)
    .map(r => `${HOOK_STYLE_LABELS[r.style].toLowerCase()} ×${r.count}`)
    .join(', ')
  const lines = [
    `Earlier posts here opened like this. Open differently${styles ? ` (they mostly opened with: ${styles})` : ''}, and when this media is about the same thing, make the case through a moment, reader or outcome none of them used:\n${hooks.join('\n')}`
  ]
  if (brief.phrases.length > 0) {
    lines.push(
      `Wording the recent posts keep reusing; do not use any of it here: ${brief.phrases.map(p => `"${p.phrase}"`).join(', ')}.`
    )
  }
  return lines.join('\n')
}

/** How many earlier posts a new one is held apart from. */
const RECENT_WINDOW = 12

/**
 * The format's earlier posts a new post must differ from, newest first:
 * other ideas' posts and posts made from media. The idea's own (its earlier
 * version, when regenerating) are one piece with it. `own` is the hook of a
 * post being rewritten that has no idea. `ctx` is the format's view.
 */
export function earlierPostsOf(
  ctx: GenerationContext,
  options: { ideaId?: string | null; own?: string | null } = {}
): Array<{ hook: string; body: string }> {
  const own = options.own?.trim()
  return ctx.history.drafts
    .filter(d => d.hook.trim() && (!options.ideaId || d.ideaId !== options.ideaId))
    .filter(d => !own || d.hook.trim() !== own)
    .slice(0, RECENT_WINDOW)
}

/**
 * The drafting-time checks for variety and the author's learned wording:
 * openings the recent posts already used, and phrases the author took out of
 * earlier posts. Never on a later recheck of an edited post, where its own
 * opening is history and the wording is the author's choice.
 */
export function varietyLintOptions(
  ctx: GenerationContext,
  platform: PlatformId,
  options: { ideaId?: string | null; own?: string | null } = {}
): Pick<LintOptions, 'recentOpenings' | 'avoidPhrases'> {
  return {
    recentOpenings: earlierPostsOf(ctx, options).map(d => d.hook),
    avoidPhrases: phrasesToAvoid(ctx.learning, 'posts', platform)
  }
}

/** The meaning check's verdict on a draft (~/lib/diversity/post-repeats). */
export interface RepeatCheck {
  /** A blocking finding when the draft says what an earlier post said. */
  finding: LintFinding | null
  /** How close the closest earlier post is, when it could be measured. */
  similarity: number | null
}

/**
 * Whether a draft makes the same case as an earlier post in other words.
 * The finding blocks, so the revision pass retells it; an embedding call of
 * a few thousand tokens (the history is cached), and nothing when meaning
 * cannot be measured.
 */
export async function checkRepeat(
  draft: { hook: string; body: string },
  earlier: Array<{ hook: string; body: string }>,
  abortSignal?: AbortSignal,
  /** False when the opening stays as it is (a body written again alone). */
  options: { opening?: boolean } = {}
): Promise<RepeatCheck> {
  const closest = await closestEarlierPost(draft, earlier, abortSignal)
  if (!closest) return { finding: null, similarity: null }
  const similarity = Math.round(closest.similarity * 1000) / 1000
  if (closest.similarity < POST_REPEAT_SIMILARITY) return { finding: null, similarity }
  const hook = closest.hook.replace(/\s+/g, ' ').trim()
  return {
    similarity,
    finding: {
      rule: 'repeats_earlier_post',
      severity: 'error',
      message: `This post makes nearly the same case as a recent one ("${hook.length > 120 ? `${hook.slice(0, 119)}…` : hook}"), in other words. Keep this idea's point, but make it through a different example, situation or reader${options.opening === false ? '' : ', and open differently'}.`,
      passed: false
    }
  }
}

/** The checks' findings with a repeat check's finding in place of any earlier one. */
export function withRepeat(findings: LintFinding[], repeat: RepeatCheck | null): LintFinding[] {
  const rest = findings.filter(f => f.rule !== 'repeats_earlier_post')
  return repeat?.finding ? [...rest, repeat.finding] : rest
}

/**
 * What a new post was asked to do differently and how it came out, kept on
 * the post (post_drafts.guidance) so the learning page can measure whether
 * guided posts are edited less. `ctx` is the format's view.
 */
export function draftGuidance(
  ctx: GenerationContext,
  platform: PlatformId,
  brief: VarietyBrief | null,
  hook: string,
  repeat: RepeatCheck | null,
  /** The first draft's repeat check, when the revision pass retold it. */
  firstRepeat: RepeatCheck | null = null
): DraftGuidance {
  const guidance: DraftGuidance = { hookStyleWritten: hookStyleOf(hook) }
  if (brief?.hookStyle) guidance.hookStyle = brief.hookStyle
  if (brief?.avoidStructure) guidance.avoidStructure = brief.avoidStructure.structure
  if (ctx.learning?.enabled) {
    guidance.learnedRules = rulesFor(ctx.learning, 'posts', platform).length
    guidance.learningVersion = ctx.learning.version
  }
  if (repeat?.similarity != null) guidance.closestEarlier = repeat.similarity
  if (firstRepeat?.finding) guidance.repeatCaught = true
  return guidance
}
