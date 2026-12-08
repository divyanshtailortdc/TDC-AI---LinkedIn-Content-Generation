import type { MediaAnalysis } from '~/lib/ai/skills/media-post/schema'
import { trackForMood, type MusicMood } from './music'
import {
  cleanPlan,
  DEFAULT_TRANSITIONS,
  defaultFit,
  PHOTO_SECONDS,
  planSeconds,
  SEGMENT_MAX_SECONDS,
  SEGMENT_MIN_SECONDS,
  TARGET_SECONDS,
  type EditAspect,
  type EditPlan,
  type EditSegment,
  type EditSource
} from './plan'

/**
 * The first edit of a short video, made from what the media analysis
 * already found: the AI's chosen moments (frame numbers, each with its words
 * on screen) when it gave them, else the frames its lead and supporting
 * features were seen in, else every frame shown. Frames are where the
 * inspection paused (on caption cards and the screens a video holds), so a
 * moment is the stretch of the clip around its frame, kept inside the still
 * stretch it sits in when there is one.
 *
 * A clip someone speaks over (a voice-over, a talk) is cut differently
 * (narratedCut): whole phrases, in the order spoken, never twice, with one
 * hook title and no music over the voice, so the edit is a shorter cut of
 * it rather than a remix that clips its words.
 *
 * Pure: no model, no ffmpeg. The user changes all of it in the editor.
 */

/** One frame the model was shown: from which file, at what time. */
export interface ShownFrame {
  sourceId: string
  atSeconds: number
}

/** Where a clip holds still, as the inspection found it. */
export interface SourceHolds {
  sourceId: string
  holds: ReadonlyArray<{ start: number; end: number }>
}

/** A moment the AI picked: a frame, its words on screen, how long. */
export interface ReelMoment {
  frame: number
  caption: string
  seconds: number
  /** Where across the frame its subject is, 0 to 1; the middle when not given. */
  focusX?: number
}

/** Where someone speaks over a clip: its sound's pauses, as the inspection found them. */
export interface SourceSpeech {
  sourceId: string
  pauses: ReadonlyArray<{ start: number; end: number }>
}

const clamp = (n: number, min: number, max: number) =>
  Math.min(max, Math.max(min, n))
const round2 = (n: number) => Math.round(n * 100) / 100

/** A pause this long or more is a place to cut: between phrases, not words. */
const CUT_PAUSE_S = 0.3
/** A narrated moment runs about this long, in whole phrases (one phrase may run longer). */
const NARRATED_MIN_S = 3
const NARRATED_MAX_S = 9
/** A first moment starting this close after a clip's first words starts with them. */
const OPENING_REACH_S = 5
/** A narrated short video runs at most about this long: moments are dropped, never cut short. */
const NARRATED_LONGEST_S = TARGET_SECONDS * 1.4

/** What is said between the pauses long enough to cut at, in order. */
function phrases(
  pauses: ReadonlyArray<{ start: number; end: number }>,
  duration: number
): Array<{ start: number; end: number }> {
  const cuts = pauses
    .filter(p => p.end - p.start >= CUT_PAUSE_S)
    .sort((a, b) => a.start - b.start)
  const spans: Array<{ start: number; end: number }> = []
  let from = 0
  for (const pause of cuts) {
    if (pause.start - from > 0.05) spans.push({ start: from, end: pause.start })
    from = Math.max(from, pause.end)
  }
  if (duration - from > 0.05) spans.push({ start: from, end: duration })
  return spans
}

/**
 * The stretch of a narrated clip to play around `at`: the phrase being said
 * then, with the phrases after it (else before) until about `seconds` long,
 * from pause to pause, so no word is cut. Exported for tests.
 */
