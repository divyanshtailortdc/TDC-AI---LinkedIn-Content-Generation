'use client'

import { SkillPicker } from '@/components/skills/skill-picker'
import { cn } from '@/lib/cn'
import { FORMATS, formatOf, isFormatId } from '@/lib/formats'
import { postContentTypes, type SkillTarget } from '@/lib/skill-library'
import { showToast } from '@/components/toast-notification'
import { FIELD_CLASS, TextArea } from '@/components/ui/field'
import { useAnchoredPanel } from '@/components/ui/floating'
import { formatAbsoluteDate, formatAbsoluteDateTime } from '@/lib/format-date'
import { FormDialog } from '@/components/form-dialog'
import {
  MAX_PICKED_VERSIONS,
  versionList,
  versionOriginLabel,
  type PostVersionSummary,
  type PostVersionText
} from '@/lib/post-version-meta'
import {
  AlignLeft,
  Check,
  ChevronDown,
  History,
  Layers,
  Loader2,
  Search,
  Type,
  Wand2,
  X,
  type LucideIcon
} from 'lucide-react'
import { useEffect, useId, useRef, useState, type RefObject } from 'react'
import type { MediaPostPart } from '~/lib/media-upload/drafts'
import { uploadedMediaOf } from '~/lib/media-upload/rules'
import {
  loadPostVersions,
  loadPostVersionText,
  regenerateMediaPost,
  regeneratePost
} from './actions'
import type { PostDetail } from './posts-client'

/** Shuts a popover on a click outside `wrapper` or on Escape, while open. */
function useDismiss(
  open: boolean,
  setOpen: (open: boolean) => void,
  wrapper: RefObject<HTMLElement | null>
) {
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (!wrapper.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open, setOpen, wrapper])
}

/** The toast line after a new version is written. */
function savedAsVersion(post: PostDetail): string {
  return post.versionNumber
    ? `Saved as Version ${post.versionNumber}. The earlier ones stay in the version list.`
    : 'The earlier version stays in the version list.'
}

/** What a post's Regenerate writes, for its skill picker. */
function regenerateTarget(post: PostDetail, uploaded = false): SkillTarget {
  const script =
    !uploaded && !!post.formatId && isFormatId(post.formatId)
      ? FORMATS[post.formatId].structure === 'script'
      : false
  return {
    contentTypes: uploaded ? ['post'] : postContentTypes(post.mediaFormat, { script }),
    platforms: [post.platform]
  }
}

const MEDIA_PART_CHOICES: Array<{
  part: MediaPostPart
  label: string
  description: string
  icon: LucideIcon
}> = [
  {
    part: 'hook',
    label: 'Regenerate hook',
    description: 'A new opening. The body, question and hashtags stay.',
    icon: Type
  },
  {
    part: 'body',
    label: 'Regenerate body',
    description: 'New wording after the hook. The rest stays.',
    icon: AlignLeft
  },
  {
    part: 'post',
    label: 'Regenerate entire post',
    description: 'A fresh take on all of it, hashtags included.',
    icon: Wand2
  }
]

const MEDIA_PART_DONE: Record<MediaPostPart, string> = {
  hook: 'New hook written',
  body: 'New body written',
  post: 'New version written'
}

const VERSION_PAGE_SIZE = 8

type PartChoice = (typeof MEDIA_PART_CHOICES)[number]

/**
 * What Regenerate offers on a post written from an idea, as on one made from
 * media; a thread's hook is its first post and its body the posts after it.
 */
function ideaPartChoices(thread: boolean): PartChoice[] {
  return [
    thread
      ? {
          part: 'hook',
          label: 'Regenerate first post',
          description: 'A new opening post. The posts after it stay.',
          icon: Type
        }
      : {
          part: 'hook',
          label: 'Regenerate hook',
          description: 'A new opening. The body, call to action and hashtags stay.',
          icon: Type
        },
    thread
      ? {
          part: 'body',
          label: 'Regenerate the rest',
          description: 'New posts after the first. The first post stays.',
          icon: AlignLeft
        }
      : {
          part: 'body',
          label: 'Regenerate body',
          description: 'New wording after the hook. The rest stays.',
          icon: AlignLeft
        },
    {
      part: 'post',
      label: thread ? 'Regenerate entire thread' : 'Regenerate entire post',
      description: 'A new version of all of it, from its idea.',
      icon: Wand2
    }
  ]
}

