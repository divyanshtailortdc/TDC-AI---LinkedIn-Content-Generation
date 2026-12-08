import { relativeLuminance } from '@/lib/brand/theme'
import type { PlatformId } from '@/lib/platforms'

/**
 * A short video edited from the user's own clips and photos (Create from
 * media → Short video): which moments of which files, in what order, with
 * what words on screen, joined how, in what shape, over what music.
 *
 * The plan is the whole edit. It is stored as the video row's `prompt`
 * (post_videos, provider `editor`), rendered with ffmpeg alone (./render.ts),
 * previewed in the browser from the same data (the editor), and changed by
 * editing it and rendering again. Nothing here calls a model.
 *
 * Pure data and checks: imported by the browser, the server and scripts.
 */

export const EDIT_PLAN_VERSION = 1

/** The shapes a short video is made in. */
export const EDIT_ASPECTS = ['9:16', '1:1', '16:9'] as const
export type EditAspect = (typeof EDIT_ASPECTS)[number]

export const ASPECT_SIZE: Record<
  EditAspect,
  { width: number; height: number }
> = {
  '9:16': { width: 1080, height: 1920 },
  '1:1': { width: 1080, height: 1080 },
  '16:9': { width: 1920, height: 1080 }
}

export const ASPECT_LABEL: Record<EditAspect, string> = {
  '9:16': 'Vertical 9:16',
  '1:1': 'Square 1:1',
  '16:9': 'Wide 16:9'
}

/**
 * The shapes each platform takes for a video from here, the first its best.
 * Reels and Shorts are vertical (a Short may be square); the feeds take any.
 */
export const PLATFORM_ASPECTS: Partial<
  Record<PlatformId, readonly EditAspect[]>
> = {
  instagram: ['9:16'],
  facebook: ['9:16'],
  youtube: ['9:16', '1:1'],
  threads: ['9:16', '1:1', '16:9'],
  linkedin: ['1:1', '9:16', '16:9'],
  x: ['16:9', '1:1', '9:16']
}

export const aspectsFor = (platform: PlatformId): readonly EditAspect[] =>
  PLATFORM_ASPECTS[platform] ?? EDIT_ASPECTS

export const defaultAspectFor = (platform: PlatformId): EditAspect =>
  aspectsFor(platform)[0]!

/**
 * How a clip of another shape fills the frame. 'fill' crops it to the
 * frame; 'fit' shows it whole over a blurred copy of itself; 'zoom' (for a
 * clip wider than the frame: a screen recording in a Reel) shows it big
 * across the frame's safe middle, its sides cropped at the moment's focus,
 * with the words in a band above it (zoomBand).
 */
export const FIT_MODES = ['fill', 'zoom', 'fit'] as const
export type FitMode = (typeof FIT_MODES)[number]
export const FIT_LABEL: Record<FitMode, string> = {
  fill: 'Fill (crop)',
  zoom: 'Zoom (big, words above)',
  fit: 'Fit (whole, blurred edges)'
}

/** How one moment goes into the next. */
export const EDIT_TRANSITIONS = [
  'cut',
  'fade',
  'slide',
  'zoom',
  'wipe'
] as const
export type EditTransition = (typeof EDIT_TRANSITIONS)[number]
export const TRANSITION_LABEL: Record<EditTransition, string> = {
  cut: 'Cut',
  fade: 'Fade',
  slide: 'Slide',
  zoom: 'Zoom',
  wipe: 'Wipe'
}
/**
 * ffmpeg's xfade transition for each (./render.ts); a cut has none. A zoom
 * is a fade with the incoming moment zooming in from ZOOM_IN_FROM (cutClip),
 * as the preview plays it: xfade's own zoomin dives into the middle pixel.
 */
