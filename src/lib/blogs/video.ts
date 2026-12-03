import { z } from 'zod'
import { BLOG_STYLES, type BlogStyle } from './types'

/**
 * A blog or article written from a video: the user uploads one (or shares a
 * link to it, as Create from media does), the AI watches its frames and reads
 * a transcript of what is said in it, and what it found is kept with the
 * brief. Planning, writing and the checks treat it as the author's own
 * material: the facts, figures and quotes it holds may be stated.
 *
 * The file itself is not kept: once read, only this is. Pure: the form and
 * the server share these rules.
 */

/** Caps on what a video reference may hold (the browser sends it back). */
export const BLOG_VIDEO_LIMITS = {
  fileName: 200,
  suggestedTopic: 300,
  summary: 1200,
  speakers: 300,
  points: 12,
  point: 300,
  pointDetail: 800,
  quotes: 10,
  quote: 400,
  screenText: 12,
  screenTextItem: 200,
  /** About an hour of speech. */
  transcript: 60_000,
  notes: 1500
} as const

/** Longest video read for a blog, in seconds: an hour. */
export const BLOG_VIDEO_MAX_SECONDS = 60 * 60

/** Where a point comes from: what is said, what is shown, or both. */
export const VIDEO_POINT_BASES = ['speech', 'screen', 'both'] as const
export type VideoPointBasis = (typeof VIDEO_POINT_BASES)[number]

export type BlogVideoReference = {
  fileName: string
  durationSeconds: number | null
  /** What the piece could be about, from the video: fills an empty topic. */
  suggestedTopic: string
  /** The writing style that suits the video, as the AI judged it. */
  suggestedStyle: BlogStyle | null
  /** What the video is about and what it argues or shows, in a few sentences. */
  summary: string
  /** Who speaks or appears, only as the video names them; '' when it does not. */
  speakers: string
  /** The substance, point by point, each with its detail. */
  points: Array<{ point: string; detail: string; basis: VideoPointBasis }>
  /** Sentences said in the video, word for word (checked against the transcript). */
  quotes: string[]
  /** Captions and on-screen text worth knowing. */
  screenText: string[]
  /** What is said in it, as transcribed; '' when it has no speech or none was read. */
  transcript: string
  /** Why there is no transcript, for the form to say: no sound, not set up, failed. */
  transcriptNote: string
  /** What the user said about the video when it was read. */
  notes: string
}

const L = BLOG_VIDEO_LIMITS
const clean = (max: number) =>
  z
    .string()
    .default('')
    .transform(value => value.replace(/\s+/g, ' ').trim().slice(0, max))
const keepText = (max: number) =>
  z
    .string()
    .default('')
    .transform(value => value.trim().slice(0, max))

/**
 * A video reference as the browser sends it back with the New blog form:
 * every field bounded and cleaned, nothing trusted beyond its shape. It is
 * the user's own material for their own blog, like the case details.
 */
export const BlogVideoReferenceSchema = z.object({
  fileName: clean(L.fileName),
  durationSeconds: z
    .number()
    .nonnegative()
    .max(24 * 60 * 60)
    .nullable()
    .default(null),
  suggestedTopic: clean(L.suggestedTopic),
  suggestedStyle: z.enum(BLOG_STYLES).nullable().catch(null).default(null),
  summary: keepText(L.summary),
  speakers: clean(L.speakers),
  points: z
    .array(
      z.object({
        point: clean(L.point),
        detail: keepText(L.pointDetail),
        basis: z.enum(VIDEO_POINT_BASES).catch('both')
      })
    )
    .default([])
    .transform(points => points.filter(p => p.point).slice(0, L.points)),
  quotes: z
    .array(clean(L.quote))
    .default([])
    .transform(list => list.filter(Boolean).slice(0, L.quotes)),
  screenText: z
    .array(clean(L.screenTextItem))
    .default([])
    .transform(list => list.filter(Boolean).slice(0, L.screenText)),
  transcript: keepText(L.transcript),
  transcriptNote: clean(300),
  notes: keepText(L.notes)
})

/** True when a reference carries anything to write from. */
export const hasVideoMaterial = (video: BlogVideoReference | null | undefined) =>
  Boolean(
    video &&
      (video.summary || video.points.length > 0 || video.transcript.trim())
  )

/** "4:05" or "1:02:09". */
export function videoClock(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds))
    return ''
  const total = Math.round(seconds)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = String(total % 60).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`
}

/**
 * The video's material as one text, for the checks that accept what the
 * author gave (a figure or quote from the video is not invented).
 */
export function videoAuthorText(
  video: BlogVideoReference | null | undefined
): string {
  if (!video) return ''
  return [
    video.summary,
    video.speakers,
    ...video.points.map(p => `${p.point}. ${p.detail}`),
    ...video.quotes,
    ...video.screenText,
    video.transcript,
    video.notes
  ]
    .filter(Boolean)
    .join('\n')
}
