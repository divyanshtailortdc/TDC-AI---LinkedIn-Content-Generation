'use client'

import { loadSkillLibrary, uploadSkill } from '@/app/(app)/identity/skills/actions'
import { useAiSkillOn } from '@/components/ai-skills-context'
import { showToast } from '@/components/toast-notification'
import { cn } from '@/lib/cn'
import { IDENTITY_PATH } from '@/lib/identity-path'
import {
  defaultPickedIds,
  fitsTarget,
  goalSkillTitles,
  SKILL_LIMITS,
  type GoalSkills,
  type SkillRecord,
  type SkillTarget,
  type SkillUse
} from '@/lib/skill-library'
import { ChevronDown, Loader2, Settings2, Sparkles, Upload } from 'lucide-react'
import Link from 'next/link'
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'

/**
 * The identity's skills, shared by the pickers on a page. Read again each
 * time a picker opens, so a switch of identity or a change made on the
 * Skills page (in another tab too) is never offered stale.
 */
type LibraryState = {
  status: 'idle' | 'loading' | 'ready'
  skills: SkillRecord[]
  /** The skills each goal adds to what is written for it. */
  goals: GoalSkills[]
  /** Which read the skills came from (0: none yet). */
  readBy?: number
}
let library: LibraryState = { status: 'idle', skills: [], goals: [] }
const listeners = new Set<() => void>()
const setLibrary = (next: LibraryState) => {
  library = next
  for (const listener of listeners) listener()
}
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
const SERVER_STATE: LibraryState = { status: 'idle', skills: [], goals: [] }

let request = 0
function loadLibrary() {
  // One read at a time; a later one replaces what an earlier one returns.
  if (library.status === 'loading') return
  const mine = ++request
  setLibrary({ ...library, status: 'loading' })
  loadSkillLibrary()
    .then(res => {
      if (mine === request)
        setLibrary({
          status: 'ready',
          skills: res.success ? res.skills : [],
          goals: res.success ? res.goals : [],
          readBy: mine
        })
    })
    .catch(() => {
      if (mine === request) setLibrary({ status: 'ready', skills: [], goals: [], readBy: mine })
    })
}

/** Forgets the shared library, so the next picker reads it again. */
export function invalidateSkillLibrary() {
  request++
  setLibrary({ status: 'idle', skills: [], goals: [] })
}

export function useSkillLibrary(): LibraryState {
  const state = useSyncExternalStore(subscribe, () => library, () => SERVER_STATE)
  // The read this picker waits for: the one under way, else the one it starts.
  const [since] = useState(() => (library.status === 'loading' ? request : request + 1))
  useEffect(() => loadLibrary(), [])
  // Skills read before it opened are shown, but not ticked from, until then.
  return state.status === 'ready' && (state.readBy ?? 0) < since
    ? { ...state, status: 'loading' }
    : state
}

/**
 * Which skills a piece is written with: the identity's skills that fit it,
 * with the "always on" ones (and those it was written with before) ticked.
 *
 * Controlled, and what is ticked is what is sent: once the library is read,
 * a null `value` is replaced by the ticks it starts with (defaultPickedIds),
 * and every change after is a list of ids, the piece's SkillChoice. Null is
 * left only while the library loads, or when no skill fits: the server then
 * uses the piece's default.
 *
 * The skills the piece's goals add (`goalIds`) are used whatever is ticked
 * (addGoalSkills), so they show ticked and locked, marked "From goal". They
 * are never sent: picking another goal must not leave them picked.
 */
export function SkillPicker(props: Parameters<typeof SkillPickerList>[0]) {
  // Skills turned off in Settings → Configurations: no picker anywhere, and
  // the library is not read.
  const on = useAiSkillOn('custom_skills')
  return on ? <SkillPickerList {...props} /> : null
}

