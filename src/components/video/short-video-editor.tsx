'use client'

import { Button } from '@/components/button'
import { FIELD_CLASS, Select } from '@/components/ui/field'
import { cn } from '@/lib/cn'
import {
  ArrowDown,
  ArrowUp,
  Film,
  Image as ImageIcon,
  Loader2,
  Music,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Trash2,
  Upload
} from 'lucide-react'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { postJson, putFile } from '~/lib/media-upload/browser-upload'
import { MUSIC_MAX_BYTES, validateMusicFile } from '~/lib/media-upload/rules'
import {
  MUSIC_TRACKS,
  musicTrackOf,
  musicTrackUrl
} from '~/lib/video/edit/music'
import {
  ASPECT_LABEL,
  ASPECT_SIZE,
  CAPTION_FADE_S,
  CAPTION_LAYOUT,
  captionBox,
  captionTiming,
  CAPTION_MAX_CHARS,
  CAPTION_STYLE_LABEL,
  CAPTION_STYLES,
  CAPTION_TYPE,
  cleanCaption,
  cleanSegment,
  EDIT_TRANSITIONS,
  fillCrop,
  FIT_LABEL,
  FIT_MODES,
  MAX_SEGMENTS,
  MAX_TOTAL_SECONDS,
  MUSIC_FADE_IN_S,
  MUSIC_FADE_OUT_S,
  PHOTO_SECONDS,
  photoPan,
  planSeconds,
  SEGMENT_MAX_SECONDS,
  SEGMENT_MIN_SECONDS,
  segmentSeconds,
  splitEmphasis,
  TRANSITION_LABEL,
  TRANSITION_SECONDS,
  zoomBand,
  ZOOM_IN_FROM,
  type CaptionColors,
  type EditAspect,
  type EditPlan,
  type EditSegment,
  type EditSource,
  type EditTransition
} from '~/lib/video/edit/plan'

/**
 * The short video editor (Create from media → Short video, and the post
 * page): the edit as a list of moments, each trimmed from its file, with its
 * words on screen and its transition, reordered or removed; the video's
 * shape, how clips fill it, the caption look, music and sound; and a
 * preview that plays the edit in the browser from the files themselves, at
 * no cost. The server renders the real video from the same plan
 * (src/lib/video/edit/render.ts); the preview lays out, times and joins it
 * from the same rules (./plan.ts), so what plays here is what is made.
 */

const FOCUS_RING =
  'focus-visible:ring-accent/40 focus-visible:ring-2 focus-visible:outline-none'
const LABEL = 'text-foreground mb-1 block text-xs font-semibold'

const seconds1 = (n: number) => `${(Math.round(n * 10) / 10).toFixed(1)} s`
const clock = (n: number) =>
  `${Math.floor(n / 60)}:${String(Math.floor(n % 60)).padStart(2, '0')}`
/** m:ss.t, rounded to the tenth first: 2.96 s reads 0:03.0, not 0:02.10. */
const clockTenths = (n: number) => {
  const tenths = Math.round(n * 10)
  return `${clock(Math.floor(tenths / 10))}.${tenths % 10}`
}

/** The user's own music: as the plan has it, and where the editor plays it. */
export interface EditorMusic {
  name: string | null
  url: string | null
}

/** Music just uploaded for this edit, to send with it. */
export interface UploadedMusic {
  uploadId: string
  fileName: string | null
  url: string
}

const ASPECT_RATIO: Record<EditAspect, string> = {
  '9:16': '9 / 16',
  '1:1': '1 / 1',
  '16:9': '16 / 9'
}

function sourceLabel(source: EditSource, index: number): string {
  return (
    source.fileName ||
    `${source.kind === 'video' ? 'Clip' : 'Photo'} ${index + 1}`
  )
}

