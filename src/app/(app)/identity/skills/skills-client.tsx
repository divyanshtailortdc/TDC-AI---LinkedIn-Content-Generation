'use client'

import { Button } from '@/components/button'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { PlatformMark } from '@/components/platform-mark'
import { showToast } from '@/components/toast-notification'
import { LABEL_CLASS, TextArea, TextField } from '@/components/ui/field'
import { cn } from '@/lib/cn'
import { PLATFORM_IDS, PLATFORMS, type PlatformId } from '@/lib/platforms'
import {
  IDENTITY_SKILL_LIMITS,
  SKILL_BUDGET,
  SKILL_CONTENT_LABELS,
  SKILL_CONTENT_TYPES,
  WRITING_CONTENT_TYPES,
  type IdentitySkill,
  type SkillContentType
} from '@/lib/skill-library'
import { BookOpenCheck, Pencil, Plus, Sparkles, Trash2 } from 'lucide-react'
import { useState } from 'react'
import {
  deleteIdentitySkill,
  saveIdentitySkill,
  setIdentitySkillActive,
  setSharedSkillEnabled
} from './actions'

/** A shared skill as this page shows it, matched against the identity. */
export type SharedSkillView = {
  slug: string
  name: string
  description: string
  instructions: string
  imageInstructions: string | null
  applies: boolean
  /** Why it applies ("Industry mentions “dental”"). */
  reasons: string[]
  /** Switched on for this identity (it is unless switched off). */
  enabled: boolean
  /** What it is matched on, shortened, for the skills that do not apply. */
  matchedOn: string
}

type Draft = {
  id?: string
  name: string
  instructions: string
  platforms: PlatformId[]
  contentTypes: SkillContentType[]
  active: boolean
}

const NEW_DRAFT: Draft = {
  name: '',
  instructions: '',
  platforms: [],
  // Images are left to the user to add: an instruction written for text
  // rarely belongs in a picture.
  contentTypes: [...WRITING_CONTENT_TYPES],
  active: true
}

const toggle = <T,>(list: T[], value: T) =>
  list.includes(value) ? list.filter(v => v !== value) : [...list, value]

function Switch({
  checked,
  label,
  disabled,
  onChange
}: {
  checked: boolean
  label: string
  disabled?: boolean
  onChange: (checked: boolean) => void
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'focus-visible:ring-accent/30 relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors focus-visible:ring-3 focus-visible:outline-none disabled:cursor-wait disabled:opacity-60',
        checked ? 'bg-accent' : 'bg-border'
      )}
    >
      <span
        className={cn(
          'inline-block h-4 w-4 rounded-full bg-white shadow transition-transform',
          checked ? 'translate-x-4' : 'translate-x-0.5'
        )}
      />
    </button>
  )
}

function Section({
  icon: Icon,
  title,
  description,
  action,
  children
}: {
  icon: typeof Sparkles
  title: string
  description: string
  action?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <section className="border-border bg-surface space-y-4 rounded-2xl border p-5 shadow-xs">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-foreground flex items-center gap-2.5 text-base font-semibold">
            <span className="bg-accent/10 rounded-lg p-1.5">
              <Icon className="text-accent h-4 w-4" />
            </span>
            {title}
          </h2>
          <p className="text-muted mt-1 text-xs">{description}</p>
        </div>
        {action}
      </div>
      {children}
    </section>
  )
}

function Chip({ children }: { children: React.ReactNode }) {
  return (
    <span className="border-border text-muted inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium">
      {children}
    </span>
  )
}

/** Where one of the identity's skills is used, as chips. */
function ScopeChips({ skill }: { skill: Pick<IdentitySkill, 'platforms' | 'contentTypes'> }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {skill.platforms.length === 0 ? (
        <Chip>All platforms and blogs</Chip>
      ) : (
        skill.platforms.map(p => (
          <Chip key={p}>
            <PlatformMark platform={p} colored className="h-3 w-3" />
            {PLATFORMS[p].name}
          </Chip>
        ))
      )}
      {skill.contentTypes.map(t => (
        <Chip key={t}>{SKILL_CONTENT_LABELS[t]}</Chip>
      ))}
    </div>
  )
}