export function phraseWindow(
  at: number,
  seconds: number,
  duration: number,
  pauses: ReadonlyArray<{ start: number; end: number }>
): { start: number; end: number } {
  const spans = phrases(pauses, duration)
  if (spans.length === 0) return windowAround(at, seconds, duration)
  let k = spans.findIndex(span => at < span.end)
  if (k < 0) k = spans.length - 1
  const wanted = clamp(seconds, NARRATED_MIN_S, NARRATED_MAX_S)
  let first = k
  let last = k
  while (spans[last]!.end - spans[first]!.start < wanted) {
    if (
      last + 1 < spans.length &&
      spans[last + 1]!.end - spans[first]!.start <= NARRATED_MAX_S
    ) {
      last++
    } else if (
      first > 0 &&
      spans[last]!.end - spans[first - 1]!.start <= NARRATED_MAX_S
    ) {
      first--
    } else break
  }
  // A breath of the pauses around it, so the first and last words are whole.
  const before =
    first > 0
      ? spans[first]!.start - spans[first - 1]!.end
      : spans[first]!.start
  const after =
    last + 1 < spans.length
      ? spans[last + 1]!.start - spans[last]!.end
      : duration - spans[last]!.end
  const start = clamp(spans[first]!.start - Math.min(0.12, before / 2), 0, duration)
  let end = clamp(spans[last]!.end + Math.min(0.2, after / 2), start, duration)
  end = Math.min(end, start + SEGMENT_MAX_SECONDS)
  return { start: round2(start), end: round2(end) }
}

/**
 * A plan made a shorter cut of the narrated clips in it (`speech`): each of
 * their moments re-cut to whole phrases around its middle; a clip's moments
 * played in the order spoken (in the places its moments had), overlaps
 * joined, never twice, the first taken back to the opening words when it
 * starts just after them; cuts between them (a fade would blend two voices);
 * the AI's later moments dropped while it runs over NARRATED_LONGEST_S
 * (never the hook or the last); one hook title on the first moment and no
 * other words over the clip (it says the rest and shows its own); no
 * library music over the voice. A wide clip is shown whole ('fit') unless
 * `ownWords` says it shows no words of its own ('zoom').
 */
export function narratedCut(
  plan: EditPlan,
  speech: readonly SourceSpeech[],
  options: { ownWords?: boolean | null } = {}
): EditPlan {
  const pausesOf = new Map(speech.map(s => [s.sourceId, s.pauses]))
  const sources = new Map(plan.sources.map(s => [s.id, s]))
  const narrated = (s: Pick<EditSegment, 'sourceId'>) =>
    pausesOf.has(s.sourceId) && sources.get(s.sourceId)?.kind === 'video'
  if (!plan.segments.some(narrated)) return plan

  type Ranked = EditSegment & { rank: number }
  const ranked: Ranked[] = plan.segments.map((s, rank) => {
    if (!narrated(s)) return { ...s, rank }
    const duration = sources.get(s.sourceId)?.durationSeconds ?? s.end
    return {
      ...s,
      ...phraseWindow(
        (s.start + s.end) / 2,
        s.end - s.start,
        duration,
        pausesOf.get(s.sourceId)!
      ),
      rank
    }
  })
  const slots: Array<Ranked | null> = [...ranked]
  for (const sourceId of pausesOf.keys()) {
    const places = ranked.flatMap((s, i) =>
      s.sourceId === sourceId && narrated(s) ? [i] : []
    )
    const joined: Ranked[] = []
    for (const s of places
      .map(i => ranked[i]!)
      .sort((a, b) => a.start - b.start)) {
      const prev = joined[joined.length - 1]
      if (prev && s.start < prev.end + 0.05) {
        // The same words twice: one moment, if it stays short.
        if (Math.max(prev.end, s.end) - prev.start <= SEGMENT_MAX_SECONDS) {
          prev.end = Math.max(prev.end, s.end)
          prev.rank = Math.min(prev.rank, s.rank)
        }
        continue
      }
      joined.push({ ...s })
    }
    // The opening says what the clip is about: a first moment that starts
    // just after it starts with it.
    const opening = joined[0]
    const firstPhrase = phrases(
      pausesOf.get(sourceId)!,
      sources.get(sourceId)?.durationSeconds ?? opening?.end ?? 0
    )[0]
    if (
      opening &&
      firstPhrase &&
      opening.start > firstPhrase.start &&
      opening.start - firstPhrase.start <= OPENING_REACH_S &&
      opening.end - firstPhrase.start <= SEGMENT_MAX_SECONDS
    ) {
      opening.start = round2(Math.max(0, firstPhrase.start - 0.12))
    }
    places.forEach((place, j) => {
      slots[place] = joined[j] ?? null
    })
  }
  let segments = slots.filter((s): s is Ranked => s !== null)
  const ranks = segments.map(s => s.rank)
  const hookRank = Math.min(...ranks)
  const lastRank = Math.max(...ranks)
  // Measured as cuts (they become cuts below), not as the transitions they had.
  const length = (list: Ranked[]) =>
    list.reduce((sum, s) => sum + (s.end - s.start), 0)
  while (segments.length > 2 && length(segments) > NARRATED_LONGEST_S) {
    const droppable = segments.filter(
      s => narrated(s) && s.rank !== hookRank && s.rank !== lastRank
    )
    if (droppable.length === 0) break
    const drop = droppable.reduce((a, b) => (b.rank > a.rank ? b : a))
    segments = segments.filter(s => s !== drop)
  }

  const hook =
    [...ranked].sort((a, b) => a.rank - b.rank).find(s => s.caption)?.caption ??
    ''
  const cut: EditSegment[] = segments.map(({ rank: _, ...s }, i) => {
    const prev = segments[i - 1]
    const sameVoice = Boolean(prev && narrated(s) && prev.sourceId === s.sourceId)
    return {
      ...s,
      caption: i === 0 ? hook : narrated(s) ? '' : s.caption,
      transition:
        i === 0 || sameVoice
          ? 'cut'
          : s.transition === 'cut'
            ? 'fade'
            : s.transition
    }
  })
  const wide = defaultFit(plan.sources, cut, plan.aspect) !== 'fill'
  return cleanPlan(
    {
      ...plan,
      fit: !wide ? 'fill' : options.ownWords === false ? 'zoom' : 'fit',
      segments: cut,
      music: { ...plan.music, trackId: null },
      originalAudio: true
    },
    plan.sources,
    { customMusic: plan.music.custom }
  )
}

