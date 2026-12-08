import { spawn } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  ASPECT_SIZE,
  CAPTION_FADE_S,
  captionBox,
  captionTiming,
  MUSIC_FADE_IN_S,
  MUSIC_FADE_OUT_S,
  PHOTO_PAN,
  PHOTO_ZOOM,
  segmentSeconds,
  zoomBand,
  TRANSITION_SECONDS,
  XFADE_OF,
  ZOOM_IN_FROM,
  type CaptionBox,
  type EditPlan,
  type EditSegment,
  type EditSource
} from './plan'

/**
 * Renders an edit plan (./plan.ts) to one MP4 with ffmpeg alone: no browser,
 * no model, no cost but the server's time.
 *
 * 1. Each moment is cut from its file into a clip of its own, already in the
 *    video's shape: trimmed, scaled to fill the frame (cropped at its focus),
 *    fitted over a blurred copy of itself or zoomed across its middle over one, a photo panned slowly, its
 *    words laid over it (a picture drawn by ./captions.tsx), with its own
 *    sound or silence. Every clip is encoded alike (30 fps, H.264, AAC
 *    48 kHz stereo) so they join cleanly.
 * 2. Files are fetched one at a time and let go once their moments are cut:
 *    a Vercel function has 512 MB of /tmp, and clips are far smaller.
 * 3. The clips are joined: with xfade (and acrossfade for the sound) where
 *    the plan has transitions, else copied end to end. Music is looped to
 *    the length, lowered under the clips' own sound when they have any, and
 *    faded out at the end, in the same step.
 *
 * Pure of the app: the caller hands it the files and the captions, so a
 * script can render without a database (scripts in ../render/scripts).
 */

export interface RenderEditInput {
  plan: EditPlan
  ffmpeg: string
  /** An empty folder for the clips; the caller removes it. */
  workDir: string
  /**
   * A source on disk: a video as it is, a photo as an upright JPEG. Called
   * once per source the plan uses, in order; `remove` is called once its
   * moments are cut.
   */
  openSource: (
    source: EditSource
  ) => Promise<{ file: string; remove: () => Promise<void> }>
  /** A moment's words as a transparent PNG the size of the frame, laid in `box`. */
  caption: (text: string, box: CaptionBox) => Promise<Buffer>
  /** The music file on disk, or null for none. */
  musicFile: string | null
  /** The music is the user's own: matched to the library's loudness. */
  musicIsCustom?: boolean
  log?: (line: string) => void
}

export interface RenderedEdit {
  file: string
  seconds: number
  width: number
  height: number
}

/** One clip's ffmpeg run, at most; a 15-second 1080p moment takes a few seconds. */
const CLIP_TIMEOUT_MS = 120_000
/** The join, at most: the whole video encoded once more. */
const JOIN_TIMEOUT_MS = 200_000
/** A cut is joined like a transition one frame long, so one filter joins them all. */
const CUT_SECONDS = 1 / 30
/** The library's loudness (scripts/make-music-library.ts), in LUFS. */
const MUSIC_LOUDNESS = -16
const COLOR_TAGS =
  '-colorspace bt709 -color_primaries bt709 -color_trc bt709 -color_range tv'.split(
    ' '
  )
const H264 = '-r 30 -c:v libx264 -profile:v high -pix_fmt yuv420p -g 60'.split(
  ' '
)
/**
 * Each clip is encoded again when they are joined, so clips are kept close
 * to lossless (fast and large: they live in /tmp a minute) and only the
 * join is compressed for real: one generation of loss, not two.
 */
const CLIP_VIDEO_FLAGS = [
  ...H264,
  ...'-preset veryfast -crf 12'.split(' '),
  ...COLOR_TAGS
]
/**
 * The video as uploaded: Instagram, TikTok and YouTube compress it once
 * more, so it leaves here well above their own bitrate. Screen recordings
 * and words need it most; 'fast' keeps a 90-second video inside the join's
 * time on one CPU.
 */