/** The parts a Regenerate panel offers, each a button that starts it. */
function PartChoiceList({
  choices,
  onPick
}: {
  choices: PartChoice[]
  onPick: (part: MediaPostPart) => void
}) {
  return (
    <ul className="space-y-1">
      {choices.map(choice => (
        <li key={choice.part}>
          <button
            type="button"
            onClick={() => onPick(choice.part)}
            className="hover:border-accent/40 hover:bg-surface-hover focus-visible:ring-foreground/30 block w-full cursor-pointer rounded-lg border border-transparent px-2.5 py-1.5 text-left transition-colors focus-visible:ring-2 focus-visible:outline-none"
          >
            <span className="text-foreground flex items-center gap-1.5 text-xs font-semibold">
              <choice.icon aria-hidden className="text-accent h-3.5 w-3.5" />
              {choice.label}
            </span>
            <span className="text-muted mt-0.5 block pl-5 text-[11px] leading-snug">
              {choice.description}
            </span>
          </button>
        </li>
      ))}
    </ul>
  )
}

/**
 * Regenerate for a post made from uploaded media (Create from media), which
 * has no idea to write again from: its hook, its body or the whole post is
 * written again from what the AI saw in the media, and only that part
 * changes. The video or image stays attached. The version it replaces is
 * kept, and can be put back in use from the version switcher.
 */