function SkillPickerList({
  target,
  value,
  onChange,
  usedBefore,
  initial,
  goalIds,
  disabled,
  className,
  defaultOpen = false,
  extraOnly = false
}: {
  /** What is written: only skills that fit it are offered. */
  target: SkillTarget
  value: string[] | null
  onChange: (ids: string[]) => void
  /** The skills the piece was written with before (Regenerate): ticked too. */
  usedBefore?: SkillUse[] | null
  /** The work's own choice so far, ticked instead of the defaults. */
  initial?: string[] | null
  /** The goals the piece is written for: the skills they add are locked on. */
  goalIds?: string[] | null
  disabled?: boolean
  className?: string
  defaultOpen?: boolean
  /**
   * For work that adds skills to the defaults (a goal's): the "always on"
   * ones show ticked and locked, and `value` is only the skills ticked on
   * top of them. Nothing is ticked for the user.
   */
  extraOnly?: boolean
}) {
  const { status, skills, goals } = useSkillLibrary()
  const [open, setOpen] = useState(defaultOpen)
  const [uploading, setUploading] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const listId = useId()

  const offered = skills.filter(s => s.active && fitsTarget(s, target))
  const defaults = defaultPickedIds(skills, { target, usedBefore, initial })
  // Added by the piece's goals whatever is ticked: shown on, not sent.
  const goalAdds = extraOnly ? new Map<string, string[]>() : goalSkillTitles(goals, goalIds)
  const fromGoal = new Map(offered.flatMap(s => {
    const titles = goalAdds.get(s.id)
    return titles ? [[s.id, titles] as const] : []
  }))
  const locked = new Set([
    ...(extraOnly ? offered.filter(s => s.mode === 'always').map(s => s.id) : []),
    ...fromGoal.keys()
  ])
  // What the piece itself picks, and what shows ticked: that and the locked.
  const chosen = new Set(extraOnly ? (value ?? []) : (value ?? defaults))
  const picked = new Set([...chosen, ...locked])
  const pickedSkills = offered.filter(s => picked.has(s.id))

  // The ticks only decide the skills shown. "Always on" skills for other
  // kinds of content stay in the choice, so a run's choice (kept by its
  // ideas) still writes their posts with the post skills. With a choice made
  // before (`initial`), the ones in it stay instead: a skill left out of a
  // run is not put back here.
  const unseen = skills
    .filter(
      s =>
        s.active &&
        !fitsTarget(s, target) &&
        (initial ? initial.includes(s.id) : s.mode === 'always')
    )
    .map(s => s.id)
  const send = (ids: string[]) =>
    onChange(
      extraOnly
        ? ids.filter(id => !locked.has(id))
        : [...ids, ...unseen.filter(id => !ids.includes(id))]
    )

  // What is shown ticked is sent: the defaults become the value once read.
  const defaultsKey = defaults.join(',')
  const unseenKey = unseen.join(',')
  const ready = status === 'ready' && offered.length > 0
  useEffect(() => {
    if (extraOnly || !ready || value !== null) return
    const ids = defaultsKey ? defaultsKey.split(',') : []
    const extra = unseenKey ? unseenKey.split(',') : []
    onChange([...ids, ...extra.filter(id => !ids.includes(id))])
  }, [extraOnly, ready, value, defaultsKey, unseenKey, onChange])

  const toggle = (id: string) => {
    if (locked.has(id)) return
    const next = new Set(chosen)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    send(offered.filter(s => next.has(s.id)).map(s => s.id))
  }

  const upload = async (file: File) => {
    if (file.size > SKILL_LIMITS.uploadBytes) {
      showToast({
        type: 'error',
        title: 'File too large',
        message: 'A skill file can be at most 64 KB.'
      })
      return
    }
    setUploading(true)
    try {
      const res = await uploadSkill(await file.text(), file.name, {
        contentTypes: target.contentTypes
      })
      if (!res.success) throw new Error(res.error)
      setLibrary({ ...library, status: 'ready', skills: [...library.skills, res.skill] })
      // Used for this piece: added to what is ticked now.
      const fits = fitsTarget(res.skill, target)
      if (fits) send([...offered.filter(s => chosen.has(s.id)).map(s => s.id), res.skill.id])
      showToast({
        type: 'success',
        title: `Skill “${res.skill.name}” added`,
        message: fits
          ? 'Ticked for this piece, and saved to your skills.'
          : 'Saved to your skills. It is not for this kind of content or platform.'
      })
      setOpen(true)
    } catch (error) {
      showToast({
        type: 'error',
        title: 'Could not add the skill',
        message: error instanceof Error ? error.message : 'Please try again.'
      })
    } finally {
      setUploading(false)
    }
  }

  const summary =
    status !== 'ready'
      ? 'Loading…'
      : offered.length === 0
        ? 'None for this yet'
        : pickedSkills.length === 0
          ? 'None picked'
          : pickedSkills.map(s => s.name).join(', ')

  return (
    <div className={cn('border-border rounded-xl border', className)}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen(o => !o)}
        className="hover:bg-surface-hover/60 flex w-full min-w-0 items-center gap-2 rounded-xl px-3 py-2 text-left"
      >
        <Sparkles className="text-accent h-3.5 w-3.5 shrink-0" aria-hidden />
        <span className="text-foreground shrink-0 text-xs font-semibold">Skills</span>
        <span className="text-muted min-w-0 flex-1 truncate text-xs" title={summary}>
          {summary}
        </span>
        <ChevronDown
          aria-hidden
          className={cn('text-muted h-3.5 w-3.5 shrink-0 transition-transform', open && 'rotate-180')}
        />
      </button>
      {open && (
        <div id={listId} className="border-border space-y-2 border-t px-3 py-2.5">
          {status !== 'ready' ? (
            <p className="text-muted flex items-center gap-2 text-xs">
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> Loading your skills…
            </p>
          ) : offered.length === 0 ? (
            <p className="text-muted text-xs">
              No skills for this kind of content yet. Upload a SKILL.md, or add one on the Skills
              page.
            </p>
          ) : (
            <ul className="max-h-48 space-y-1 overflow-y-auto">
              {offered.map(skill => (
                <li key={skill.id}>
                  <label
                    className={cn(
                      'hover:bg-surface-hover/60 flex cursor-pointer items-start gap-2 rounded-md px-1.5 py-1',
                      (disabled || locked.has(skill.id)) && 'cursor-not-allowed opacity-60'
                    )}
                    title={
                      fromGoal.has(skill.id)
                        ? `Added by the goal ${fromGoal
                            .get(skill.id)!
                            .map(t => `“${t}”`)
                            .join(', ')}: used anyway. Change it on the goal.`
                        : locked.has(skill.id)
                          ? 'Always on: used anyway. Change it on the Skills page.'
                          : skill.description || undefined
                    }
                  >
                    <input
                      type="checkbox"
                      className="accent-accent mt-0.5"
                      checked={picked.has(skill.id)}
                      disabled={disabled || locked.has(skill.id)}
                      onChange={() => toggle(skill.id)}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="text-foreground block truncate text-xs font-medium">
                        {skill.name}
                      </span>
                      {skill.description && (
                        <span className="text-muted line-clamp-1 block text-[11px]">
                          {skill.description}
                        </span>
                      )}
                    </span>
                    {fromGoal.has(skill.id) ? (
                      <span className="text-muted border-border shrink-0 rounded-full border px-1.5 text-[10px]">
                        From goal
                      </span>
                    ) : (
                      skill.mode === 'always' && (
                        <span className="text-muted border-border shrink-0 rounded-full border px-1.5 text-[10px]">
                          Always on
                        </span>
                      )
                    )}
                  </label>
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap items-center gap-3 pt-0.5">
            <input
              ref={fileInput}
              type="file"
              accept=".md,.markdown,.txt,text/markdown,text/plain"
              className="hidden"
              onChange={e => {
                const file = e.target.files?.[0]
                e.target.value = ''
                if (file) void upload(file)
              }}
            />
            <button
              type="button"
              disabled={disabled || uploading}
              onClick={() => fileInput.current?.click()}
              className="text-accent inline-flex items-center gap-1 text-xs font-medium hover:underline disabled:opacity-50"
            >
              {uploading ? (
                <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
              ) : (
                <Upload className="h-3 w-3" aria-hidden />
              )}
              Upload skill
            </button>
            <Link
              href={`${IDENTITY_PATH}/skills`}
              target="_blank"
              className="text-muted hover:text-foreground inline-flex items-center gap-1 text-xs font-medium"
            >
              <Settings2 className="h-3 w-3" aria-hidden />
              Manage skills
            </Link>
          </div>
        </div>
      )}
    </div>
  )
}

/** "Written with: …" under a piece written with skills; nothing otherwise. */
export function SkillsUsedNote({
  skills,
  className
}: {
  skills: SkillUse[] | null | undefined
  className?: string
}) {
  // Skills turned off: what earlier pieces were written with is not shown either.
  const on = useAiSkillOn('custom_skills')
  if (!on || !skills || skills.length === 0) return null
  return (
    <p className={cn('text-muted flex items-center gap-1.5 text-[11px]', className)}>
      <Sparkles className="text-accent h-3 w-3 shrink-0" aria-hidden />
      <span className="min-w-0 truncate" title={skills.map(s => s.name).join(', ')}>
        Written with {skills.map(s => s.name).join(', ')}
      </span>
    </p>
  )
}
