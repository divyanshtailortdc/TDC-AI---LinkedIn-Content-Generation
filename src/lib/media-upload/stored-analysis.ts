import {
  StoredMediaAnalysisSchema,
  type MediaAnalysis
} from '~/lib/ai/skills/media-post/schema'
import { UPLOAD_NOTES_MAX_CHARS, uploadedMediaOf } from './rules'

/**
 * What a post made from uploaded media keeps of how its media was understood
 * (in payload.upload, beside its kind, file name and summary): the AI's
 * analysis of it and the author's notes, so Regenerate can write its hook,
 * body or whole text again without looking at the media again. Pure.
 */

/** Longest analysis kept with a post, as JSON: a few kilobytes is usual. */
const STORED_ANALYSIS_MAX_CHARS = 20_000

/**
 * An analysis kept before its features were ranked, grouped and tied to
 * frames (2026-11-27), in today's shape: an important feature becomes a
 * supporting one in a group of its own, its frames unknown. One kept before
 * features were listed at all has none. One kept before the business layer
 * (2026-12-11: each feature's value, the industry, the stakes, the impact)
 * has those empty, and Regenerate writes from the rest.
 */
function upgraded(value: unknown): unknown {
  if (!value || typeof value !== 'object') return value
  const message = (value as { message?: unknown }).message
  if (!message || typeof message !== 'object') return value
  const features = (message as { features?: unknown }).features
  return {
    // Kept before what is said was transcribed (2026-12-11): nothing heard.
    spoken: { intent: '', ideas: [], takeaways: [] },
    ...value,
    message: {
      industry: '',
      stakes: '',
      impact: [],
      // Kept before the style was picked from the content (2026-12-11):
      // written as its posts were then.
      postStyle:
        (value as { fromReference?: unknown }).fromReference === true
          ? 'insight'
          : 'story',
      ...message,
      features: Array.isArray(features)
        ? features.map(f =>
            f && typeof f === 'object'
              ? {
                  frames: [],
                  group: typeof f.name === 'string' ? f.name : '',
                  priority: f.important === true ? 'supporting' : 'minor',
                  value: '',
                  ...f
                }
              : f
          )
        : []
    }
  }
}

/** An analysis as sent back by the browser or read from a post; null when it is not one. */
export function parseMediaAnalysis(value: unknown): MediaAnalysis | null {
  const parsed = StoredMediaAnalysisSchema.safeParse(upgraded(value))
  if (!parsed.success) return null
  return JSON.stringify(parsed.data).length <= STORED_ANALYSIS_MAX_CHARS
    ? parsed.data
    : null
}

/**
 * For a post saved before its analysis was kept (or one whose analysis no
 * longer reads): all that is known of the media is its one-line summary,
 * and the post's own text.
 */
export function analysisFromSummary(summary: string): MediaAnalysis {
  return {
    summary: summary.trim() || 'Not recorded.',
    details: [],
    visibleText: [],
    mood: '',
    uncertain: [],
    spoken: { intent: '', ideas: [], takeaways: [] },
    message: {
      kind: 'other',
      subject: '',
      problem: '',
      audience: '',
      industry: '',
      stakes: '',
      value: '',
      features: [],
      impact: [],
      scaffolding: [],
      postStyle: 'story'
    }
  }
}

/**
 * The payload.upload fields kept for Regenerate, as stored. `goalId` is the
 * goal picked for the posts, null for "No specific goal"; left out when not
 * given, so the post is rewritten as one saved before goals could be picked.
 */
export function storedAnalysisFields(input: {
  analysis: MediaAnalysis | null
  notes: string
  goalId?: string | null
}): { analysis?: MediaAnalysis; notes?: string; goalId?: string | null } {
  const notes = input.notes.trim().slice(0, UPLOAD_NOTES_MAX_CHARS)
  return {
    ...(input.analysis ? { analysis: input.analysis } : {}),
    ...(notes ? { notes } : {}),
    ...(input.goalId !== undefined ? { goalId: input.goalId } : {})
  }
}

/**
 * The media a saved post was made from, as Regenerate writes from it; null
 * for a post not made from uploaded media.
 */
export function storedUploadOf(
  payload: Record<string, unknown> | null | undefined
): {
  kind: 'image' | 'video'
  analysis: MediaAnalysis
  notes: string
  /**
   * The goal picked for it (null: none); undefined for a post saved before
   * the goal could be picked (see ./goal).
   */
  goalId: string | null | undefined
  /** False when only the summary was kept (analysisFromSummary). */
  analysed: boolean
} | null {
  const upload = uploadedMediaOf(payload)
  if (!upload) return null
  const raw = payload?.upload as Record<string, unknown>
  const analysis = parseMediaAnalysis(raw.analysis)
  const notes =
    typeof raw.notes === 'string'
      ? raw.notes.slice(0, UPLOAD_NOTES_MAX_CHARS)
      : ''
  return {
    kind: upload.kind,
    analysis: analysis ?? analysisFromSummary(upload.summary),
    notes,
    goalId:
      typeof raw.goalId === 'string' && raw.goalId
        ? raw.goalId
        : raw.goalId === null
          ? null
          : undefined,
    analysed: analysis !== null
  }
}