export const XFADE_OF: Record<Exclude<EditTransition, 'cut'>, string> = {
  fade: 'fade',
  slide: 'slideleft',
  zoom: 'fade',
  wipe: 'wipeleft'
}
/** How long a transition takes, in seconds. */
export const TRANSITION_SECONDS = 0.4
/** How large a moment coming in with a zoom starts. */
export const ZOOM_IN_FROM = 1.25
/** The transitions a new plan cycles through, as an editor would vary them. */
export const DEFAULT_TRANSITIONS: readonly EditTransition[] = [
  'fade',
  'slide',
  'fade',
  'zoom'
]

/** How the words on screen look. */
export const CAPTION_STYLES = ['pill', 'bold'] as const
export type CaptionStyle = (typeof CAPTION_STYLES)[number]
export const CAPTION_STYLE_LABEL: Record<CaptionStyle, string> = {
  pill: 'Label',
  bold: 'Big words'
}

/** Words on screen for one moment, at most. */
export const CAPTION_MAX_CHARS = 90

/** A moment's length: shorter is a flash, longer drags in a short video. */
export const SEGMENT_MIN_SECONDS = 0.8
export const SEGMENT_MAX_SECONDS = 15
/** A photo's default time on screen. */
export const PHOTO_SECONDS = 3
export const MAX_SEGMENTS = 20
/**
 * The longest short video made here: Facebook Reels take 90 seconds, and a
 * longer one is no longer short (and takes long to render).
 */
export const MAX_TOTAL_SECONDS = 90
/** What a new plan aims for. */
export const TARGET_SECONDS = 25

export interface EditSource {
  /** Stable within the plan: "s1", "s2"… */
  id: string
  kind: 'image' | 'video'
  /**
   * Where the file is. Set by the server only (an upload, or the post's own
   * copy in storage); the browser's copy is never trusted.
   */
  ref: string
  /**
   * The upload it came from, the same for every post made from it, so two
   * posts with the same edit render once (./edited-video.ts).
   */
  origin: string
  fileName: string | null
  width: number | null
  height: number | null
  /** A video's length; null for a photo. */
  durationSeconds: number | null
  hasAudio: boolean
}

export interface EditSegment {
  id: string
  sourceId: string
  /** Seconds into a video; 0 for a photo. */
  start: number
  /** Where it stops in a video; for a photo, how long it shows. */
  end: number
  /** Words on screen while it plays; '' for none. */
  caption: string
  /** Into this moment from the one before; the first has none. */
  transition: EditTransition
  /** Which part of a clip of another shape stays in the frame, 0 to 1 across. */
  focusX: number
}

/** Music fades in over the video's first moment of this, out over its last of the other. */
export const MUSIC_FADE_IN_S = 0.4
export const MUSIC_FADE_OUT_S = 1.5

/** The user's own track: set by the server, like a source's ref and origin. */
export interface CustomMusic {
  ref: string
  origin: string
  name: string | null
}

export interface EditMusic {
  /** A track from the library (./music.ts), or null. */
  trackId: string | null
  /** The user's own track, used instead of a library one; null for none. */
  custom: CustomMusic | null
  /** 0 to 1. */
  volume: number
}

export interface EditPlan {
  version: typeof EDIT_PLAN_VERSION
  aspect: EditAspect
  fit: FitMode
  captionStyle: CaptionStyle
  sources: EditSource[]
  segments: EditSegment[]
  music: EditMusic
  /** Keep the clips' own sound (music, if any, is lowered under it). */
  originalAudio: boolean
}

export const segmentSeconds = (s: Pick<EditSegment, 'start' | 'end'>) =>
  Math.max(0, s.end - s.start)

/** How long the plan's video runs: its moments, less the transitions' overlap. */
export function planSeconds(plan: Pick<EditPlan, 'segments'>): number {
  const total = plan.segments.reduce((sum, s) => sum + segmentSeconds(s), 0)
  const overlaps = plan.segments
    .slice(1)
    .filter(s => s.transition !== 'cut').length
  return Math.max(0, total - overlaps * TRANSITION_SECONDS)
}