/**
 * The stretch of a video to play around `at`: about `seconds` long, inside
 * the clip, and inside the still stretch around `at` when that is long
 * enough (a caption card read whole, not cut into).
 */
export function windowAround(
  at: number,
  seconds: number,
  duration: number,
  holds: ReadonlyArray<{ start: number; end: number }> = []
): { start: number; end: number } {
  const length = clamp(
    seconds,
    SEGMENT_MIN_SECONDS,
    Math.max(SEGMENT_MIN_SECONDS, duration)
  )
  const hold = holds.find(h => h.start - 0.05 <= at && at <= h.end + 0.05)
  let start = at - length / 2
  if (hold && hold.end - hold.start >= length) {
    start = clamp(start, hold.start, hold.end - length)
  } else if (hold) {
    // A still stretch shorter than the moment: start just before it.
    start = hold.start - 0.3
  }
  start = clamp(start, 0, Math.max(0, duration - length))
  return {
    start: Math.round(start * 100) / 100,
    end: Math.round(Math.min(duration, start + length) * 100) / 100
  }
}

/** The AI's moments, or ones made from the analysis when it gave none. */
function momentsFrom(
  reel: { moments: ReelMoment[] } | null,
  analysis: MediaAnalysis | null,
  frameCount: number
): ReelMoment[] {
  const valid = (n: number) => Number.isInteger(n) && n >= 1 && n <= frameCount
  const picked = (reel?.moments ?? []).filter(m => valid(m.frame))
  if (picked.length > 0) return picked
  const features = (analysis?.message.features ?? [])
    .filter(f => f.priority !== 'minor')
    .sort((a, b) =>
      a.priority === b.priority ? 0 : a.priority === 'lead' ? -1 : 1
    )
  const fromFeatures: ReelMoment[] = []
  for (const feature of features) {
    const frame = feature.frames.find(valid)
    if (frame && !fromFeatures.some(m => m.frame === frame)) {
      fromFeatures.push({ frame, caption: feature.name, seconds: 3 })
    }
  }
  if (fromFeatures.length >= 2) {
    return fromFeatures.sort((a, b) => a.frame - b.frame).slice(0, 8)
  }
  // Nothing to go on: every frame, evenly, up to eight.
  const step = Math.max(1, Math.ceil(frameCount / 8))
  return Array.from({ length: frameCount }, (_, i) => i + 1)
    .filter((_, i) => i % step === 0)
    .map(frame => ({ frame, caption: '', seconds: 3 }))
}