export function ShortVideoEditor({
  plan,
  onChange,
  sourceUrls,
  aspects,
  aspectLabel = 'Shape',
  customMusic,
  onCustomMusic,
  captionColors,
  disabled = false
}: {
  plan: EditPlan
  onChange: (next: EditPlan) => void
  /** Where each source plays from, by its id. */
  sourceUrls: Record<string, string>
  /** The shapes offered. */
  aspects: readonly EditAspect[]
  aspectLabel?: string
  /** The user's own music the plan may use; null when there is none. */
  customMusic: EditorMusic | null
  onCustomMusic: (music: UploadedMusic) => void
  /** The words on screen's colours, from the brand, as the video has them. */
  captionColors: CaptionColors
  disabled?: boolean
}) {
  const id = useId()
  // Words being typed for a moment: shown in the preview as they are typed,
  // saved to the plan when the field is left.
  const [typing, setTyping] = useState<{ id: string; text: string } | null>(
    null
  )
  const previewPlan = useMemo(
    () =>
      typing
        ? {
            ...plan,
            segments: plan.segments.map(s =>
              s.id === typing.id ? { ...s, caption: cleanCaption(typing.text) } : s
            )
          }
        : plan,
    [plan, typing]
  )
  const [previewAt, setPreviewAt] = useState<{
    index: number
    nonce: number
  } | null>(null)
  const [musicBusy, setMusicBusy] = useState(false)
  const [musicError, setMusicError] = useState<string | null>(null)
  const musicInput = useRef<HTMLInputElement>(null)

  const sources = useMemo(
    () => new Map(plan.sources.map(s => [s.id, s])),
    [plan.sources]
  )
  const total = planSeconds(plan)
  /** Whether a file is cropped in this shape, so its moments' focus matters. */
  const cropped = (source: EditSource) =>
    plan.fit === 'fill'
      ? (fillCrop(source, plan.aspect) ?? 1) > 0.01
      : plan.fit === 'zoom' && zoomBand(plan.aspect, source) !== null

  // The first moment has no transition; one that stops being first fades in.
  const setSegments = (segments: EditSegment[]) => {
    const wasFirst = plan.segments[0]?.id
    onChange({
      ...plan,
      segments: segments.map((s, i) =>
        i === 0
          ? { ...s, transition: 'cut' }
          : s.id === wasFirst && s.transition === 'cut'
            ? { ...s, transition: 'fade' }
            : s
      )
    })
  }

  const updateSegment = (index: number, patch: Partial<EditSegment>) => {
    const current = plan.segments[index]
    if (!current) return
    const next = cleanSegment(
      { ...current, ...patch },
      sources.get(current.sourceId),
      index
    )
    if (!next) return
    // Keep the id and, for the first moment, no transition.
    next.id = current.id
    if (index === 0) next.transition = 'cut'
    onChange({
      ...plan,
      segments: plan.segments.map((s, i) => (i === index ? next : s))
    })
  }

  const move = (index: number, by: -1 | 1) => {
    const to = index + by
    if (to < 0 || to >= plan.segments.length) return
    const segments = [...plan.segments]
    const [moved] = segments.splice(index, 1)
    segments.splice(to, 0, moved!)
    setSegments(segments)
  }

  const remove = (index: number) =>
    setSegments(plan.segments.filter((_, i) => i !== index))

  const add = (sourceId: string) => {
    const source = sources.get(sourceId)
    if (!source || plan.segments.length >= MAX_SEGMENTS) return
    const used = plan.segments.filter(s => s.sourceId === sourceId)
    const after = used.length ? Math.max(...used.map(s => s.end)) : 0
    const duration = source.durationSeconds ?? 0
    const start = source.kind === 'video' && after + 2 <= duration ? after : 0
    const segment = cleanSegment(
      {
        id: `m${Date.now().toString(36)}`,
        sourceId,
        start,
        end: source.kind === 'video' ? start + 3 : PHOTO_SECONDS,
        caption: '',
        transition: 'fade',
        focusX: 0.5
      },
      source,
      plan.segments.length
    )
    if (segment) setSegments([...plan.segments, segment])
  }

  const takeMusicFile = async (file: File) => {
    const problem = validateMusicFile(file)
    if (problem) {
      setMusicError(problem)
      return
    }
    setMusicBusy(true)
    setMusicError(null)
    try {
      const { upload } = await postJson<{
        upload: {
          uploadId: string
          uploadUrl: string
          mediaType: string
          fileName: string | null
        }
      }>('/api/media-posts/upload', {
        purpose: 'music',
        mediaType: file.type,
        size: file.size,
        fileName: file.name
      })
      await putFile(
        upload.uploadUrl,
        file,
        upload.mediaType,
        () => {},
        new AbortController().signal
      )
      onCustomMusic({
        uploadId: upload.uploadId,
        fileName: upload.fileName,
        url: URL.createObjectURL(file)
      })
      onChange({
        ...plan,
        music: {
          ...plan.music,
          trackId: null,
          custom: { ref: '', origin: '', name: upload.fileName },
          volume: plan.music.volume || 0.6
        }
      })
    } catch (err) {
      setMusicError(
        err instanceof Error ? err.message : 'The music could not be uploaded.'
      )
    } finally {
      setMusicBusy(false)
    }
  }

  const musicValue = plan.music.custom
    ? 'custom'
    : (plan.music.trackId ?? 'none')
  const usedSources = new Set(plan.segments.map(s => s.sourceId))
  const hasSound = plan.sources.some(s => s.kind === 'video' && s.hasAudio)

  // Laid out by its own width: wide on a page, stacked in a narrow card.
  return (
    <div className="@container">
      <div className="grid gap-4 @3xl:grid-cols-[minmax(0,18rem)_minmax(0,1fr)]">
        {/* The preview, as the video will play. */}
        <div className="@3xl:sticky @3xl:top-4 @3xl:self-start">
          <PlanPreview
            plan={previewPlan}
            sourceUrls={sourceUrls}
            customMusicUrl={
              plan.music.custom ? (customMusic?.url ?? null) : null
            }
            captionColors={captionColors}
            jumpTo={previewAt}
          />
          <p className="text-muted mt-2 text-[11px] leading-snug">
            A quick preview from your files. The final video is made on the
            server with the same moments, words, transitions and music.
          </p>
        </div>

        <div className="min-w-0 space-y-4">
          {/* The video as a whole. */}
          <div className="grid gap-3">
            <div>
              <span className={LABEL}>{aspectLabel}</span>
              <div
                className="flex flex-wrap gap-1.5"
                role="group"
                aria-label={aspectLabel}
              >
                {aspects.map(aspect => (
                  <button
                    key={aspect}
                    type="button"
                    disabled={disabled}
                    aria-pressed={plan.aspect === aspect}
                    onClick={() => onChange({ ...plan, aspect })}
                    className={cn(
                      'border-border rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-50',
                      plan.aspect === aspect
                        ? 'border-accent bg-accent/10 text-foreground'
                        : 'text-muted hover:bg-surface-hover',
                      FOCUS_RING
                    )}
                  >
                    {ASPECT_LABEL[aspect]}
                  </button>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-1 gap-2 @md:grid-cols-2">
              <label>
                <span className={LABEL}>Clips fill the frame</span>
                <Select
                  value={plan.fit}
                  disabled={disabled}
                  onChange={e =>
                    onChange({
                      ...plan,
                      fit: e.target.value as EditPlan['fit']
                    })
                  }
                >
                  {FIT_MODES.map(mode => (
                    <option key={mode} value={mode}>
                      {FIT_LABEL[mode]}
                    </option>
                  ))}
                </Select>
              </label>
              <label>
                <span className={LABEL}>Words on screen</span>
                <Select
                  value={plan.captionStyle}
                  disabled={disabled}
                  onChange={e =>
                    onChange({
                      ...plan,
                      captionStyle: e.target.value as EditPlan['captionStyle']
                    })
                  }
                >
                  {CAPTION_STYLES.map(style => (
                    <option key={style} value={style}>
                      {CAPTION_STYLE_LABEL[style]}
                    </option>
                  ))}
                </Select>
              </label>
            </div>
          </div>

          <div className="border-border bg-background/50 grid gap-3 rounded-xl border p-3 @xl:grid-cols-[minmax(0,1fr)_minmax(0,11rem)]">
            <div>
              <label
                htmlFor={`${id}-music`}
                className={cn(LABEL, 'flex items-center gap-1.5')}
              >
                <Music aria-hidden className="h-3.5 w-3.5" /> Music
              </label>
              <div className="flex gap-2">
                <Select
                  id={`${id}-music`}
                  value={musicValue}
                  disabled={disabled || musicBusy}
                  wrapperClassName="flex-1"
                  onChange={e => {
                    const value = e.target.value
                    if (value === 'custom') {
                      onChange({
                        ...plan,
                        music: {
                          ...plan.music,
                          trackId: null,
                          custom: {
                            ref: '',
                            origin: '',
                            name: customMusic?.name ?? null
                          }
                        }
                      })
                    } else {
                      onChange({
                        ...plan,
                        music: {
                          ...plan.music,
                          trackId: value === 'none' ? null : value,
                          custom: null
                        }
                      })
                    }
                  }}
                >
                  <option value="none">No music</option>
                  {MUSIC_TRACKS.map(track => (
                    <option key={track.id} value={track.id}>
                      {track.label} · {track.mood}
                    </option>
                  ))}
                  {customMusic && (
                    <option value="custom">
                      Your music
                      {customMusic.name ? `: ${customMusic.name}` : ''}
                    </option>
                  )}
                </Select>
                <Button
                  variant="secondary"
                  size="sm"
                  className="h-9 shrink-0"
                  disabled={disabled}
                  loading={musicBusy}
                  onClick={() => musicInput.current?.click()}
                  title={`Use your own MP3, M4A or WAV, up to ${MUSIC_MAX_BYTES / (1024 * 1024)} MB. Only music you have the rights to.`}
                >
                  {!musicBusy && <Upload aria-hidden className="h-3.5 w-3.5" />}
                  Upload
                </Button>
                <input
                  ref={musicInput}
                  type="file"
                  accept="audio/mpeg,audio/mp4,audio/x-m4a,audio/aac,audio/wav,.mp3,.m4a,.aac,.wav"
                  className="sr-only"
                  tabIndex={-1}
                  onChange={e => {
                    const file = e.target.files?.[0]
                    e.target.value = ''
                    if (file) void takeMusicFile(file)
                  }}
                />
              </div>
              {musicError && (
                <p className="mt-1 text-xs text-rose-700 dark:text-rose-300">
                  {musicError}
                </p>
              )}
              {plan.music.trackId && musicTrackOf(plan.music.trackId) && (
                <p className="text-muted mt-1 text-[11px]">
                  Made for this app: free to publish anywhere.
                </p>
              )}
            </div>
            <div className="space-y-2">
              <label className="block">
                <span className={LABEL}>
                  Music volume{' '}
                  <span className="text-muted font-normal">
                    {Math.round(plan.music.volume * 100)}%
                  </span>
                </span>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={plan.music.volume}
                  disabled={disabled || musicValue === 'none'}
                  onChange={e =>
                    onChange({
                      ...plan,
                      music: { ...plan.music, volume: Number(e.target.value) }
                    })
                  }
                  className="accent-accent w-full"
                />
              </label>
              {hasSound && (
                <label className="text-foreground flex items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    checked={plan.originalAudio}
                    disabled={disabled}
                    onChange={e =>
                      onChange({ ...plan, originalAudio: e.target.checked })
                    }
                    className="accent-accent h-4 w-4"
                  />
                  Keep the clips&rsquo; own sound
                </label>
              )}
            </div>
          </div>

          {/* The moments. */}
          <div>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-foreground text-sm font-semibold">
                {plan.segments.length} moment
                {plan.segments.length === 1 ? '' : 's'} ·{' '}
                <span
                  className={cn(
                    total > 60
                      ? 'text-amber-700 dark:text-amber-300'
                      : 'text-muted'
                  )}
                >
                  {seconds1(total)}
                </span>
              </h3>
              <AddMoment
                sources={plan.sources}
                used={usedSources}
                disabled={
                  disabled ||
                  plan.segments.length >= MAX_SEGMENTS ||
                  total >= MAX_TOTAL_SECONDS - 1
                }
                onAdd={add}
              />
            </div>
            {total > 60 && (
              <p className="mb-2 text-xs text-amber-700 dark:text-amber-300">
                Short videos work best at 15 to 30 seconds. Facebook Reels stop
                at 90.
              </p>
            )}
            {plan.segments.length === 0 && (
              <p className="text-muted border-border rounded-xl border border-dashed p-4 text-center text-sm">
                No moments yet. Add one from your files.
              </p>
            )}
            <ol className="space-y-2">
              {plan.segments.map((segment, index) => {
                const source = sources.get(segment.sourceId)
                if (!source) return null
                return (
                  <MomentCard
                    key={segment.id}
                    index={index}
                    count={plan.segments.length}
                    segment={segment}
                    source={source}
                    sourceIndex={plan.sources.indexOf(source)}
                    url={sourceUrls[source.id] ?? null}
                    showFocus={cropped(source)}
                    disabled={disabled}
                    onTyping={text =>
                      setTyping(text === null ? null : { id: segment.id, text })
                    }
                    onChange={patch => updateSegment(index, patch)}
                    onMove={by => move(index, by)}
                    onRemove={() => remove(index)}
                    onPreview={() => setPreviewAt({ index, nonce: Date.now() })}
                  />
                )
              })}
            </ol>
          </div>
        </div>
      </div>
    </div>
  )
}

/** "Add moment": a moment from any of the files. */
function AddMoment({
  sources,
  used,
  disabled,
  onAdd
}: {
  sources: EditSource[]
  used: Set<string>
  disabled: boolean
  onAdd: (sourceId: string) => void
}) {
  const [value, setValue] = useState('')
  return (
    <div className="flex items-center gap-1.5">
      <Select
        aria-label="File to add a moment from"
        value={value}
        disabled={disabled}
        onChange={e => setValue(e.target.value)}
        wrapperClassName="w-44"
        className="h-8 py-0 text-xs"
      >
        <option value="">Add a moment from…</option>
        {sources.map((source, i) => (
          <option key={source.id} value={source.id}>
            {sourceLabel(source, i)}
            {used.has(source.id) ? '' : ' (unused)'}
          </option>
        ))}
      </Select>
      <Button
        variant="secondary"
        size="sm"
        disabled={disabled || !value}
        onClick={() => {
          onAdd(value)
          setValue('')
        }}
      >
        <Plus aria-hidden className="h-3.5 w-3.5" /> Add
      </Button>
    </div>
  )
}

/** One moment: where it comes from, its trim, words, transition and focus. */
function MomentCard({
  index,
  count,
  segment,
  source,
  sourceIndex,
  url,
  showFocus,
  disabled,
  onTyping,
  onChange,
  onMove,
  onRemove,
  onPreview
}: {
  index: number
  count: number
  segment: EditSegment
  source: EditSource
  sourceIndex: number
  url: string | null
  showFocus: boolean
  disabled: boolean
  /** Words as they are typed, for the preview; null once the field is left. */
  onTyping: (text: string | null) => void
  onChange: (patch: Partial<EditSegment>) => void
  onMove: (by: -1 | 1) => void
  onRemove: () => void
  onPreview: () => void
}) {
  const id = useId()
  // Typed here, saved on blur (saving trims); a caption changed elsewhere shows.
  const [caption, setCaption] = useState(segment.caption)
  const [saved, setSaved] = useState(segment.caption)
  if (saved !== segment.caption) {
    setSaved(segment.caption)
    setCaption(segment.caption)
  }
  const duration = source.durationSeconds ?? 0
  const length = segmentSeconds(segment)

  return (
    <li className="border-border bg-surface flex gap-3 rounded-xl border p-2.5">
      <button
        type="button"
        onClick={onPreview}
        className={cn(
          'bg-background relative h-24 w-16 shrink-0 overflow-hidden rounded-lg sm:h-28 sm:w-20',
          FOCUS_RING
        )}
        title="Preview from this moment"
      >
        {url ? (
          source.kind === 'video' ? (
            <video
              key={`${url}-${segment.start}`}
              src={`${url}#t=${segment.start}`}
              preload="metadata"
              muted
              playsInline
              className="h-full w-full object-cover"
              style={{ objectPosition: `${segment.focusX * 100}% 50%` }}
            />
          ) : (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={url}
              alt=""
              className="h-full w-full object-cover"
              style={{ objectPosition: `${segment.focusX * 100}% 50%` }}
            />
          )
        ) : null}
        <span className="absolute top-1 left-1 rounded bg-black/60 px-1 text-[10px] font-semibold text-white">
          {index + 1}
        </span>
        <Play
          aria-hidden
          className="absolute right-1 bottom-1 h-3.5 w-3.5 text-white drop-shadow"
        />
      </button>

      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-muted inline-flex min-w-0 items-center gap-1 text-xs">
            {source.kind === 'video' ? (
              <Film aria-hidden className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <ImageIcon aria-hidden className="h-3.5 w-3.5 shrink-0" />
            )}
            <span className="truncate">{sourceLabel(source, sourceIndex)}</span>
            <span className="text-foreground font-medium tabular-nums">
              · {seconds1(length)}
            </span>
          </span>
          <span className="ml-auto flex items-center gap-0.5">
            <IconButton
              label="Move up"
              disabled={disabled || index === 0}
              onClick={() => onMove(-1)}
            >
              <ArrowUp className="h-3.5 w-3.5" />
            </IconButton>
            <IconButton
              label="Move down"
              disabled={disabled || index === count - 1}
              onClick={() => onMove(1)}
            >
              <ArrowDown className="h-3.5 w-3.5" />
            </IconButton>
            <IconButton
              label="Remove moment"
              disabled={disabled}
              onClick={onRemove}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </IconButton>
          </span>
        </div>

        <input
          id={`${id}-caption`}
          aria-label={`Words on screen for moment ${index + 1}`}
          value={caption}
          maxLength={CAPTION_MAX_CHARS}
          disabled={disabled}
          placeholder="Words on screen (optional)"
          onChange={e => {
            setCaption(e.target.value)
            onTyping(e.target.value)
          }}
          onBlur={() => {
            onTyping(null)
            if (caption !== segment.caption) onChange({ caption })
          }}
          className={cn(FIELD_CLASS, 'h-8 py-0 text-sm')}
        />

        <div className="grid gap-2 @md:grid-cols-[minmax(0,1fr)_auto]">
          {source.kind === 'video' ? (
            <TrimRange
              duration={duration}
              start={segment.start}
              end={segment.end}
              disabled={disabled}
              onChange={(start, end) => onChange({ start, end })}
            />
          ) : (
            <label className="text-muted flex items-center gap-2 text-xs">
              Shows for
              <input
                type="range"
                min={SEGMENT_MIN_SECONDS}
                max={8}
                step={0.1}
                value={length}
                disabled={disabled}
                onChange={e =>
                  onChange({ start: 0, end: Number(e.target.value) })
                }
                className="accent-accent w-32"
              />
              <span className="text-foreground tabular-nums">
                {seconds1(length)}
              </span>
            </label>
          )}
          {index > 0 && (
            <Select
              aria-label={`Transition into moment ${index + 1}`}
              value={segment.transition}
              disabled={disabled}
              onChange={e =>
                onChange({ transition: e.target.value as EditTransition })
              }
              className="h-8 py-0 text-xs"
              wrapperClassName="w-28"
            >
              {EDIT_TRANSITIONS.map(t => (
                <option key={t} value={t}>
                  {TRANSITION_LABEL[t]} in
                </option>
              ))}
            </Select>
          )}
        </div>
        {showFocus && (
          <label className="text-muted flex items-center gap-2 text-xs">
            Keep in frame
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={segment.focusX}
              disabled={disabled}
              onChange={e => onChange({ focusX: Number(e.target.value) })}
              className="accent-accent w-32"
            />
            <span className="tabular-nums">
              {segment.focusX < 0.35
                ? 'left'
                : segment.focusX > 0.65
                  ? 'right'
                  : 'centre'}
            </span>
          </label>
        )}
      </div>
    </li>
  )
}

function IconButton({
  label,
  disabled,
  onClick,
  children
}: {
  label: string
  disabled: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'text-muted hover:text-foreground hover:bg-surface-hover inline-flex h-7 w-7 items-center justify-center rounded-md disabled:cursor-not-allowed disabled:opacity-40',
        FOCUS_RING
      )}
    >
      {children}
    </button>
  )
}

/** Where a moment starts and ends in its clip: two handles on one bar. */
function TrimRange({
  duration,
  start,
  end,
  disabled,
  onChange
}: {
  duration: number
  start: number
  end: number
  disabled: boolean
  onChange: (start: number, end: number) => void
}) {
  const step = duration > 120 ? 0.5 : 0.1
  const pct = (n: number) => `${(n / Math.max(duration, 0.1)) * 100}%`
  const thumb =
    'pointer-events-none absolute inset-0 h-5 w-full appearance-none bg-transparent [&::-webkit-slider-thumb]:pointer-events-auto [&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:w-2.5 [&::-webkit-slider-thumb]:cursor-ew-resize [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-sm [&::-webkit-slider-thumb]:bg-accent [&::-moz-range-thumb]:pointer-events-auto [&::-moz-range-thumb]:h-4 [&::-moz-range-thumb]:w-2.5 [&::-moz-range-thumb]:cursor-ew-resize [&::-moz-range-thumb]:rounded-sm [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-accent'
  return (
    <div className="min-w-0">
      <div className="relative h-5">
        <div className="bg-border absolute top-1/2 h-1.5 w-full -translate-y-1/2 rounded-full" />
        <div
          className="bg-accent/50 absolute top-1/2 h-1.5 -translate-y-1/2 rounded-full"
          style={{
            left: pct(start),
            width: `calc(${pct(end)} - ${pct(start)})`
          }}
        />
        <input
          type="range"
          aria-label="Start"
          min={0}
          max={duration}
          step={step}
          value={start}
          disabled={disabled}
          onChange={e => {
            const value = Math.min(
              Number(e.target.value),
              end - SEGMENT_MIN_SECONDS
            )
            onChange(value, Math.min(end, value + SEGMENT_MAX_SECONDS))
          }}
          className={thumb}
        />
        <input
          type="range"
          aria-label="End"
          min={0}
          max={duration}
          step={step}
          value={end}
          disabled={disabled}
          onChange={e => {
            const value = Math.max(
              Number(e.target.value),
              start + SEGMENT_MIN_SECONDS
            )
            onChange(Math.max(start, value - SEGMENT_MAX_SECONDS), value)
          }}
          className={thumb}
        />
      </div>
      <p className="text-muted mt-0.5 flex justify-between text-[11px] tabular-nums">
        <span>{clockTenths(start)}</span>
        <span>of {clock(duration)}</span>
        <span>{clockTenths(end)}</span>
      </p>
    </div>
  )
}

/**
 * How each transition brings its moment in, in the preview, and what the
 * moment going out does meanwhile (it stays under the one coming in), as
 * ffmpeg's xfade joins them in the video (./render.ts, XFADE_OF).
 */
const ENTRANCE: Record<EditTransition, Keyframe[] | null> = {
  cut: null,
  fade: [{ opacity: 0 }, { opacity: 1 }],
  slide: [{ transform: 'translateX(100%)' }, { transform: 'translateX(0)' }],
  zoom: [
    { opacity: 0, transform: `scale(${ZOOM_IN_FROM})` },
    { opacity: 1, transform: 'scale(1)' }
  ],
  wipe: [{ clipPath: 'inset(0 0 0 100%)' }, { clipPath: 'inset(0 0 0 0)' }]
}
const EXIT: Partial<Record<EditTransition, Keyframe[]>> = {
  slide: [{ transform: 'translateX(0)' }, { transform: 'translateX(-100%)' }]
}
/**
 * About how far the renderer's ducking (musicFilter) lowers the music under
 * the clips' own sound: some 12 dB under speech.
 */
const MUSIC_UNDER_SOUND = 0.25
/** The blurred backdrop is drawn this much smaller than the frame, as the renderer does. */
const BACKDROP_SHRINK = 20

/** A moment's words fading in and out as captionTiming has them (offsets kept in order). */
function captionFades(
  seconds: number,
  into: boolean,
  out: boolean
): Keyframe[] {
  const { inAt, outAt } = captionTiming(seconds, into, out)
  const at = (t: number) => Math.min(1, Math.max(0, t / seconds))
  const frames: Array<[number, number]> = [
    [0, 0],
    [at(inAt), 0],
    [at(inAt + CAPTION_FADE_S), 1]
  ]
  if (outAt === null) frames.push([1, 1])
  else frames.push([at(outAt), 1], [at(outAt + CAPTION_FADE_S), 0])
  let last = 0
  return frames.map(([offset, opacity]) => {
    last = Math.max(last, offset)
    return { offset: last, opacity }
  })
}

/**
 * Plays the edit from the files as the server renders it: each moment's
 * file shown and played from its start, the next coming in over the last
 * TRANSITION_SECONDS of it as its transition has it, the words timed and
 * coloured as in the video, photos panned, clips of another shape over a
 * blurred copy of themselves, and the music faded and lowered under the
 * clips' own sound. Two moments of one clip in a row join with a cut here
 * (one player per file), and the words are set in the app's typeface.
 */
function PlanPreview({
  plan,
  sourceUrls,
  customMusicUrl,
  captionColors,
  jumpTo
}: {
  plan: EditPlan
  sourceUrls: Record<string, string>
  customMusicUrl: string | null
  captionColors: CaptionColors
  jumpTo: { index: number; nonce: number } | null
}) {
  const [playing, setPlaying] = useState(false)
  const [index, setIndex] = useState(0)
  const [elapsed, setElapsed] = useState(0)
  /** The file whose moment is going out under the one coming in. */
  const [leaving, setLeaving] = useState<string | null>(null)
  const layers = useRef(new Map<string, HTMLDivElement>())
  const videos = useRef(new Map<string, HTMLVideoElement>())
  const backdrops = useRef(new Map<string, HTMLCanvasElement>())
  const audio = useRef<HTMLAudioElement>(null)
  const words = useRef<HTMLSpanElement>(null)
  const momentStarted = useRef(0)
  const frame = useRef<number | null>(null)
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const segments = plan.segments
  const segment = segments[Math.min(index, segments.length - 1)]
  const sources = useMemo(
    () => new Map(plan.sources.map(s => [s.id, s])),
    [plan.sources]
  )
  const source = segment ? sources.get(segment.sourceId) : undefined
  const total = planSeconds(plan)
  const before = useMemo(
    () =>
      segments
        .slice(0, index)
        .reduce(
          (sum, s, i) =>
            sum +
            segmentSeconds(s) -
            (i + 1 < segments.length && segments[i + 1]!.transition !== 'cut'
              ? TRANSITION_SECONDS
              : 0),
          0
        ),
    [segments, index]
  )
  const musicUrl =
    customMusicUrl ??
    (plan.music.trackId ? musicTrackUrl(plan.music.trackId) : null)
  const { width: W, height: H } = ASPECT_SIZE[plan.aspect]
  const blurred = plan.fit !== 'fill'

  /** A file's blurred backdrop, drawn small from its picture as it now is. */
  const paint = useCallback(
    (sourceId: string) => {
      const canvas = backdrops.current.get(sourceId)
      const media =
        videos.current.get(sourceId) ??
        (layers.current
          .get(sourceId)
          ?.querySelector('img[data-pan]') as HTMLImageElement | null)
      const context = canvas?.getContext('2d')
      if (!canvas || !media || !context) return
      const w =
        media instanceof HTMLVideoElement ? media.videoWidth : media.naturalWidth
      const h =
        media instanceof HTMLVideoElement
          ? media.videoHeight
          : media.naturalHeight
      if (!w || !h) return
      const scale = Math.max(canvas.width / w, canvas.height / h)
      const sw = canvas.width / scale
      const sh = canvas.height / scale
      context.drawImage(
        media,
        (w - sw) / 2,
        (h - sh) / 2,
        sw,
        sh,
        0,
        0,
        canvas.width,
        canvas.height
      )
    },
    []
  )

  const stop = useCallback(() => {
    setPlaying(false)
    if (frame.current) cancelAnimationFrame(frame.current)
    frame.current = null
    if (leaveTimer.current) clearTimeout(leaveTimer.current)
    setLeaving(null)
    for (const v of videos.current.values()) v.pause()
    audio.current?.pause()
    // A transition under way ends; a photo's pan holds where it is.
    for (const layer of layers.current.values()) {
      for (const a of layer.getAnimations()) a.finish()
      for (const a of layer.getAnimations({ subtree: true })) a.pause()
    }
  }, [])

  /**
   * Shows moment `i` from its start, playing when asked. `flowing`: the
   * moment before plays on under it for its transition.
   */
  const enter = useCallback(
    (i: number, play: boolean, flowing = false) => {
      const s = segments[i]
      if (!s) return
      const src = sources.get(s.sourceId)
      const prev = flowing ? segments[i - 1] : undefined
      const out =
        prev && s.transition !== 'cut' && prev.sourceId !== s.sourceId
          ? prev.sourceId
          : null
      if (leaveTimer.current) clearTimeout(leaveTimer.current)
      setLeaving(out)
      if (out) {
        leaveTimer.current = setTimeout(() => {
          videos.current.get(out)?.pause()
          setLeaving(null)
        }, TRANSITION_SECONDS * 1000)
      }
      setIndex(i)
      setElapsed(0)
      momentStarted.current = performance.now()
      for (const [sourceId, v] of videos.current) {
        if (sourceId !== s.sourceId && sourceId !== out) v.pause()
      }
      for (const [sourceId, layer] of layers.current) {
        if (sourceId === out) continue
        for (const a of layer.getAnimations({ subtree: true })) a.cancel()
      }
      const video = videos.current.get(s.sourceId)
      if (video && src?.kind === 'video') {
        video.currentTime = s.start
        video.muted = !(plan.originalAudio && src.hasAudio)
        if (play) void video.play().catch(() => {})
      }
      const layer = layers.current.get(s.sourceId)
      if (layer && out) {
        const timing = {
          duration: TRANSITION_SECONDS * 1000,
          easing: 'linear'
        }
        const entrance = ENTRANCE[s.transition]
        if (entrance) layer.animate(entrance, timing)
        const exit = EXIT[s.transition]
        if (exit) layers.current.get(out)?.animate(exit, timing)
      }
      const img = layer?.querySelector('img[data-pan]')
      const pan =
        src?.kind === 'image' && plan.fit === 'fill'
          ? photoPan(plan.aspect, src, s.focusX, i % 2 === 0 ? 1 : -1)
          : null
      if (img && pan && play) {
        img.animate(
          [
            { transform: `translateX(${(-pan.from / pan.width) * 100}%)` },
            { transform: `translateX(${(-pan.to / pan.width) * 100}%)` }
          ],
          { duration: segmentSeconds(s) * 1000, fill: 'forwards' }
        )
      }
    },
    [segments, sources, plan.originalAudio, plan.fit, plan.aspect]
  )

  // Steps the preview: near a moment's end the next comes in over it; the
  // last ends it. The music follows the video's time.
  useEffect(() => {
    if (!playing) return
    const tick = () => {
      const s = segments[index]
      if (!s) return stop()
      const src = sources.get(s.sourceId)
      const video = videos.current.get(s.sourceId)
      const local =
        src?.kind === 'video' && video
          ? video.currentTime - s.start
          : (performance.now() - momentStarted.current) / 1000
      setElapsed(Math.max(0, local))
      if (blurred && src?.kind === 'video') paint(s.sourceId)
      const a = audio.current
      if (a && musicUrl) {
        const at = before + Math.max(0, local)
        const fade = Math.min(
          1,
          at / MUSIC_FADE_IN_S,
          Math.max(0, total - at) / MUSIC_FADE_OUT_S
        )
        const under =
          plan.originalAudio && src?.kind === 'video' && src.hasAudio
            ? MUSIC_UNDER_SOUND
            : 1
        a.volume = Math.min(1, Math.max(0, plan.music.volume * under * fade))
      }
      const next = segments[index + 1]
      const overlap =
        next && next.transition !== 'cut' ? TRANSITION_SECONDS : 0
      if (local >= segmentSeconds(s) - overlap - 0.02) {
        if (next) enter(index + 1, true, true)
        else {
          stop()
          return
        }
      }
      frame.current = requestAnimationFrame(tick)
    }
    frame.current = requestAnimationFrame(tick)
    return () => {
      if (frame.current) cancelAnimationFrame(frame.current)
    }
  }, [
    playing,
    index,
    segments,
    sources,
    enter,
    stop,
    paint,
    blurred,
    musicUrl,
    before,
    total,
    plan.music.volume,
    plan.originalAudio
  ])

  // Music follows play and pause.
  useEffect(() => {
    const a = audio.current
    if (!a) return
    a.volume = Math.min(1, Math.max(0, plan.music.volume))
    if (playing && musicUrl) {
      if (a.duration) a.currentTime = before % a.duration
      void a.play().catch(() => {})
    } else a.pause()
    // `before` is read when play starts, not followed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, musicUrl, plan.music.volume])

  // The words come and go as the video times them, while it plays.
  useEffect(() => {
    const el = words.current
    const s = segments[index]
    if (!el || !s || !playing) return
    const next = segments[index + 1]
    const fades = el.animate(
      captionFades(
        segmentSeconds(s),
        index > 0 && s.transition !== 'cut',
        Boolean(next && next.transition !== 'cut')
      ),
      { duration: segmentSeconds(s) * 1000, fill: 'forwards' }
    )
    return () => fades.cancel()
  }, [index, playing, segments])

  // A moment picked in the list plays from its start, once per pick.
  const jumped = useRef(0)
  useEffect(() => {
    if (!jumpTo || jumpTo.nonce === jumped.current) return
    jumped.current = jumpTo.nonce
    enter(jumpTo.index, true)
    setPlaying(true)
  }, [jumpTo, enter])

  // A trim changed while stopped shows the moment as it now starts (not
  // words being typed: those leave the picture where it is).
  const starts = segments.map(s => `${s.sourceId}@${s.start}`).join()
  useEffect(() => {
    if (playing) return
    const i = Math.min(index, Math.max(0, segments.length - 1))
    const s = segments[i]
    const video = s ? videos.current.get(s.sourceId) : undefined
    if (s && video) video.currentTime = s.start
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [starts])

  // A new look while stopped: photos back in place, backdrops drawn again.
  useEffect(() => {
    if (playing) return
    for (const layer of layers.current.values()) {
      for (const a of layer.getAnimations({ subtree: true })) a.cancel()
    }
    if (blurred) for (const id of sources.keys()) paint(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan.fit, plan.aspect, blurred, paint, sources])

  useEffect(() => stop, [stop])

  const layout = CAPTION_LAYOUT[plan.aspect]
  const caption = segment?.caption ?? ''
  const box = captionBox(plan, source, caption)
  const bold = plan.captionStyle === 'bold'
  const font =
    layout.fontSize * 100 * (bold ? CAPTION_TYPE.bold : 1) * box.scale
  const [lead, emphasis] = bold ? splitEmphasis(caption) : [caption, '']
  const shown = Math.min(total, before + elapsed)
  /** The moment each file shows now: the one playing, or the one going out. */
  const momentOf = (sourceId: string) =>
    sourceId === segment?.sourceId
      ? { s: segment, i: index }
      : sourceId === leaving && index > 0
        ? { s: segments[index - 1]!, i: index - 1 }
        : null

  return (
    <div>
      <div
        className="relative mx-auto w-full overflow-hidden rounded-xl bg-black shadow-sm"
        style={{
          aspectRatio: ASPECT_RATIO[plan.aspect],
          maxHeight: '28rem',
          maxWidth:
            plan.aspect === '9:16'
              ? '15.75rem'
              : plan.aspect === '1:1'
                ? '28rem'
                : undefined,
          containerType: 'inline-size'
        }}
      >
        {plan.sources.map(src => {
          const url = sourceUrls[src.id]
          const active = src.id === segment?.sourceId
          const moment = momentOf(src.id)
          const band = plan.fit === 'zoom' ? zoomBand(plan.aspect, src) : null
          const fit = band
            ? 'object-cover'
            : plan.fit === 'fill'
              ? 'object-cover'
              : 'object-contain'
          const position = moment
            ? `${moment.s.focusX * 100}% 50%`
            : '50% 50%'
          // Zoom lays the clip across the frame's middle, as the renderer does.
          const placed = band
            ? {
                position: 'absolute' as const,
                left: 0,
                top: `${band.top * 100}%`,
                height: `${(band.bottom - band.top) * 100}%`
              }
            : {}
          // Fill draws a photo a little larger than the frame, to pan it.
          const pan =
            src.kind === 'image' && plan.fit === 'fill'
              ? photoPan(
                  plan.aspect,
                  src,
                  moment?.s.focusX ?? 0.5,
                  (moment?.i ?? 0) % 2 === 0 ? 1 : -1
                )
              : null
          return (
            <div
              key={src.id}
              ref={el => {
                if (el) layers.current.set(src.id, el)
                else layers.current.delete(src.id)
              }}
              className={cn(
                'absolute inset-0 overflow-hidden',
                active
                  ? 'z-10 opacity-100'
                  : src.id === leaving
                    ? 'z-[5] opacity-100'
                    : 'z-0 opacity-0'
              )}
            >
              {blurred && (
                <canvas
                  ref={el => {
                    if (el) backdrops.current.set(src.id, el)
                    else backdrops.current.delete(src.id)
                  }}
                  width={Math.round(W / BACKDROP_SHRINK)}
                  height={Math.round(H / BACKDROP_SHRINK)}
                  aria-hidden
                  className="absolute inset-0 h-full w-full scale-110"
                  style={{ filter: 'blur(3cqw) brightness(0.88)' }}
                />
              )}
              {url &&
                (src.kind === 'video' ? (
                  <video
                    ref={el => {
                      if (el) videos.current.set(src.id, el)
                      else videos.current.delete(src.id)
                    }}
                    src={url}
                    preload="auto"
                    playsInline
                    muted
                    onLoadedData={() => blurred && paint(src.id)}
                    onSeeked={() => blurred && paint(src.id)}
                    className={cn('relative h-full w-full', fit)}
                    style={{ objectPosition: position, ...placed }}
                  />
                ) : (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    data-pan
                    src={url}
                    alt=""
                    onLoad={() => blurred && paint(src.id)}
                    className={cn(
                      'relative max-w-none',
                      pan ? '' : cn('h-full w-full', fit)
                    )}
                    style={
                      pan
                        ? {
                            position: 'absolute',
                            left: 0,
                            top: `${-pan.top * 100}%`,
                            width: `${pan.width * 100}%`,
                            height: `${pan.height * 100}%`,
                            transform: `translateX(${(-(pan.from + pan.to) / 2 / pan.width) * 100}%)`
                          }
                        : { objectPosition: position, ...placed }
                    }
                  />
                ))}
            </div>
          )
        })}
        {caption && (
          <div
            className={cn(
              'pointer-events-none absolute inset-x-0 z-20 flex flex-col items-center',
              box.align === 'start'
                ? 'justify-start'
                : box.align === 'center'
                  ? 'justify-center'
                  : 'justify-end'
            )}
            style={{
              top: `${box.top * 100}%`,
              height: `${(box.bottom - box.top) * 100}%`
            }}
          >
            <span
              ref={words}
              key={`${segment?.id}-${caption}`}
              className="text-center font-extrabold"
              style={{
                maxWidth: `${layout.maxWidth * 100}cqw`,
                fontSize: `${font}cqw`,
                ...(bold
                  ? {
                      display: 'flex',
                      flexWrap: 'wrap',
                      justifyContent: 'center',
                      color: '#ffffff',
                      lineHeight: CAPTION_TYPE.boldLineHeight,
                      textShadow: `0 ${font * 0.06}cqw ${font * 0.35}cqw rgba(0,0,0,0.75)`
                    }
                  : {
                      display: 'block',
                      backgroundColor: captionColors.box,
                      color: captionColors.ink,
                      lineHeight: CAPTION_TYPE.pillLineHeight,
                      borderRadius: `${font * CAPTION_TYPE.pillRadius}cqw`,
                      padding: `${font * CAPTION_TYPE.pillPadY}cqw ${font * CAPTION_TYPE.pillPadX}cqw`
                    })
              }}
            >
              {lead}
              {emphasis ? (
                <span
                  style={{
                    color: captionColors.accent,
                    marginLeft: `${font * 0.25}cqw`
                  }}
                >
                  {emphasis}
                </span>
              ) : null}
            </span>
          </div>
        )}
        {!segment && (
          <p className="absolute inset-0 z-20 flex items-center justify-center p-4 text-center text-xs text-white/70">
            Add a moment to preview the video.
          </p>
        )}
      </div>
      {musicUrl && <audio ref={audio} src={musicUrl} loop preload="auto" />}
      <div className="mt-2 flex items-center gap-2">
        <Button
          variant="secondary"
          size="sm"
          disabled={!segment}
          onClick={() => {
            if (playing) stop()
            else {
              enter(
                index >= segments.length - 1 && elapsed > 0 ? 0 : index,
                true
              )
              setPlaying(true)
            }
          }}
          aria-label={playing ? 'Pause preview' : 'Play preview'}
        >
          {playing ? (
            <Pause aria-hidden className="h-3.5 w-3.5" />
          ) : (
            <Play aria-hidden className="h-3.5 w-3.5" />
          )}
          {playing ? 'Pause' : 'Play'}
        </Button>
        <button
          type="button"
          aria-label="Back to the start"
          title="Back to the start"
          disabled={!segment}
          onClick={() => {
            stop()
            enter(0, false)
          }}
          className={cn(
            'text-muted hover:text-foreground inline-flex h-8 w-8 items-center justify-center rounded-md disabled:opacity-40',
            FOCUS_RING
          )}
        >
          <RotateCcw className="h-3.5 w-3.5" />
        </button>
        <div className="bg-border h-1.5 min-w-0 flex-1 overflow-hidden rounded-full">
          <div
            className="bg-accent h-full"
            style={{
              width: `${total > 0 ? Math.min(100, (shown / total) * 100) : 0}%`
            }}
          />
        </div>
        <span className="text-muted shrink-0 text-[11px] tabular-nums">
          {clock(shown)} / {clock(total)}
        </span>
        {source && !sourceUrls[source.id] && (
          <Loader2
            aria-hidden
            className="text-muted h-3.5 w-3.5 animate-spin"
          />
        )}
      </div>
    </div>
  )
}