function SkillEditor({
  initial,
  saving,
  onCancel,
  onSave
}: {
  initial: Draft
  saving: boolean
  onCancel: () => void
  onSave: (draft: Draft) => void
}) {
  const [draft, setDraft] = useState(initial)
  const set = (patch: Partial<Draft>) => setDraft(prev => ({ ...prev, ...patch }))
  const left = IDENTITY_SKILL_LIMITS.instructions - draft.instructions.length
  const ready =
    draft.name.trim().length > 0 &&
    draft.instructions.trim().length >= 10 &&
    draft.contentTypes.length > 0

  return (
    <form
      className="border-accent/40 bg-surface-hover/40 space-y-4 rounded-xl border p-4"
      onSubmit={e => {
        e.preventDefault()
        if (ready && !saving) onSave(draft)
      }}
    >
      <div>
        <label htmlFor="skill-name" className={LABEL_CLASS}>
          Name
        </label>
        <TextField
          id="skill-name"
          value={draft.name}
          maxLength={IDENTITY_SKILL_LIMITS.name}
          placeholder="e.g. How our carousels end"
          onChange={e => set({ name: e.target.value })}
        />
      </div>
      <div>
        <label htmlFor="skill-instructions" className={LABEL_CLASS}>
          Instructions
        </label>
        <TextArea
          id="skill-instructions"
          rows={5}
          value={draft.instructions}
          maxLength={IDENTITY_SKILL_LIMITS.instructions}
          placeholder={
            '- The last slide always says where to book a free consultation.\n- Never show prices on slides.'
          }
          onChange={e => set({ instructions: e.target.value })}
        />
        <p className={cn('mt-1 text-xs', left < 100 ? 'text-amber-600' : 'text-muted')}>
          Write rules the AI can follow, one per line. {left.toLocaleString('en-US')}{' '}
          characters left.
        </p>
      </div>
      <fieldset className="min-w-0">
        <legend className={LABEL_CLASS}>Platforms</legend>
        <div className="flex flex-wrap gap-2">
          {PLATFORM_IDS.map(p => (
            <label
              key={p}
              className="border-border flex cursor-pointer items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs"
            >
              <input
                type="checkbox"
                className="accent-accent"
                checked={draft.platforms.includes(p)}
                onChange={() => set({ platforms: toggle(draft.platforms, p) })}
              />
              <PlatformMark platform={p} colored className="h-3.5 w-3.5" />
              {PLATFORMS[p].name}
            </label>
          ))}
        </div>
        <p className="text-muted mt-1 text-xs">
          {draft.platforms.length === 0
            ? 'None picked: used on every platform, and for blogs.'
            : 'Used for these platforms only, never for blogs.'}
        </p>
      </fieldset>
      <fieldset className="min-w-0">
        <legend className={LABEL_CLASS}>Used when writing</legend>
        <div className="flex flex-wrap gap-2">
          {SKILL_CONTENT_TYPES.map(t => (
            <label
              key={t}
              className="border-border flex cursor-pointer items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs"
            >
              <input
                type="checkbox"
                className="accent-accent"
                checked={draft.contentTypes.includes(t)}
                onChange={() => set({ contentTypes: toggle(draft.contentTypes, t) })}
              />
              {SKILL_CONTENT_LABELS[t]}
            </label>
          ))}
        </div>
        {draft.contentTypes.length === 0 && (
          <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
            Pick at least one.
          </p>
        )}
      </fieldset>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" size="sm" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
        <Button type="submit" size="sm" loading={saving} disabled={!ready}>
          {draft.id ? 'Save skill' : 'Add skill'}
        </Button>
      </div>
    </form>
  )
}

function SkillText({ text, label }: { text: string; label?: string }) {
  return (
    <div>
      {label && <p className="text-foreground mb-1 text-xs font-medium">{label}</p>}
      <p className="text-muted text-xs leading-relaxed whitespace-pre-line">{text}</p>
    </div>
  )
}