const round = (n: number) => Math.round(n * 100) / 100
const clamp = (n: number, min: number, max: number) =>
  Math.min(max, Math.max(min, n))
const finite = (n: unknown, fallback: number) =>
  typeof n === 'number' && Number.isFinite(n) ? n : fallback
const oneOf = <T extends string>(
  values: readonly T[],
  value: unknown,
  fallback: T
): T => (values.includes(value as T) ? (value as T) : fallback)

/** Caption text as it goes on screen: one line of plain words. */
export const cleanCaption = (text: unknown): string =>
  typeof text === 'string'
    ? text
        .replace(/[\u0000-\u001f\u007f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, CAPTION_MAX_CHARS)
    : ''

/**
 * One moment, held to its source: inside a video, at least the shortest
 * moment long; a photo shown for a sensible time. Null when it cannot be
 * played (its source is gone, or a video too short to take one from).
 */
export function cleanSegment(
  raw: Partial<EditSegment> & { sourceId?: unknown },
  source: EditSource | undefined,
  index: number
): EditSegment | null {
  if (!source) return null
  const id =
    typeof raw.id === 'string' && /^[\w-]{1,40}$/.test(raw.id)
      ? raw.id
      : `m${index + 1}`
  let start: number
  let end: number
  if (source.kind === 'image') {
    start = 0
    end = clamp(
      finite(raw.end, PHOTO_SECONDS) - finite(raw.start, 0),
      SEGMENT_MIN_SECONDS,
      SEGMENT_MAX_SECONDS
    )
  } else {
    const duration = source.durationSeconds ?? 0
    if (duration < SEGMENT_MIN_SECONDS) return null
    start = clamp(finite(raw.start, 0), 0, duration - SEGMENT_MIN_SECONDS)
    end = clamp(
      finite(raw.end, start + 3),
      start + SEGMENT_MIN_SECONDS,
      duration
    )
    end = Math.min(end, start + SEGMENT_MAX_SECONDS)
  }
  return {
    id,
    sourceId: source.id,
    start: round(start),
    end: round(end),
    caption: cleanCaption(raw.caption),
    transition: oneOf(EDIT_TRANSITIONS, raw.transition, 'fade'),
    focusX: round(clamp(finite(raw.focusX, 0.5), 0, 1))
  }
}

/**
 * The edit as the browser sends it, held to the sources the server knows
 * (`sources`, with their refs): every value in range, every moment on a
 * source that exists, ids unique, at most MAX_SEGMENTS moments and
 * MAX_TOTAL_SECONDS in all (the last moments are cut to fit). Music keeps
 * only a library track or the custom track the server already holds.
 */
export function cleanPlan(
  raw: unknown,
  sources: readonly EditSource[],
  known: { customMusic?: CustomMusic | null } = {}
): EditPlan {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Partial<
    Omit<EditPlan, 'music'>
  > & { music?: Partial<EditMusic> }
  const byId = new Map(sources.map(s => [s.id, s]))
  const seen = new Set<string>()
  const segments: EditSegment[] = []
  const rawSegments = Array.isArray(input.segments) ? input.segments : []
  let total = 0
  for (const [i, rawSegment] of rawSegments.entries()) {
    if (segments.length >= MAX_SEGMENTS) break
    const segment = cleanSegment(
      rawSegment ?? {},
      byId.get(String(rawSegment?.sourceId ?? '')),
      i
    )
    if (!segment) continue
    if (seen.has(segment.id)) segment.id = `m${i + 1}-${segments.length}`
    seen.add(segment.id)
    if (segments.length === 0) segment.transition = 'cut'
    // Cut to fit the longest video, measured as planSeconds does (a
    // transition overlaps the moment before it); a moment left too short is
    // dropped. The editor refuses longer edits (planProblem), so this only
    // trims what a hand-made request sends.
    const overlap =
      segments.length > 0 && segment.transition !== 'cut'
        ? TRANSITION_SECONDS
        : 0
    const room = MAX_TOTAL_SECONDS - total + overlap
    if (room < SEGMENT_MIN_SECONDS) break
    if (segmentSeconds(segment) > room)
      segment.end = round(segment.start + room)
    total += segmentSeconds(segment) - overlap
    segments.push(segment)
  }
  const music = input.music ?? {}
  const custom = known.customMusic ?? null
  const wantsCustom = Boolean(music.custom) && custom !== null
  return {
    version: EDIT_PLAN_VERSION,
    aspect: oneOf(EDIT_ASPECTS, input.aspect, '9:16'),
    fit: oneOf(FIT_MODES, input.fit, 'fill'),
    captionStyle: oneOf(CAPTION_STYLES, input.captionStyle, 'pill'),
    sources: [...sources],
    segments,
    music: {
      trackId:
        !wantsCustom &&
        typeof music.trackId === 'string' &&
        /^[a-z0-9-]{1,40}$/.test(music.trackId)
          ? music.trackId
          : null,
      custom: wantsCustom ? { ...custom! } : null,
      volume: round(clamp(finite(music.volume, 0.5), 0, 1))
    },
    originalAudio: input.originalAudio !== false
  }
}

/** The plan stored on a video row, or null for any other prompt. */
export function parseEditPlan(
  prompt: string | null | undefined
): EditPlan | null {
  if (!prompt) return null
  try {
    const value = JSON.parse(prompt) as Partial<EditPlan>
    if (value?.version !== EDIT_PLAN_VERSION || !Array.isArray(value.sources)) {
      return null
    }
    return cleanPlan(value, value.sources as EditSource[], {
      customMusic: value.music?.custom ?? null
    })
  } catch {
    return null
  }
}

/** Why a plan cannot be rendered, or null when it can. */
export function planProblem(plan: EditPlan): string | null {
  if (plan.segments.length === 0) return 'Add at least one moment to the video.'
  if (planSeconds(plan) < 1)
    return 'The video is too short. Make a moment longer.'
  // Longer would be cut on the server (cleanPlan): say so here instead.
  if (planSeconds(plan) > MAX_TOTAL_SECONDS + 0.05)
    return `The video is over ${MAX_TOTAL_SECONDS} seconds. Shorten or remove a moment.`
  return null
}

/**
 * Where words sit in each shape, as shares of the frame (the renderer and
 * the browser's preview both read this). Reels and Shorts lay buttons and
 * their caption over the top 14% and bottom 24% of a vertical video, so
 * words stay clear of them there.
 */
export const CAPTION_LAYOUT: Record<
  EditAspect,
  {
    bottom: number
    maxWidth: number
    fontSize: number
    boldTop: number
    safeTop: number
    safeBottom: number
  }
> = {
  // Shares of the height (bottom, boldTop, safeTop, safeBottom) and the width (maxWidth, fontSize).
  '9:16': {
    bottom: 0.27,
    maxWidth: 0.84,
    fontSize: 0.058,
    boldTop: 0.38,
    safeTop: 0.14,
    safeBottom: 0.24
  },
  '1:1': {
    bottom: 0.08,
    maxWidth: 0.84,
    fontSize: 0.052,
    boldTop: 0.36,
    safeTop: 0.04,
    safeBottom: 0.04
  },
  '16:9': {
    bottom: 0.08,
    maxWidth: 0.72,
    fontSize: 0.034,
    boldTop: 0.36,
    safeTop: 0.05,
    safeBottom: 0.05
  }
}

/** The band 'zoom' keeps over the clip for its words: two lines of a label. */
const ZOOM_CAPTION_BAND = 0.11

/**
 * Where 'zoom' lays a clip, as shares of the frame's height from the top:
 * below the words' band, above the buttons Reels and Shorts lay over the
 * bottom, across the whole width (its sides cropped at the moment's
 * focus). Null when the clip is not wider than that stretch (it is then
 * shown as 'fit' shows it) or its size is unknown.
 */
export function zoomBand(
  aspect: EditAspect,
  source: Pick<EditSource, 'width' | 'height'> | undefined
): { top: number; bottom: number } | null {
  if (!source?.width || !source.height) return null
  const layout = CAPTION_LAYOUT[aspect]
  const { width, height } = ASPECT_SIZE[aspect]
  const top = layout.safeTop + ZOOM_CAPTION_BAND + CAPTION_GAP
  const bottom = 1 - layout.safeBottom
  // At the band's height, the clip must be wider than the frame to fill it.
  const clipWidth = ((bottom - top) * height * source.width) / source.height
  return clipWidth > width ? { top, bottom } : null
}

/**
 * How much of a file 'fill' cuts away in this shape, 0 (none) to 1: a wide
 * clip in a tall frame keeps only its middle third, and words or a screen
 * at its sides are lost. Null when the file's size is unknown.
 */
export function fillCrop(
  source: Pick<EditSource, 'width' | 'height'>,
  aspect: EditAspect
): number | null {
  if (!source.width || !source.height) return null
  const { width, height } = ASPECT_SIZE[aspect]
  const file = source.width / source.height
  const frame = width / height
  return 1 - Math.min(file, frame) / Math.max(file, frame)
}

/** Past this, 'fill' cuts away too much (a 3:4 photo in 9:16 loses 25%, 16:9 loses 68%). */
export const FILL_CROP_LIMIT = 0.4

/**
 * How a new plan fills the frame: 'zoom' when most of its time comes from
 * files that 'fill' would cut too much of (a wide screen recording in a
 * Reel: 'fill' keeps its middle third, enlarged and soft), else 'fill'.
 */
export function defaultFit(
  sources: readonly EditSource[],
  segments: ReadonlyArray<Pick<EditSegment, 'sourceId' | 'start' | 'end'>>,
  aspect: EditAspect
): FitMode {
  const byId = new Map(sources.map(s => [s.id, s]))
  let total = 0
  let cut = 0
  for (const segment of segments) {
    const source = byId.get(segment.sourceId)
    if (!source) continue
    const seconds = segmentSeconds(segment)
    total += seconds
    if ((fillCrop(source, aspect) ?? 0) > FILL_CROP_LIMIT) cut += seconds
  }
  return total > 0 && cut / total >= 0.5 ? 'zoom' : 'fill'
}

/**
 * The edit with the frame filled as a new plan would (defaultFit): the same
 * moments, words and music. Only 'fill' changes, to 'zoom' when it crops
 * most of the video too much; 'zoom' and 'fit' are the user's choice and
 * kept. Used by Regenerate (plans made before defaultFit), and for a post
 * made in a shape other than the one the user previewed the edit in.
 */
export function regeneratedPlan(plan: EditPlan): EditPlan {
  if (plan.fit !== 'fill') return plan
  return { ...plan, fit: defaultFit(plan.sources, plan.segments, plan.aspect) }
}

/**
 * How the words on screen are set, in shares of their font size (the font
 * size itself is CAPTION_LAYOUT's, times `bold` for big words). The
 * renderer (./captions.tsx) and the preview both set them so.
 */
export const CAPTION_TYPE = {
  bold: 1.45,
  pillLineHeight: 1.22,
  boldLineHeight: 1.08,
  pillPadY: 0.42,
  pillPadX: 0.7,
  pillRadius: 0.5
} as const

/**
 * The stretch of the frame a moment's words are laid in, as shares of its
 * height from the top, where in it they sit, and how large (1 as
 * CAPTION_LAYOUT says; less when they had to shrink to fit). The renderer
 * and the preview both read it.
 */
export interface CaptionBox {
  top: number
  bottom: number
  align: 'start' | 'center' | 'end'
  scale: number
}

/** Below this, the band over a fitted clip is too thin for words. */
const CAPTION_BAND_MIN = 0.1
/** Between the words and the clip under them. */
const CAPTION_GAP = 0.015
/** The smallest words shrink to before they leave a band for their usual place. */
const CAPTION_SCALES = [1, 0.9, 0.8, 0.7, 0.62] as const

/**
 * About how tall a caption stands, as a share of the frame's height:
 * wrapped word by word at a wide bold letter's width, so a little more than
 * most typefaces take, never much less.
 */
export function captionHeight(
  text: string,
  aspect: EditAspect,
  style: CaptionStyle,
  scale = 1
): number {
  const { width, height } = ASPECT_SIZE[aspect]
  const layout = CAPTION_LAYOUT[aspect]
  const font =
    width * layout.fontSize * (style === 'bold' ? CAPTION_TYPE.bold : 1) * scale
  const pill = style === 'pill'
  const room = width * layout.maxWidth - (pill ? font * CAPTION_TYPE.pillPadX * 2 : 0)
  const letter = font * 0.58
  const space = font * 0.28
  let lines = 1
  let used = 0
  for (const word of text.split(' ').filter(Boolean)) {
    const w = word.length * letter
    if (used > 0 && used + space + w > room) {
      lines++
      used = w
    } else used += (used > 0 ? space : 0) + w
  }
  const lineHeight = pill
    ? CAPTION_TYPE.pillLineHeight
    : CAPTION_TYPE.boldLineHeight
  const padding = pill ? font * CAPTION_TYPE.pillPadY * 2 : 0
  return (lines * font * lineHeight + padding) / height
}

/**
 * Where one moment's words go. A clip fitted or zoomed into a taller frame
 * leaves a blurred band over it: the words go in that band, clear of the
 * clip and of any words it holds itself, smaller when they need to be to
 * fit it; words too long for it even then go where they usually do.
 * Otherwise as CAPTION_LAYOUT says: a label low in the frame, big words a
 * little above the middle.
 */
export function captionBox(
  plan: Pick<EditPlan, 'aspect' | 'fit' | 'captionStyle'>,
  source: Pick<EditSource, 'width' | 'height'> | undefined,
  text = ''
): CaptionBox {
  const layout = CAPTION_LAYOUT[plan.aspect]
  const usual: CaptionBox =
    plan.captionStyle === 'bold'
      ? { top: layout.boldTop, bottom: 1, align: 'start', scale: 1 }
      : { top: 0, bottom: 1 - layout.bottom, align: 'end', scale: 1 }
  if (plan.fit === 'fill' || !source?.width || !source.height) return usual
  let band: { top: number; bottom: number } | null = null
  const zoomed = plan.fit === 'zoom' ? zoomBand(plan.aspect, source) : null
  if (zoomed) {
    band = { top: layout.safeTop, bottom: zoomed.top - CAPTION_GAP }
  } else {
    const { width, height } = ASPECT_SIZE[plan.aspect]
    // The fitted clip's height, as a share of the frame's.
    const shown = (width * source.height) / source.width / height
    const clipTop = (1 - shown) / 2
    if (shown < 1 && clipTop - CAPTION_GAP - layout.safeTop >= CAPTION_BAND_MIN)
      band = { top: layout.safeTop, bottom: clipTop - CAPTION_GAP }
  }
  if (!band) return usual
  const room = band.bottom - band.top
  const scale = CAPTION_SCALES.find(
    s => captionHeight(text, plan.aspect, plan.captionStyle, s) <= room
  )
  return scale ? { ...band, align: 'center', scale } : usual
}

/** How long a moment's words take to come and go. */
export const CAPTION_FADE_S = 0.25

/**
 * When a moment's words show, in seconds into its clip: from after the
 * transition into it to before the one out of it, so two moments' words are
 * never on screen together (a transition blends or slides both clips, words
 * and all). A moment too short for that changes words halfway through each
 * transition instead. `outAt` is when they start to fade, null when they
 * stay to the end (a cut or the last moment). The renderer and the preview
 * both time words so.
 */
export function captionTiming(
  seconds: number,
  into: boolean,
  out: boolean
): { inAt: number; outAt: number | null } {
  let inAt = into ? TRANSITION_SECONDS : 0.1
  let outEnd = out ? seconds - TRANSITION_SECONDS : seconds
  if (outEnd - inAt < CAPTION_FADE_S * 2 + 0.3) {
    inAt = into ? TRANSITION_SECONDS / 2 : 0
    outEnd = out ? seconds - TRANSITION_SECONDS / 2 : seconds
  }
  return {
    inAt,
    outAt: out ? Math.max(inAt, outEnd - CAPTION_FADE_S) : null
  }
}

/** The words on screen's colours: a label's box and its words, and big words' highlight. */
export interface CaptionColors {
  box: string
  ink: string
  accent: string
}

/** The caption colours from the brand's: readable whatever they are. */
export function captionColors(brand: {
  primaryColor: string | null
  accentColor: string | null
}): CaptionColors {
  const box = brand.primaryColor ?? 'rgba(17,17,17,0.78)'
  const ink =
    brand.primaryColor && relativeLuminance(brand.primaryColor) > 0.45
      ? '#111111'
      : '#ffffff'
  const accent =
    brand.accentColor && relativeLuminance(brand.accentColor) > 0.25
      ? brand.accentColor
      : '#ffffff'
  return { box, ink, accent }
}

/** Big words split for their highlight: the last word or two in the accent colour. */
export function splitEmphasis(text: string): [string, string] {
  const words = text.split(' ')
  if (words.length < 3) return [text, '']
  const tail = words.length >= 6 ? 2 : 1
  return [words.slice(0, -tail).join(' '), words.slice(-tail).join(' ')]
}

/** How much larger than the frame 'fill' draws a photo, so it has room to pan. */
export const PHOTO_ZOOM = 1.12
/** How far a photo pans across its moment, as a share of the frame's width. */
export const PHOTO_PAN = 0.06

/**
 * How 'fill' lays a photo in the frame and pans it, as shares of the frame:
 * the photo's size, and where on it the frame's left edge is at the
 * moment's start and end (it moves PHOTO_PAN across, centred on the
 * moment's focus, inside the photo) and its top edge. `direction`
 * alternates moment by moment. The
 * renderer pans so (frameFilter, from the file's own size); the preview from
 * this. Null when the photo's size is unknown.
 */
export function photoPan(
  aspect: EditAspect,
  source: Pick<EditSource, 'width' | 'height'>,
  focusX: number,
  direction: 1 | -1
): { width: number; height: number; from: number; to: number; top: number } | null {
  if (!source.width || !source.height) return null
  const { width: W, height: H } = ASPECT_SIZE[aspect]
  const s = Math.max((PHOTO_ZOOM * W) / source.width, (PHOTO_ZOOM * H) / source.height)
  const extra = s * source.width - W
  const pan = PHOTO_PAN * W
  const centre = clamp(extra * clamp(focusX, 0, 1), pan / 2, extra - pan / 2)
  return {
    width: (s * source.width) / W,
    height: (s * source.height) / H,
    from: (centre - (direction * pan) / 2) / W,
    to: (centre + (direction * pan) / 2) / W,
    top: (s * source.height - H) / 2 / H
  }
}

/** A stable text of the plan for comparing two edits: same text, same video. */
export function planKey(plan: EditPlan): string {
  return JSON.stringify({
    ...plan,
    sources: plan.sources.map(({ ref: _, ...s }) => s),
    music: {
      ...plan.music,
      custom: plan.music.custom ? plan.music.custom.origin : null
    }
  })
}