const FINAL_VIDEO_FLAGS = [
  ...H264,
  ...'-preset fast -crf 17 -maxrate 12M -bufsize 24M'.split(' '),
  ...COLOR_TAGS
]
/** Sharper than ffmpeg's default (bicubic) when a frame is scaled down. */
const SHARP = 'flags=lanczos'
const AUDIO_FLAGS = '-c:a aac -b:a 160k -ar 48000 -ac 2'.split(' ')
const STEREO = 'aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo'

/** Runs ffmpeg to the end; rejects with its last lines when it fails. */
function ffmpegRun(
  ffmpeg: string,
  args: string[],
  timeoutMs: number
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      ffmpeg,
      ['-hide_banner', '-v', 'error', '-y', ...args],
      {
        stdio: ['ignore', 'ignore', 'pipe']
      }
    )
    let stderr = ''
    child.stderr.on('data', chunk => {
      stderr = (stderr + String(chunk)).slice(-20_000)
    })
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs)
    child.once('error', err => {
      clearTimeout(timer)
      reject(new Error(`ffmpeg could not run: ${err.message}`))
    })
    child.once('close', (code, signal) => {
      clearTimeout(timer)
      if (code === 0) resolve(stderr)
      else
        reject(
          new Error(
            signal
              ? `ffmpeg stopped (${signal}) while making the video.`
              : `ffmpeg failed: ${stderr.trim().split('\n').slice(-3).join(' ')}`
          )
        )
    })
  })
}

/** A file's length, from ffmpeg's own report (no ffprobe). */
async function durationOf(
  ffmpeg: string,
  file: string
): Promise<number | null> {
  const stderr = await new Promise<string>(resolve => {
    const child = spawn(ffmpeg, ['-hide_banner', '-i', file], {
      stdio: ['ignore', 'ignore', 'pipe']
    })
    let err = ''
    child.stderr.on('data', c => {
      if (err.length < 64_000) err += String(c)
    })
    child.once('error', () => resolve(''))
    child.once('close', () => resolve(err))
  })
  const m = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr)
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null
}

const fixed = (n: number) => n.toFixed(3)
const even = (n: number) => Math.round(n / 2) * 2
/**
 * A moment's length in whole frames. The join places each clip by these
 * lengths: a clip a fraction of a frame shorter than its plan (a trim that
 * falls between frames) ends before a one-frame cut into the next, and the
 * joined video stops there while its sound runs on.
 */
const wholeFrames = (seconds: number) => Math.max(1, Math.round(seconds * 30)) / 30

/**
 * The filter that puts one moment in the frame, from input 0 to [base].
 * Pure, for tests.
 */
