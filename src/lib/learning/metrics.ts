import { HOOK_STYLE_LABELS, hookStyleCounts, hookVariety, type HookStyle } from '@/lib/diversity/hook-style'
import { recurringPhrases, sameOpening, type RecurringPhrase } from '@/lib/diversity/phrases'
import { POST_REPEAT_SIMILARITY } from '@/lib/diversity/post-repeats'
import { dominantStructure, POST_STRUCTURE_LABELS } from '@/lib/diversity/structure'
import { changeRatio } from './edit-features'
import type { DraftGuidance } from './types'

/**
 * Whether learning and variety are working, measured from what the reviewer
 * did with the posts, not from what the model says about them: how often a
 * post is approved, approved untouched, edited and by how much, or sent back
 * with a rewrite request, for posts written with learned preferences and
 * without. And how varied the recent posts are: their opening styles,
 * openings used twice, wording reused, one shape taking over, and how close
 * each new post came to an earlier one. Pure, so it is tested without a
 * database (store.ts loads the rows).
 */

/** A post as measured: its text as written and as it stands, and its fate. */
export interface MeasuredPost {
  ideaId: string | null
  hook: string
  body: string
  originalHook: string
  originalBody: string
  status: string
  approved: boolean
  guidance: DraftGuidance | null
  /** Rewrites the reviewer asked for in words. */
  rewriteRequests: number
}

export interface OutcomeGroup {
  key: 'guided' | 'unguided'
  /** Posts approved or rejected. */
  reviewed: number
  approved: number
  rejected: number
  /** Approved with no change to the text the model wrote. */
  approvedAsWritten: number
  /** How much of an approved post the reviewer changed, on average, 0 to 1. */
  meanEdit: number | null
  /** Posts sent back with a rewrite request in words. */
  rewritten: number
}

export interface LearningMetrics {
  posts: number
  groups: OutcomeGroup[]
  variety: {
    /** Posts measured, newest first. */
    measured: number
    /** How evenly the openings spread over the styles, 0 (one style) to 1. */
    hookVariety: number | null
    topStyle: { style: HookStyle; label: string; count: number } | null
    /** Posts opening with the same words as an earlier post measured. */
    repeatedOpenings: number
    phrases: RecurringPhrase[]
    /** A shape most recent posts share, when one has taken over. */
    dominantShape: { label: string; count: number; of: number } | null
    /**
     * New posts whose closeness to earlier posts was measured when written:
     * how alike on average, how many first drafts repeated an earlier post
     * and were retold, and how many still went out close to one.
     */
    closeness: { measured: number; mean: number | null; caught: number; stillClose: number }
  }
}

/** Posts the variety measures read. */
export const VARIETY_WINDOW = 20

const textOf = (hook: string, body: string) => `${hook.trim()}\n\n${body.trim()}`.trim()

function outcomeGroup(key: OutcomeGroup['key'], posts: MeasuredPost[]): OutcomeGroup {
  const approved = posts.filter(p => p.approved)
  const rejected = posts.filter(p => !p.approved && p.status === 'rejected')
  const edits = approved.map(p =>
    changeRatio(textOf(p.originalHook, p.originalBody), textOf(p.hook, p.body))
  )
  return {
    key,
    reviewed: approved.length + rejected.length,
    approved: approved.length,
    rejected: rejected.length,
    approvedAsWritten: edits.filter(e => e === 0).length,
    meanEdit: edits.length > 0 ? edits.reduce((a, b) => a + b, 0) / edits.length : null,
    rewritten: posts.filter(p => p.rewriteRequests > 0).length
  }
}

/**
 * The measures, from the identity's posts newest first. A post is "guided"
 * when its prompt carried at least one learned preference.
 */
export function learningMetrics(
  posts: MeasuredPost[],
  options: { exclude?: string } = {}
): LearningMetrics {
  const guided = posts.filter(p => (p.guidance?.learnedRules ?? 0) > 0)
  const unguided = posts.filter(p => (p.guidance?.learnedRules ?? 0) === 0)

  const recent = posts.filter(p => p.hook.trim()).slice(0, VARIETY_WINDOW)
  const hooks = recent.map(p => p.hook)
  const [top] = hookStyleCounts(hooks)
  // Openings shared with an earlier post of another idea (an idea's own
  // versions for other platforms are one piece).
  const repeatedOpenings = recent.filter((p, i) =>
    recent
      .slice(i + 1)
      .some(e => (!p.ideaId || p.ideaId !== e.ideaId) && sameOpening(p.hook, e.hook))
  ).length
  const phrases = recurringPhrases(
    recent.map((p, i) => ({ group: p.ideaId || `post-${i}`, text: textOf(p.hook, p.body) })),
    { exclude: options.exclude, minGroups: 3, minShare: 0.2, max: 5 }
  )
  const shape = dominantStructure(recent.map(p => p.body))
  const closeness = posts
    .map(p => p.guidance?.closestEarlier)
    .filter((c): c is number => typeof c === 'number')

  return {
    posts: posts.length,
    groups: [outcomeGroup('guided', guided), outcomeGroup('unguided', unguided)],
    variety: {
      measured: recent.length,
      hookVariety: recent.length >= 3 ? hookVariety(hooks) : null,
      topStyle: top ? { style: top.style, label: HOOK_STYLE_LABELS[top.style], count: top.count } : null,
      repeatedOpenings,
      phrases,
      dominantShape: shape
        ? { label: POST_STRUCTURE_LABELS[shape.structure], count: shape.count, of: shape.of }
        : null,
      closeness: {
        measured: closeness.length,
        mean: closeness.length > 0 ? closeness.reduce((a, b) => a + b, 0) / closeness.length : null,
        caught: posts.filter(p => p.guidance?.repeatCaught).length,
        stillClose: closeness.filter(c => c >= POST_REPEAT_SIMILARITY).length
      }
    }
  }
}