function SharedSkillRow({
  skill,
  busy,
  onToggle
}: {
  skill: SharedSkillView
  busy: boolean
  onToggle: (enabled: boolean) => void
}) {
  return (
    <li className="border-border space-y-2 rounded-xl border p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <p className="text-foreground text-sm font-semibold">{skill.name}</p>
          <p className="text-muted text-xs">{skill.description}</p>
          <div className="flex flex-wrap gap-1.5 pt-0.5">
            {skill.reasons.map(r => (
              <Chip key={r}>{r}</Chip>
            ))}
          </div>
        </div>
        <Switch
          checked={skill.enabled}
          disabled={busy}
          label={`Use ${skill.name}`}
          onChange={onToggle}
        />
      </div>
      <details className="group">
        <summary className="text-accent cursor-pointer text-xs font-medium select-none">
          What it tells the AI
        </summary>
        <div className="mt-2 space-y-3">
          <SkillText label="When writing" text={skill.instructions} />
          {skill.imageInstructions && (
            <SkillText label="For images" text={skill.imageInstructions} />
          )}
        </div>
      </details>
    </li>
  )
}

export function SkillsClient({
  accountId,
  initialSkills,
  shared: initialShared,
  overBudget
}: {
  accountId: string
  initialSkills: IdentitySkill[]
  shared: SharedSkillView[]
  overBudget: boolean
}) {
  const [skills, setSkills] = useState(initialSkills)
  const [shared, setShared] = useState(initialShared)
  const [editing, setEditing] = useState<Draft | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<IdentitySkill | null>(null)

  const run = async (
    key: string,
    action: () => Promise<
      | { success: true; identitySkills: IdentitySkill[]; disabledSkills: string[] }
      | { success: false; error: string }
    >,
    done?: string
  ) => {
    setBusy(key)
    try {
      const result = await action()
      if (!result.success) throw new Error(result.error)
      setSkills(result.identitySkills)
      const off = new Set(result.disabledSkills)
      setShared(prev => prev.map(s => ({ ...s, enabled: !off.has(s.slug) })))
      if (done) showToast({ type: 'success', title: done })
      return true
    } catch (error) {
      showToast({
        type: 'error',
        title: 'Could not save the skill',
        message: error instanceof Error ? error.message : 'Please try again.'
      })
      return false
    } finally {
      setBusy(null)
    }
  }

  const applying = shared.filter(s => s.applies)
  const others = shared.filter(s => !s.applies)
  const full = skills.length >= IDENTITY_SKILL_LIMITS.count

  return (
    <div className="space-y-5">
      <p className="text-muted text-sm">
        Shared skills come with the app and switch on by themselves when this identity&apos;s
        industry or audience matches. Your own skills hold the rules that only apply to some
        platforms or kinds of content. Skills add no AI request: a skill only adds its own words
        to the pieces it applies to.
      </p>

      {overBudget && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-700 dark:text-amber-400">
          Together, the skills that apply here are more than one piece carries (
          {SKILL_BUDGET.chars.toLocaleString('en-US')} characters or {SKILL_BUDGET.skills}{' '}
          skills). Your own skills go first, in this order; a shared skill that does not fit is
          left out of that piece.
        </div>
      )}

      <Section
        icon={Sparkles}
        title="Your skills"
        description="Rules for this identity, used only on the platforms and kinds of content you pick."
        action={
          !editing && (
            <Button
              size="sm"
              variant="secondary"
              disabled={full}
              title={full ? `An identity can have ${IDENTITY_SKILL_LIMITS.count} skills.` : undefined}
              onClick={() => setEditing({ ...NEW_DRAFT })}
            >
              <Plus className="h-3.5 w-3.5" />
              Add a skill
            </Button>
          )
        }
      >
        {editing && !editing.id && (
          <SkillEditor
            initial={editing}
            saving={busy === 'save'}
            onCancel={() => setEditing(null)}
            onSave={async draft => {
              if (await run('save', () => saveIdentitySkill(accountId, draft), 'Skill added'))
                setEditing(null)
            }}
          />
        )}
        {skills.length === 0 && !editing ? (
          <p className="text-muted rounded-xl border border-dashed p-4 text-sm">
            No skills of your own yet. Add one for rules that apply only sometimes: how every
            carousel ends, a sign-off for Instagram captions, what a blog always links to.
          </p>
        ) : (
          <ul className="space-y-3">
            {skills.map(skill =>
              editing?.id === skill.id ? (
                <li key={skill.id}>
                  <SkillEditor
                    initial={editing}
                    saving={busy === 'save'}
                    onCancel={() => setEditing(null)}
                    onSave={async draft => {
                      if (
                        await run('save', () => saveIdentitySkill(accountId, draft), 'Skill saved')
                      )
                        setEditing(null)
                    }}
                  />
                </li>
              ) : (
                <li key={skill.id} className="border-border space-y-2 rounded-xl border p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1.5">
                      <p
                        className={cn(
                          'text-sm font-semibold',
                          skill.active ? 'text-foreground' : 'text-muted line-through'
                        )}
                      >
                        {skill.name}
                      </p>
                      <ScopeChips skill={skill} />
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <Switch
                        checked={skill.active}
                        disabled={busy !== null}
                        label={`Use ${skill.name}`}
                        onChange={active =>
                          run(skill.id, () => setIdentitySkillActive(accountId, skill.id, active))
                        }
                      />
                      <button
                        type="button"
                        aria-label={`Edit ${skill.name}`}
                        disabled={busy !== null || editing !== null}
                        onClick={() => setEditing({ ...skill })}
                        className="text-muted hover:text-foreground hover:bg-surface-hover ml-1 rounded-md p-1.5 disabled:opacity-40"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete ${skill.name}`}
                        disabled={busy !== null}
                        onClick={() => setDeleting(skill)}
                        className="text-muted rounded-md p-1.5 hover:bg-rose-500/10 hover:text-rose-600 disabled:opacity-40"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                  <p className="text-muted line-clamp-3 text-xs leading-relaxed whitespace-pre-line">
                    {skill.instructions}
                  </p>
                </li>
              )
            )}
          </ul>
        )}
      </Section>

      <Section
        icon={BookOpenCheck}
        title="Shared skills"
        description="Expertise for a field or a readership, matched to this identity by its industry (or headline) and its audience."
      >
        {applying.length === 0 ? (
          <p className="text-muted rounded-xl border border-dashed p-4 text-sm">
            None of the shared skills matches this identity&apos;s industry or audience, so none
            is used.
          </p>
        ) : (
          <ul className="space-y-3">
            {applying.map(skill => (
              <SharedSkillRow
                key={skill.slug}
                skill={skill}
                busy={busy !== null}
                onToggle={enabled =>
                  run(skill.slug, () => setSharedSkillEnabled(accountId, skill.slug, enabled))
                }
              />
            ))}
          </ul>
        )}
        {others.length > 0 && (
          <details>
            <summary className="text-muted hover:text-foreground cursor-pointer text-xs font-medium select-none">
              Other shared skills ({others.length}), used for identities they match
            </summary>
            <ul className="mt-3 space-y-2">
              {others.map(skill => (
                <li key={skill.slug} className="border-border rounded-lg border px-3 py-2">
                  <p className="text-foreground text-xs font-semibold">{skill.name}</p>
                  <p className="text-muted text-xs">{skill.description}</p>
                  <p className="text-muted mt-0.5 text-[11px]">Matched on {skill.matchedOn}</p>
                </li>
              ))}
            </ul>
          </details>
        )}
      </Section>

      {deleting && (
        <ConfirmDialog
          title="Delete this skill?"
          description={`"${deleting.name}" will no longer be used for this identity. Posts already written keep their text.`}
          confirmLabel="Delete"
          pendingLabel="Deleting…"
          pending={busy === 'delete'}
          onCancel={() => setDeleting(null)}
          onConfirm={async () => {
            await run('delete', () => deleteIdentitySkill(accountId, deleting.id), 'Skill deleted')
            setDeleting(null)
          }}
        />
      )}
    </div>
  )
}