export function frameFilter(
  plan: Pick<EditPlan, 'aspect' | 'fit'>,
  segment: Pick<EditSegment, 'focusX'>,
  source: Pick<EditSource, 'kind' | 'width' | 'height'>,
  seconds: number,
  /** Which way a photo pans, alternating moment by moment. */
  direction: 1 | -1
): string {
  const { width: W, height: H } = ASPECT_SIZE[plan.aspect]
  // A clip whose picture ends before its sound (or a trim between frames)
  // holds its last frame, so every clip runs its full length.
  const tail =
    'setsar=1,fps=30,format=yuv420p,tpad=stop_mode=clone:stop_duration=1[base]'
  const fx = Math.min(1, Math.max(0, segment.focusX))
  if (plan.fit !== 'fill') {
    // Small, blurred and scaled back up: as soft as a big blur, far cheaper.
    const w = W / 10
    const h = H / 10
    const background = `[bgsrc]scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},boxblur=6:2,scale=${W}:${H},eq=brightness=-0.12[bg]`
    const band = plan.fit === 'zoom' ? zoomBand(plan.aspect, source) : null
    if (band) {
      // Across the frame's safe middle, its sides cropped at the focus.
      const y = even(H * band.top)
      const clipH = even(H * (band.bottom - band.top))
      return [
        '[0:v]split=2[bgsrc][fgsrc]',
        background,
        `[fgsrc]scale=${W}:${clipH}:force_original_aspect_ratio=increase:${SHARP},crop=${W}:${clipH}:(in_w-${W})*${fx}:(in_h-${clipH})/2[fg]`,
        `[bg][fg]overlay=0:${y},${tail}`
      ].join(';')
    }
    return [
      '[0:v]split=2[bgsrc][fgsrc]',
      background,
      `[fgsrc]scale=${W}:${H}:force_original_aspect_ratio=decrease:${SHARP}[fg]`,
      `[bg][fg]overlay=(W-w)/2:(H-h)/2,${tail}`
    ].join(';')
  }
  const kind = source.kind
  if (kind === 'video') {
    return `[0:v]scale=${W}:${H}:force_original_aspect_ratio=increase:${SHARP},crop=${W}:${H}:(in_w-${W})*${fx}:(in_h-${H})/2,${tail}`
  }
  // A photo, drawn a little larger than the frame, pans PHOTO_PAN across
  // around the moment's focus, inside the photo (photoPan in ./plan.ts).
  const SW = even(W * PHOTO_ZOOM)
  const SH = even(H * PHOTO_ZOOM)
  const d = Math.max(0.1, seconds)
  const pan = Math.round(W * PHOTO_PAN)
  const centre = `clip((in_w-${W})*${fx},${pan / 2},in_w-${W}-${pan / 2})`
  const x = `${centre}+${direction * pan}*(min(t/${fixed(d)},1)-0.5)`
  return `[0:v]scale=${SW}:${SH}:force_original_aspect_ratio=increase:${SHARP},crop=${W}:${H}:x='${x}':y='(in_h-${H})/2',${tail}`
}

/**
 * A moment coming in with a zoom: it starts ZOOM_IN_FROM times as large and
 * settles to its size over the transition (as the preview plays it), from
 * [in] to [out].
 */
function zoomInFilter(W: number, H: number, input: string, output: string) {
  const frames = Math.round(TRANSITION_SECONDS * 30)
  return `${input}zoompan=z='1+${ZOOM_IN_FROM - 1}*max(0,1-in/${frames})':x='(iw-iw/zoom)/2':y='(ih-ih/zoom)/2':d=1:s=${W}x${H}:fps=30,setsar=1${output}`
}

/** Cuts one moment from its file into a clip of its own. */
async function cutClip(
  input: RenderEditInput,
  segment: EditSegment,
  source: EditSource,
  file: string,
  index: number
): Promise<{ file: string; seconds: number }> {
  const { plan, ffmpeg, workDir } = input
  const seconds = wholeFrames(segmentSeconds(segment))
  const out = path.join(workDir, `clip-${String(index).padStart(2, '0')}.mp4`)
  const args: string[] = []
  if (source.kind === 'video') {
    args.push('-ss', fixed(segment.start), '-t', fixed(seconds), '-i', file)
  } else {
    args.push(
      '-loop',
      '1',
      '-framerate',
      '30',
      '-t',
      fixed(seconds),
      '-i',
      file
    )
  }
  let next = 1
  let captionInput: number | null = null
  if (segment.caption) {
    const png = path.join(workDir, `caption-${index}.png`)
    await writeFile(
      png,
      await input.caption(
        segment.caption,
        captionBox(plan, source, segment.caption)
      )
    )
    args.push('-loop', '1', '-framerate', '30', '-t', fixed(seconds), '-i', png)
    captionInput = next++
  }
  const ownSound =
    plan.originalAudio && source.kind === 'video' && source.hasAudio
  let silenceInput: number | null = null
  if (!ownSound) {
    args.push(
      '-f',
      'lavfi',
      '-t',
      fixed(seconds),
      '-i',
      'anullsrc=r=48000:cl=stereo'
    )
    silenceInput = next++
  }

  const filters = [
    frameFilter(plan, segment, source, seconds, index % 2 === 0 ? 1 : -1)
  ]
  if (index > 0 && segment.transition === 'zoom') {
    const { width, height } = ASPECT_SIZE[plan.aspect]
    filters.push(zoomInFilter(width, height, '[base]', '[zoomed]'))
  }
  const picture = filters.length > 1 ? '[zoomed]' : '[base]'
  if (captionInput !== null) {
    const following = plan.segments[index + 1]
    const timing = captionTiming(
      seconds,
      index > 0 && segment.transition !== 'cut',
      Boolean(following && following.transition !== 'cut')
    )
    const fades = [
      `fade=t=in:st=${fixed(timing.inAt)}:d=${CAPTION_FADE_S}:alpha=1`,
      ...(timing.outAt === null
        ? []
        : [`fade=t=out:st=${fixed(timing.outAt)}:d=${CAPTION_FADE_S}:alpha=1`])
    ]
    filters.push(
      `[${captionInput}:v]format=rgba,${fades.join(',')}[cap]`,
      `${picture}[cap]overlay=0:0:format=auto,format=yuv420p[v]`
    )
  } else {
    filters.push(`${picture}null[v]`)
  }
  filters.push(
    ownSound ? `[0:a]${STEREO},apad[a]` : `[${silenceInput}:a]${STEREO}[a]`
  )
  args.push(
    '-filter_complex',
    filters.join(';'),
    '-map',
    '[v]',
    '-map',
    '[a]',
    '-t',
    fixed(seconds),
    ...CLIP_VIDEO_FLAGS,
    ...AUDIO_FLAGS,
    out
  )
  await ffmpegRun(ffmpeg, args, CLIP_TIMEOUT_MS)
  return { file: out, seconds }
}