export function MediaRegenerateControl({
  post,
  onDone,
  disabled,
  confirmStart,
  onBusyChange,
  buttonClassName
}: {
  post: PostDetail
  onDone: (post: PostDetail) => void
  disabled?: boolean
  /** Asked before writing; false leaves the post as it is. */
  confirmStart?: () => boolean
  /** Told when writing starts and when it ends, however it ends. */
  onBusyChange?: (busy: boolean) => void
  /** The button's look, to match the toolbar it sits in. */
  buttonClassName?: string
}) {
  const [open, setOpen] = useState(false)
  const [instruction, setInstruction] = useState('')
  const [running, setRunning] = useState<MediaPostPart | null>(null)
  const [skillIds, setSkillIds] = useState<string[] | null>(null)
  const wrapper = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const panelId = useId()
  useDismiss(open, setOpen, wrapper)
  // Fixed to the button, so the card's own scroll box cannot clip it.
  const position = useAnchoredPanel(open, button, panel, { align: 'end' })

  const media = uploadedMediaOf(post.payload)
  if (!media) return null

  const run = async (part: MediaPostPart) => {
    // Declined: the panel stays open with the instruction.
    if (confirmStart && !confirmStart()) return
    setOpen(false)
    setRunning(part)
    onBusyChange?.(true)
    try {
      const res = await regenerateMediaPost(post.id, part, instruction, skillIds)
      if (res.success && res.post) {
        onDone(res.post)
        setInstruction('')
        setSkillIds(null)
        const wasScheduled = post.publication?.status === 'scheduled'
        const backToReview =
          post.status === 'approved' && res.post.status !== 'approved'
        showToast({
          type: 'success',
          title: MEDIA_PART_DONE[part],
          message: [
            wasScheduled
              ? 'Its scheduled publishing was called off: approve it and schedule it again.'
              : backToReview
                ? 'Approve it again once it reads right.'
                : null,
            savedAsVersion(res.post)
          ]
            .filter(Boolean)
            .join(' ')
        })
      } else {
        showToast({
          type: 'error',
          title: 'Not regenerated',
          message:
            (!res.success && res.error) ||
            'The new text could not be written.'
        })
      }
    } catch (err: any) {
      showToast({
        type: 'error',
        title: 'Not regenerated',
        message: err?.message || 'The new text could not be written.'
      })
    } finally {
      setRunning(null)
      onBusyChange?.(false)
    }
  }

  return (
    <div className="relative" ref={wrapper}>
      <button
        ref={button}
        type="button"
        onClick={() => setOpen(o => !o)}
        disabled={disabled || running !== null}
        aria-expanded={open}
        aria-controls={panelId}
        aria-haspopup="dialog"
        className={cn(
          buttonClassName ??
            'text-muted hover:text-foreground inline-flex cursor-pointer items-center gap-2 text-sm font-medium',
          'disabled:cursor-wait disabled:opacity-60'
        )}
      >
        {running ? (
          <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" />
        ) : (
          <Wand2 aria-hidden className="h-3.5 w-3.5" />
        )}
        <span>
          {running === 'hook'
            ? 'Writing hook…'
            : running === 'body'
              ? 'Writing body…'
              : running
                ? 'Writing…'
                : 'Regenerate'}
        </span>
        {!running && (
          <ChevronDown aria-hidden className="text-muted h-3 w-3" />
        )}
      </button>
      {open && (
        <div
          id={panelId}
          role="dialog"
          aria-label="Regenerate part of this post"
          ref={panel}
          style={position}
          className="border-border bg-surface z-50 w-80 max-w-[calc(100vw-1rem)] rounded-xl border p-3 shadow-lg"
        >
          <label
            htmlFor={`${panelId}-instruction`}
            className="text-foreground mb-1 block text-xs font-semibold"
          >
            What to change{' '}
            <span className="text-muted font-normal">· Optional</span>
          </label>
          <TextArea
            id={`${panelId}-instruction`}
            value={instruction}
            onChange={e => setInstruction(e.target.value)}
            maxLength={1000}
            rows={2}
            autoFocus
            placeholder="e.g. Shorter. Lead with the problem. Less salesy."
            maxRows={8}
            className="bg-surface-hover p-2 text-xs leading-relaxed"
          />
          <SkillPicker
            className="mt-2"
            target={regenerateTarget(post, true)}
            value={skillIds}
            onChange={setSkillIds}
            usedBefore={post.skillsUsed}
            goalIds={post.skillGoalIds}
          />
          <p className="text-muted mt-2 mb-1.5 text-[11px]">
            Only the part you pick is written again. Your {media.kind} stays
            attached.
          </p>
          <PartChoiceList
            choices={MEDIA_PART_CHOICES}
            onPick={part => void run(part)}
          />
          <div className="mt-2 flex justify-end">
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="text-muted hover:text-foreground h-7 cursor-pointer rounded-lg px-2.5 text-xs font-medium"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

/**
 * "Regenerate": a new version of the post from its idea, with what the
 * reviewer wants changed, or just another take. The version it replaces is
 * kept, and can be put back in use from the version switcher.
 */
export function RegenerateControl({
  post,
  onDone,
  disabled,
  confirmStart,
  onBusyChange,
  buttonClassName
}: {
  post: PostDetail
  onDone: (post: PostDetail) => void
  disabled?: boolean
  /** Asked before writing; false leaves the post as it is. */
  confirmStart?: () => boolean
  /** Told when writing starts and when it ends, however it ends. */
  onBusyChange?: (busy: boolean) => void
  /** The button's look, to match the toolbar it sits in. */
  buttonClassName?: string
}) {
  const [open, setOpen] = useState(false)
  const [instruction, setInstruction] = useState('')
  const [running, setRunning] = useState<MediaPostPart | null>(null)
  const [skillIds, setSkillIds] = useState<string[] | null>(null)
  const wrapper = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const panelId = useId()
  useDismiss(open, setOpen, wrapper)
  // Fixed to the button, so the card's own scroll box cannot clip it.
  const position = useAnchoredPanel(open, button, panel, { align: 'end' })

  if (!post.ideaId) return null

  // A video script is written again as a whole; anything else part by part.
  const structure = FORMATS[formatOf(post.formatId)].structure
  const thread = structure === 'thread'
  const choices = structure === 'script' ? null : ideaPartChoices(thread)

  const run = async (part: MediaPostPart) => {
    // Declined: the panel stays open with the instruction.
    if (confirmStart && !confirmStart()) return
    setOpen(false)
    setRunning(part)
    onBusyChange?.(true)
    try {
      const res = await regeneratePost(post.id, instruction, skillIds, part)
      if (res.success && res.post) {
        onDone(res.post)
        setInstruction('')
        setSkillIds(null)
        showToast({
          type: 'success',
          title:
            thread && part === 'hook'
              ? 'New first post written'
              : thread && part === 'body'
                ? 'New posts written'
                : MEDIA_PART_DONE[part],
          message: savedAsVersion(res.post)
        })
      } else {
        showToast({
          type: 'error',
          title: 'No new version',
          message: (!res.success && res.error) || 'The new version could not be written.'
        })
      }
    } catch (err: any) {
      showToast({
        type: 'error',
        title: 'No new version',
        message: err?.message || 'The new version could not be written.'
      })
    } finally {
      setRunning(null)
      onBusyChange?.(false)
    }
  }

  return (
    <div className="relative" ref={wrapper}>
      <button
        ref={button}
        type="button"
        onClick={() => setOpen(o => !o)}
        disabled={disabled || running !== null}
        aria-expanded={open}
        aria-controls={panelId}
        aria-haspopup="dialog"
        className={cn(
          buttonClassName ??
            'text-muted hover:text-foreground inline-flex cursor-pointer items-center gap-2 text-sm font-medium',
          'disabled:cursor-wait disabled:opacity-60'
        )}
      >
        {running ? (
          <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" />
        ) : (
          <Wand2 aria-hidden className="h-3.5 w-3.5" />
        )}
        <span>
          {running === 'hook'
            ? thread
              ? 'Writing first post…'
              : 'Writing hook…'
            : running === 'body'
              ? thread
                ? 'Writing posts…'
                : 'Writing body…'
              : running
                ? 'Writing…'
                : 'Regenerate'}
        </span>
        {!running && choices && (
          <ChevronDown aria-hidden className="text-muted h-3 w-3" />
        )}
      </button>
      {open && (
        <div
          id={panelId}
          role="dialog"
          aria-label="Regenerate this post"
          ref={panel}
          style={position}
          className="border-border bg-surface z-50 w-80 max-w-[calc(100vw-1rem)] rounded-xl border p-3 shadow-lg"
        >
          <label
            htmlFor={`${panelId}-instruction`}
            className="text-foreground mb-1 block text-xs font-semibold"
          >
            What to change <span className="text-muted font-normal">· Optional</span>
          </label>
          <TextArea
            id={`${panelId}-instruction`}
            value={instruction}
            onChange={e => setInstruction(e.target.value)}
            maxLength={1000}
            rows={3}
            autoFocus
            placeholder="e.g. Shorter. Open with the customer story. Less salesy."
            title="Leave it empty for a different take on the same idea. The image stays as it is."
            maxRows={8}
            className="bg-surface-hover p-2 text-xs leading-relaxed"
          />
          <SkillPicker
            className="mt-2"
            target={regenerateTarget(post)}
            value={skillIds}
            onChange={setSkillIds}
            usedBefore={post.skillsUsed}
            goalIds={post.skillGoalIds}
          />
          {choices && (
            <>
              <p className="text-muted mt-2 mb-1.5 text-[11px]">
                Only the part you pick is written again. The image stays as it
                is.
              </p>
              <PartChoiceList choices={choices} onPick={part => void run(part)} />
            </>
          )}
          <div className="mt-2.5 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="text-muted hover:text-foreground h-7 cursor-pointer rounded-lg px-2.5 text-xs font-medium"
            >
              Cancel
            </button>
            {!choices && (
              <button
                type="button"
                onClick={() => void run('post')}
                className="bg-accent text-background hover:bg-accent-hover h-7 cursor-pointer rounded-lg px-3 text-xs font-semibold"
              >
                Regenerate
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

/** A small label beside a version: "Latest", "In use". */
function VersionTag({
  children,
  tone = 'muted'
}: {
  children: string
  tone?: 'muted' | 'accent'
}) {
  return (
    <span
      className={cn(
        'rounded-full border px-1.5 py-px text-[10px] font-semibold tracking-wide uppercase',
        tone === 'accent'
          ? 'border-accent/40 bg-accent/10 text-accent'
          : 'border-border bg-surface-hover text-muted'
      )}
    >
      {children}
    </span>
  )
}

/**
 * The post's versions (Version 1, 2, 3…), newest first: which one the
 * preview shows, which is the newest ("Latest") and which is in use, the one
 * approved, scheduled and published. Picking one only shows it; the page
 * offers to put it in use or edit it. The list loads when opened.
 */
export function VersionSwitcher({
  post,
  viewing,
  onView,
  confirmView,
  disabled,
  onGenerate
}: {
  post: PostDetail
  /** The version the preview shows: the one in use unless another is picked. */
  viewing: number
  /** Shows a version's text, or (null) the one in use again. */
  onView: (version: PostVersionText | null) => void
  /** Asked before another version replaces the one shown; false keeps it. */
  confirmView?: () => boolean
  disabled?: boolean
  /** Opens Generate from versions; absent where the post can't be rewritten. */
  onGenerate?: () => void
}) {
  const inUse = post.versionNumber ?? 1
  const latest = Math.max(post.latestVersion ?? inUse, inUse)
  const [open, setOpen] = useState(false)
  const [versions, setVersions] = useState<PostVersionSummary[] | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [visibleCount, setVisibleCount] = useState(VERSION_PAGE_SIZE)
  const [error, setError] = useState<string | null>(null)
  // Raised by Try again, to load the list once more.
  const [attempt, setAttempt] = useState(0)
  // The version whose text is on its way to the preview.
  const [loading, setLoading] = useState<number | null>(null)
  const wrapper = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const panelId = useId()
  useDismiss(open, setOpen, wrapper)
  // Fixed to the button, so the column's own scroll box cannot clip it.
  const position = useAnchoredPanel(open, button, panel, { align: 'start' })

  const matchingVersions = versions?.filter(version => {
    const query = searchQuery.trim().toLowerCase()
    if (!query) return true
    return [
      `version ${version.number}`,
      `v${version.number}`,
      versionOriginLabel(version),
      version.instruction,
      version.hook,
      formatAbsoluteDate(version.createdAt),
      formatAbsoluteDateTime(version.createdAt)
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()
      .includes(query)
  })
  const visibleVersions = matchingVersions?.slice(0, visibleCount)

  // Keep the current preview, the latest draft, and the version in use
  // available without searching or scrolling. Some roles can share a version.
  const quickAccess = new Map<number, string[]>()
  for (const [number, label] of [
    [latest, 'Latest'],
    [viewing, 'Selected'],
    [inUse, 'In use']
  ] as const) {
    const labels = quickAccess.get(number) ?? []
    labels.push(label)
    quickAccess.set(number, labels)
  }

  // Loaded when opened, and again once the post gains or switches a version.
  useEffect(() => {
    if (!open) return
    let cancelled = false
    loadPostVersions(post.id).then(
      res => {
        if (cancelled) return
        if (res.success) {
          setVersions(res.versions)
          setError(null)
        } else setError(res.error || 'Could not load the versions.')
      },
      () => {
        if (!cancelled) setError('Could not load the versions.')
      }
    )
    return () => {
      cancelled = true
    }
  }, [open, post.id, inUse, latest, attempt])

  const pick = async (number: number) => {
    if (number === viewing) {
      setOpen(false)
      return
    }
    if (confirmView && !confirmView()) return
    setOpen(false)
    if (number === inUse) {
      onView(null)
      return
    }
    setLoading(number)
    try {
      const res = await loadPostVersionText(post.id, number)
      if (res.success) onView(res.version)
      else {
        showToast({
          type: 'error',
          title: `Version ${number} not shown`,
          message: res.error
        })
      }
    } catch {
      showToast({
        type: 'error',
        title: `Version ${number} not shown`,
        message: 'Could not load that version.'
      })
    } finally {
      setLoading(null)
    }
  }

  const label = (
    <>
      <span className="text-foreground">Version {viewing}</span>
      {latest > 1 && <span className="text-muted font-medium">of {latest}</span>}
      {viewing === latest && latest > 1 && <VersionTag tone="accent">Latest</VersionTag>}
    </>
  )

  // One version so far: nothing to pick.
  if (latest <= 1) {
    return (
      <span
        className="border-border inline-flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold"
        title="Edits and regenerations are saved as new versions"
      >
        <History aria-hidden className="text-muted h-3.5 w-3.5" />
        {label}
      </span>
    )
  }

  return (
    <div className="relative" ref={wrapper}>
      <button
        ref={button}
        type="button"
        onClick={() => setOpen(o => !o)}
        disabled={disabled || loading !== null}
        aria-expanded={open}
        aria-controls={panelId}
        title="Show another version"
        className={cn(
          'focus-visible:ring-foreground/30 inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold transition-colors focus-visible:ring-2 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60',
          viewing === inUse
            ? 'border-border hover:bg-surface-hover'
            : 'border-accent/50 bg-accent/10 hover:bg-accent/15'
        )}
      >
        {loading !== null ? (
          <Loader2 aria-hidden className="text-muted h-3.5 w-3.5 animate-spin" />
        ) : (
          <History aria-hidden className="text-muted h-3.5 w-3.5" />
        )}
        {label}
        <ChevronDown aria-hidden className="text-muted h-3 w-3" />
      </button>
      {open && (
        <div
          id={panelId}
          ref={panel}
          style={position}
          className="border-border bg-surface z-50 w-80 max-w-[calc(100vw-1rem)] rounded-xl border p-1.5 shadow-lg"
        >
          <div className="border-border bg-surface sticky top-0 z-10 -mx-1.5 -mt-1.5 border-b px-2 pt-2 pb-2">
            <p className="text-muted mb-1.5 text-[11px] leading-snug">
              Version {inUse} is in use: it is the one approved, scheduled and
              published.
            </p>
            {versions && (
              <>
                <div
                  role="group"
                  aria-label="Quick access versions"
                  className="mb-2 flex flex-wrap gap-1"
                >
                  {[...quickAccess].map(([number, labels]) => {
                    const version = versions.find(item => item.number === number)
                    return (
                      <button
                        key={number}
                        type="button"
                        onClick={() => void pick(number)}
                        title={
                          version
                            ? `${formatAbsoluteDateTime(version.createdAt)} · ${version.hook}`
                            : `Show Version ${number}`
                        }
                        aria-label={`${labels.join(' and ')}: Version ${number}`}
                        aria-current={number === viewing ? 'true' : undefined}
                        className={cn(
                          'focus-visible:ring-foreground/30 inline-flex min-w-0 cursor-pointer items-center gap-1 rounded-md border px-1.5 py-1 text-[10px] leading-none focus-visible:ring-2 focus-visible:outline-none',
                          labels.includes('Latest')
                            ? 'border-accent/40 bg-accent/10 text-accent hover:bg-accent/15'
                            : 'border-border bg-surface-hover text-muted hover:text-foreground'
                        )}
                      >
                        <span>{labels.join(' · ')}</span>
                        <span className="font-semibold tabular-nums">V{number}</span>
                      </button>
                    )
                  })}
                </div>
                <div className="relative">
                  <Search
                    aria-hidden
                    className="text-muted pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2"
                  />
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={event => {
                      setSearchQuery(event.target.value)
                      setVisibleCount(VERSION_PAGE_SIZE)
                    }}
                    placeholder="Search versions..."
                    aria-label="Search versions"
                    className={cn(
                      FIELD_CLASS,
                      'bg-background h-8 py-1 pr-2 pl-8 text-xs leading-normal'
                    )}
                  />
                </div>
              </>
            )}
          </div>
          {error && (
            <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1 px-2 py-1.5 text-xs">
              <span className="text-rose-600 dark:text-rose-400">{error}</span>
              <button
                type="button"
                onClick={() => {
                  setError(null)
                  setAttempt(n => n + 1)
                }}
                className="text-foreground focus-visible:ring-foreground/30 cursor-pointer rounded-md font-semibold hover:underline focus-visible:ring-2 focus-visible:outline-none"
              >
                Try again
              </button>
            </div>
          )}
          {!versions && !error && (
            <p className="text-muted inline-flex items-center gap-1.5 px-2 py-1.5 text-xs">
              <Loader2 aria-hidden className="h-3 w-3 animate-spin" /> Loading…
            </p>
          )}
          {versions && (
            <ul
              aria-label="Versions of this post"
              className="space-y-0.5"
            >
              {visibleVersions?.map(version => {
                const shown = version.number === viewing
                return (
                  <li key={version.number}>
                    <button
                      type="button"
                      aria-current={shown ? 'true' : undefined}
                      onClick={() => void pick(version.number)}
                      className={cn(
                        'focus-visible:ring-foreground/30 block w-full cursor-pointer rounded-lg px-2 py-1.5 text-left transition-colors focus-visible:ring-2 focus-visible:outline-none',
                        shown ? 'bg-surface-hover' : 'hover:bg-surface-hover/60'
                      )}
                    >
                      <span className="flex items-center gap-1.5">
                        <span className="text-foreground text-xs font-semibold">
                          Version {version.number}
                        </span>
                        {version.number === latest && (
                          <VersionTag tone="accent">Latest</VersionTag>
                        )}
                        {version.number === inUse && <VersionTag>In use</VersionTag>}
                        {shown && (
                          <Check aria-hidden className="text-accent ml-auto h-3.5 w-3.5 shrink-0" />
                        )}
                      </span>
                      <span
                        className="text-muted mt-0.5 block truncate text-[11px]"
                        title={formatAbsoluteDateTime(version.createdAt)}
                      >
                        {formatAbsoluteDate(version.createdAt)} ·{' '}
                        {versionOriginLabel(version)}
                      </span>
                      <span className="text-foreground/70 mt-0.5 block truncate text-[11px]">
                        {version.hook || '(no opening line)'}
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
          {versions && matchingVersions?.length === 0 && (
            <p className="text-muted px-2 py-3 text-center text-xs">
              No versions match “{searchQuery.trim()}”.
            </p>
          )}
          {matchingVersions && matchingVersions.length > visibleCount && (
            <div className="border-border mt-1 border-t px-1 pt-1.5">
              <button
                type="button"
                onClick={() =>
                  setVisibleCount(count => count + VERSION_PAGE_SIZE)
                }
                className="text-accent focus-visible:ring-foreground/30 w-full cursor-pointer rounded-md px-2 py-1.5 text-xs font-semibold hover:bg-surface-hover focus-visible:ring-2 focus-visible:outline-none"
              >
                Load more versions
                <span className="text-muted ml-1 font-normal">
                  ({matchingVersions.length - visibleCount} remaining)
                </span>
              </button>
            </div>
          )}
          {onGenerate && (
            <div className="border-border bg-surface sticky bottom-0 -mx-1.5 -mb-1.5 border-t px-1.5 pt-1.5 pb-1.5">
              <button
                type="button"
                onClick={() => {
                  setOpen(false)
                  onGenerate()
                }}
                className="text-foreground hover:bg-surface-hover focus-visible:ring-foreground/30 flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs font-semibold focus-visible:ring-2 focus-visible:outline-none"
              >
                <Layers aria-hidden className="text-accent h-3.5 w-3.5" />
                Generate from versions
                <span className="text-muted ml-auto font-normal">Pick one or more</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/**
 * Generate from versions: every version of the post with a preview, to tick
 * one or more (up to MAX_PICKED_VERSIONS). The AI writes one new version from
 * them through the post's own Regenerate (from its idea, or from its media),
 * so it is checked, saved and put in use the same way: the latest version,
 * the post back in review. The versions picked stay as they are.
 */
export function GenerateFromVersionsDialog({
  post,
  onClose,
  onDone,
  onBusyChange
}: {
  post: PostDetail
  onClose: () => void
  /** The post as it is now, its new version in use. */
  onDone: (post: PostDetail) => void
  /** Told when writing starts and when it ends, however it ends. */
  onBusyChange?: (busy: boolean) => void
}) {
  const inUse = post.versionNumber ?? 1
  const latest = Math.max(post.latestVersion ?? inUse, inUse)
  const fieldId = useId()
  const [versions, setVersions] = useState<PostVersionSummary[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Raised by Try again, to load the list once more.
  const [attempt, setAttempt] = useState(0)
  // The version numbers ticked, in order.
  const [picked, setPicked] = useState<number[]>([])
  const [instruction, setInstruction] = useState('')
  const [running, setRunning] = useState(false)
  const full = picked.length >= MAX_PICKED_VERSIONS
  // Versions share the post's media: a new one keeps it.
  const hasMedia = Boolean(post.media || post.video || post.slideCount)

  useEffect(() => {
    let cancelled = false
    loadPostVersions(post.id).then(
      res => {
        if (cancelled) return
        if (res.success) {
          setVersions(res.versions)
          setError(null)
        } else setError(res.error || 'Could not load the versions.')
      },
      () => {
        if (!cancelled) setError('Could not load the versions.')
      }
    )
    return () => {
      cancelled = true
    }
  }, [post.id, attempt])

  const toggle = (number: number) =>
    setPicked(prev =>
      prev.includes(number)
        ? prev.filter(n => n !== number)
        : prev.length >= MAX_PICKED_VERSIONS
          ? prev
          : [...prev, number].sort((a, b) => a - b)
    )

  const generate = async () => {
    if (picked.length === 0 || running) return
    setRunning(true)
    onBusyChange?.(true)
    try {
      // The post's own rewrite: from the media it was made from, or its idea.
      const res = uploadedMediaOf(post.payload)
        ? await regenerateMediaPost(post.id, 'post', instruction, null, picked)
        : await regeneratePost(post.id, instruction, null, 'post', picked)
      if (!res.success || !res.post) {
        throw new Error(
          (!res.success && res.error) || 'The new version could not be written.'
        )
      }
      const written = res.post
      onDone(written)
      showToast({
        type: 'success',
        title: `Version ${written.versionNumber ?? latest + 1} written`,
        message: [
          `From ${versionList(picked)}, which stay as they are.`,
          post.publication?.status === 'scheduled'
            ? 'Its scheduled publishing was called off: approve it and schedule it again.'
            : post.status === 'approved' && written.status !== 'approved'
              ? 'Approve it again once it reads right.'
              : null
        ]
          .filter(Boolean)
          .join(' ')
      })
      onClose()
    } catch (err: unknown) {
      showToast({
        type: 'error',
        title: 'No new version',
        message: err instanceof Error ? err.message : 'The new version could not be written.'
      })
    } finally {
      setRunning(false)
      onBusyChange?.(false)
    }
  }

  return (
    <FormDialog
      wide
      title="Generate from versions"
      description={`Pick one or more versions. The AI writes one new post from them, saved as Version ${latest + 1} and put in use. The versions you pick stay as they are.`}
      confirmLabel={picked.length > 1 ? `Generate post from ${picked.length} versions` : 'Generate post'}
      confirmDisabled={picked.length === 0}
      pending={running}
      onCancel={onClose}
      onConfirm={() => void generate()}
    >
      {/* What will be sent, always in sight above the list. */}
      <div className="bg-surface sticky -top-4 z-10 -mx-1 mb-3 flex flex-wrap items-center gap-1.5 px-1 pt-1 pb-2">
        <span className="text-muted mr-1 text-xs font-semibold">Selected</span>
        {picked.length === 0 ? (
          <span className="text-muted text-xs">None yet: tick at least one version.</span>
        ) : (
          picked.map(number => (
            <button
              key={number}
              type="button"
              onClick={() => toggle(number)}
              disabled={running}
              aria-label={`Remove Version ${number}`}
              className="border-accent/40 bg-accent/10 text-accent hover:bg-accent/15 focus-visible:ring-foreground/30 inline-flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold focus-visible:ring-2 focus-visible:outline-none disabled:opacity-60"
            >
              Version {number}
              <X aria-hidden className="h-3 w-3" />
            </button>
          ))
        )}
        {full && (
          <span className="text-muted ml-auto text-[11px]">
            Up to {MAX_PICKED_VERSIONS} at a time
          </span>
        )}
      </div>

      {error && (
        <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
          <span className="text-rose-600 dark:text-rose-400">{error}</span>
          <button
            type="button"
            onClick={() => {
              setError(null)
              setAttempt(n => n + 1)
            }}
            className="text-foreground focus-visible:ring-foreground/30 cursor-pointer rounded-md font-semibold hover:underline focus-visible:ring-2 focus-visible:outline-none"
          >
            Try again
          </button>
        </div>
      )}
      {!versions && !error && (
        <p className="text-muted inline-flex items-center gap-1.5 text-xs">
          <Loader2 aria-hidden className="h-3 w-3 animate-spin" /> Loading versions…
        </p>
      )}
      {versions && (
        <ul aria-label="Versions to generate from" className="space-y-2">
          {versions.map(version => {
            const checked = picked.includes(version.number)
            const blocked = !checked && full
            return (
              <li key={version.number}>
                <label
                  className={cn(
                    'flex gap-3 rounded-xl border p-3 transition-colors',
                    checked
                      ? 'border-accent/60 bg-accent/10'
                      : 'border-border hover:bg-surface-hover/60',
                    blocked || running ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'
                  )}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={blocked || running}
                    onChange={() => toggle(version.number)}
                    className="accent-accent mt-0.5 h-4 w-4 shrink-0"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-1.5">
                      <span className="text-foreground text-sm font-semibold">
                        Version {version.number}
                      </span>
                      {version.number === latest && <VersionTag tone="accent">Latest</VersionTag>}
                      {version.number === inUse && <VersionTag>In use</VersionTag>}
                      <span
                        className="text-muted ml-auto text-[11px]"
                        title={formatAbsoluteDateTime(version.createdAt)}
                      >
                        {formatAbsoluteDate(version.createdAt)}
                      </span>
                    </span>
                    <span className="text-muted mt-0.5 block truncate text-[11px]">
                      {versionOriginLabel(version)}
                    </span>
                    <span className="text-foreground mt-2 line-clamp-2 text-xs leading-snug font-semibold">
                      {version.hook || '(no opening line)'}
                    </span>
                    {version.bodyPreview && (
                      <span className="text-muted mt-1 line-clamp-3 text-xs leading-relaxed whitespace-pre-line">
                        {version.bodyPreview}
                      </span>
                    )}
                  </span>
                </label>
              </li>
            )
          })}
        </ul>
      )}

      <div className="mt-4">
        <label htmlFor={`${fieldId}-instruction`} className="text-foreground mb-1 block text-xs font-semibold">
          What to keep or change <span className="text-muted font-normal">· Optional</span>
        </label>
        <TextArea
          id={`${fieldId}-instruction`}
          value={instruction}
          onChange={e => setInstruction(e.target.value)}
          maxLength={1000}
          rows={2}
          maxRows={6}
          disabled={running}
          placeholder="e.g. The hook from Version 1, the examples from Version 3. Shorter."
          className="bg-surface-hover p-2 text-xs leading-relaxed"
        />
        {(hasMedia || post.status === 'approved') && (
          <p className="text-muted mt-1.5 text-[11px]">
            {[
              hasMedia ? 'Its image or video stays as it is.' : null,
              post.status === 'approved' ? 'The post goes back to review.' : null
            ]
              .filter(Boolean)
              .join(' ')}
          </p>
        )}
      </div>
    </FormDialog>
  )
}