/**
 * The first plan for a short video. `frames` are the pictures the model was
 * shown, in its numbering (frame 1 first); `sources` every file, so a file
 * no moment uses can still be added in the editor.
 */
export function buildDefaultPlan(input: {
  sources: EditSource[]
  frames: ShownFrame[]
  holds: SourceHolds[]
  /** The clips someone speaks over, with their sound's pauses. */
  speech?: SourceSpeech[]
  reel: {
    moments: ReelMoment[]
    music: MusicMood | null
    /** Whether the clips show words of their own (subtitles, headlines). */
    ownWords?: boolean | null
  } | null
  analysis: MediaAnalysis | null
  aspect: EditAspect
}): EditPlan {
  const byId = new Map(input.sources.map(s => [s.id, s]))
  const moments = momentsFrom(input.reel, input.analysis, input.frames.length)
  const segments: Array<Partial<EditSegment>> = []
  for (const [i, moment] of moments.entries()) {
    const frame = input.frames[moment.frame - 1]
    const source = frame ? byId.get(frame.sourceId) : undefined
    if (!frame || !source) continue
    const seconds = clamp(
      Number.isFinite(moment.seconds) ? moment.seconds : 3,
      1.5,
      6
    )
    const window =
      source.kind === 'image'
        ? { start: 0, end: Math.min(seconds, PHOTO_SECONDS + 1) }
        : windowAround(
            frame.atSeconds,
            seconds,
            source.durationSeconds ?? 0,
            input.holds.find(h => h.sourceId === source.id)?.holds
          )
    segments.push({
      id: `m${i + 1}`,
      sourceId: source.id,
      ...window,
      caption: moment.caption,
      transition:
        DEFAULT_TRANSITIONS[
          (segments.length - 1 + DEFAULT_TRANSITIONS.length) %
            DEFAULT_TRANSITIONS.length
        ],
      focusX:
        typeof moment.focusX === 'number' && Number.isFinite(moment.focusX)
          ? clamp(moment.focusX, 0, 1)
          : 0.5
    })
  }
  // A file no moment uses (a photo the AI skipped) is still in the video
  // when that keeps it short: the user added it for a reason.
  for (const source of input.sources) {
    if (segments.some(s => s.sourceId === source.id)) continue
    if (source.kind !== 'image') continue
    segments.push({
      id: `m${segments.length + 1}`,
      sourceId: source.id,
      start: 0,
      end: PHOTO_SECONDS,
      caption: '',
      transition: 'fade',
      focusX: 0.5
    })
  }

  const hasSound = input.sources.some(s => s.kind === 'video' && s.hasAudio)
  const track = trackForMood(input.reel?.music ?? 'upbeat')
  let plan = cleanPlan(
    {
      aspect: input.aspect,
      // A wide recording in a tall frame is fitted whole, not cropped to
      // its middle (which cuts its own words and screens in half).
      fit: defaultFit(
        input.sources,
        segments.map(s => ({
          sourceId: s.sourceId ?? '',
          start: s.start ?? 0,
          end: s.end ?? 0
        })),
        input.aspect
      ),
      captionStyle: 'pill',
      segments,
      music: { trackId: track?.id ?? null, volume: hasSound ? 0.25 : 0.7 },
      originalAudio: hasSound
    },
    input.sources
  )
  // Someone speaks over a clip: a shorter cut of it, in whole phrases.
  if (input.speech?.length) {
    const cut = narratedCut(plan, input.speech, {
      ownWords: input.reel?.ownWords ?? null
    })
    if (cut !== plan) return cut
  }
  // Far longer than a short video should be: each moment is cut back alike.
  const seconds = planSeconds(plan)
  if (seconds > TARGET_SECONDS * 1.6) {
    const share = (TARGET_SECONDS * 1.3) / seconds
    plan = cleanPlan(
      {
        ...plan,
        segments: plan.segments.map(s => ({
          ...s,
          end:
            s.start +
            Math.max(SEGMENT_MIN_SECONDS * 1.5, (s.end - s.start) * share)
        }))
      },
      plan.sources
    )
  }
  return plan
}