/**
 * The join's filter: clips 0..n-1 (inputs 0..n-1) into [vout] and [aout0],
 * with each moment's transition. Pure, for tests. Returns the video's length.
 */
export function joinFilter(
  clips: ReadonlyArray<{
    seconds: number
    transition: EditSegment['transition']
  }>
): { filter: string; seconds: number } {
  const parts: string[] = []
  // Each clip runs on a second past its end, its last frame held: a
  // transition placed past a clip's last frame (by rounding, here or in
  // xfade's own timestamps, which drift by microseconds) would otherwise
  // find no frame there, and xfade drops the rest of the picture while the
  // sound runs on. xfade lets the held frames go once the next clip is in;
  // the last clip's are cut by the output's length.
  clips.forEach((_, i) => {
    parts.push(
      `[${i}:v]fps=30,settb=AVTB,format=yuv420p,tpad=stop_mode=clone:stop_duration=1[v${i}]`
    )
    parts.push(`[${i}:a]${STEREO}[a${i}]`)
  })
  if (clips.length === 1) {
    parts.push('[v0]null[vout]', '[a0]anull[aout0]')
    return { filter: parts.join(';'), seconds: clips[0]!.seconds }
  }
  // Placed by whole frames, written down, never up.
  const frames = (seconds: number) => Math.max(1, Math.round(seconds * 30))
  let length = frames(clips[0]!.seconds)
  let video = '[v0]'
  let audio = '[a0]'
  for (let i = 1; i < clips.length; i++) {
    const clip = clips[i]!
    const t = frames(
      clip.transition === 'cut' ? CUT_SECONDS : TRANSITION_SECONDS
    )
    const name = clip.transition === 'cut' ? 'fade' : XFADE_OF[clip.transition]
    const offset = Math.max(0, length - t)
    const vOut = i === clips.length - 1 ? '[vout]' : `[vx${i}]`
    const aOut = i === clips.length - 1 ? '[aout0]' : `[ax${i}]`
    parts.push(
      `${video}[v${i}]xfade=transition=${name}:duration=${atFrame(t)}:offset=${atFrame(offset)}${vOut}`
    )
    parts.push(
      `${audio}[a${i}]acrossfade=d=${atFrame(t)}:c1=tri:c2=tri${aOut}`
    )
    video = vOut
    audio = aOut
    length = length + frames(clip.seconds) - t
  }
  return { filter: parts.join(';'), seconds: length / 30 }
}

/** A frame's time, in seconds, never rounded past it. */
const atFrame = (frame: number) =>
  (Math.floor((frame / 30) * 1e6) / 1e6).toFixed(6)

/**
 * The music's filter: input `musicInput` looped to `seconds`, at the
 * plan's volume, faded in and out, mixed with the clips' sound [aout0]
 * (lowered under it while it is loud) when they have any, else in place of
 * their silence. Into [aout]. The user's own music is first brought to the
 * library's loudness (MUSIC_LOUDNESS), so the volume means the same for both.
 */
export function musicFilter(
  musicInput: number,
  seconds: number,
  volume: number,
  clipsHaveSound: boolean,
  matchLoudness = false
): string {
  const fadeAt = Math.max(0, seconds - MUSIC_FADE_OUT_S)
  const loudness = matchLoudness
    ? `loudnorm=I=${MUSIC_LOUDNESS}:TP=-1.5:LRA=11,`
    : ''
  const music = `[${musicInput}:a]atrim=0:${fixed(seconds)},asetpts=N/SR/TB,${loudness}${STEREO},volume=${volume.toFixed(2)},afade=t=in:d=${MUSIC_FADE_IN_S},afade=t=out:st=${fixed(fadeAt)}:d=${MUSIC_FADE_OUT_S}[mus]`
  // Every filter output must be used: the clips' silence is let go.
  if (!clipsHaveSound) return `${music};[aout0]anullsink;[mus]anull[aout]`
  return [
    music,
    '[aout0]asplit=2[own][key]',
    '[mus][key]sidechaincompress=threshold=0.02:ratio=8:attack=15:release=350[ducked]',
    '[own][ducked]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95[aout]'
  ].join(';')
}

/** Renders the plan; the MP4 is left in workDir. */
export async function renderEdit(
  input: RenderEditInput
): Promise<RenderedEdit> {
  const { plan, ffmpeg, workDir } = input
  const { width, height } = ASPECT_SIZE[plan.aspect]
  const sources = new Map(plan.sources.map(s => [s.id, s]))
  const clips: Array<{ file: string; seconds: number } | undefined> = []

  // Each source fetched once, its moments cut, then let go.
  for (const source of plan.sources) {
    const uses = plan.segments
      .map((segment, index) => ({ segment, index }))
      .filter(u => u.segment.sourceId === source.id)
    if (uses.length === 0) continue
    const opened = await input.openSource(source)
    try {
      for (const { segment, index } of uses) {
        input.log?.(`Cutting moment ${index + 1} of ${plan.segments.length}`)
        clips[index] = await cutClip(input, segment, source, opened.file, index)
      }
    } finally {
      await opened.remove()
    }
  }
  const ordered = plan.segments.map((segment, i) => {
    const clip = clips[i]
    if (!clip || !sources.has(segment.sourceId)) {
      throw new Error(`Moment ${i + 1} could not be cut.`)
    }
    return { ...clip, transition: segment.transition }
  })

  const out = path.join(workDir, 'video.mp4')
  const clipsHaveSound =
    plan.originalAudio &&
    plan.segments.some(s => {
      const source = sources.get(s.sourceId)
      return source?.kind === 'video' && source.hasAudio
    })
  const join = joinFilter(ordered)
  const args: string[] = []
  for (const clip of ordered) args.push('-i', clip.file)
  let filter = join.filter
  let audioOut = '[aout0]'
  if (input.musicFile) {
    args.push('-stream_loop', '-1', '-i', input.musicFile)
    filter += `;${musicFilter(ordered.length, join.seconds, plan.music.volume, clipsHaveSound, input.musicIsCustom)}`
    audioOut = '[aout]'
  }
  input.log?.('Joining the moments')
  args.push(
    '-filter_complex',
    filter,
    '-map',
    '[vout]',
    '-map',
    audioOut,
    '-t',
    atFrame(Math.round(join.seconds * 30)),
    ...FINAL_VIDEO_FLAGS,
    ...AUDIO_FLAGS,
    '-movflags',
    '+faststart',
    out
  )
  await ffmpegRun(ffmpeg, args, JOIN_TIMEOUT_MS)
  const seconds = (await durationOf(ffmpeg, out)) ?? join.seconds
  return { file: out, seconds, width, height }
}
