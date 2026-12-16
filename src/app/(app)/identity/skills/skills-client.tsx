'use client'

import { Button } from '@/components/button'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { PlatformMark } from '@/components/platform-mark'
import { invalidateSkillLibrary } from '@/components/skills/skill-picker'
import { showToast } from '@/components/toast-notification'
import { LABEL_CLASS, TextArea, TextField } from '@/components/ui/field'
import { cn } from '@/lib/cn'
import { PLATFORM_IDS, PLATFORMS, type PlatformId } from '@/lib/platforms'
import {
  SKILL_BUDGET,
  SKILL_CONTENT_LABELS,
  SKILL_CONTENT_TYPES,
  SKILL_LIMITS,
  SKILL_MODE_LABELS,
  SKILL_MODES,
  skillToFile,
  WRITING_CONTENT_TYPES,
  type SkillContentType,
  type SkillMode,
  type SkillRecord
} from '@/lib/skill-library'
import {
  ArrowDown,
  ArrowUp,
  BookOpenCheck,
  Download,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
  Upload
} from 'lucide-react'
import { useRef, useState } from 'react'
import {
  addSkill,
  addTemplate,
  moveSkills,
  removeSkill,
  saveSkill,
  setSkillActive,
  setSkillMode,
  uploadSkill
} from './actions'

/** A template as this page shows it. */
export type TemplateView = {
  slug: string
  name: string
  description: string
  /** The skills it adds: its writing rules, and its image rules apart. */
  skills: Array<{ name: string; instructions: string; contentTypes: SkillContentType[] }>
  /** Why it suits this identity ("Industry mentions “dental”"), or null. */
  suggestion: string | null
}

type Draft = {
  id?: string
  name: string
  description: string
  instructions: string
  platforms: PlatformId[]
  contentTypes: SkillContentType[]
  mode: SkillMode
}

const NEW_DRAFT: Draft = {
  name: '',
  description: '',
  instructions: '',
  platforms: [],
  contentTypes: [...WRITING_CONTENT_TYPES],
  mode: 'always'
}

const toggle = <T,>(list: T[], value: T) =>
  list.includes(value) ? list.filter(v => v !== value) : [...list, value]

const ICON_BUTTON =
  'text-muted hover:text-foreground hover:bg-surface-hover rounded-md p-1.5 disabled:opacity-40'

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
        'focus-visible:ring-brand/30 relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors focus-visible:ring-3 focus-visible:outline-none disabled:cursor-wait disabled:opacity-60',
        checked ? 'bg-brand' : 'bg-border'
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

/** Where a skill is used, as chips. */
function ScopeChips({ skill }: { skill: Pick<SkillRecord, 'platforms' | 'contentTypes'> }) {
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
  const left = SKILL_LIMITS.instructions - draft.instructions.length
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
      <div className="grid gap-4 @lg:grid-cols-2">
        <div>
          <label htmlFor="skill-name" className={LABEL_CLASS}>
            Name
          </label>
          <TextField
            id="skill-name"
            value={draft.name}
            maxLength={SKILL_LIMITS.name}
            placeholder="e.g. How our carousels end"
            onChange={e => set({ name: e.target.value })}
          />
        </div>
        <div>
          <label htmlFor="skill-description" className={LABEL_CLASS}>
            Description <span className="text-muted font-normal">(optional)</span>
          </label>
          <TextField
            id="skill-description"
            value={draft.description}
            maxLength={SKILL_LIMITS.description}
            placeholder="One line shown in the skill pickers"
            onChange={e => set({ description: e.target.value })}
          />
        </div>
      </div>
      <div>
        <label htmlFor="skill-instructions" className={LABEL_CLASS}>
          Instructions
        </label>
        <TextArea
          id="skill-instructions"
          rows={6}
          value={draft.instructions}
          maxLength={SKILL_LIMITS.instructions}
          placeholder={
            '- The last slide always says where to book a free consultation.\n- Never show prices on slides.'
          }
          onChange={e => set({ instructions: e.target.value })}
        />
        <p className={cn('mt-1 text-xs', left < 200 ? 'text-amber-600' : 'text-muted')}>
          Write rules the AI can follow, one per line. {left.toLocaleString('en-US')} characters
          left.
        </p>
      </div>
      <fieldset className="min-w-0">
        <legend className={LABEL_CLASS}>When it is used</legend>
        <div className="flex flex-wrap gap-2">
          {SKILL_MODES.map(mode => (
            <label
              key={mode}
              className={cn(
                'flex cursor-pointer items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs',
                draft.mode === mode ? 'border-accent bg-accent/5' : 'border-border'
              )}
            >
              <input
                type="radio"
                name="skill-mode"
                className="accent-accent"
                checked={draft.mode === mode}
                onChange={() => set({ mode })}
              />
              {SKILL_MODE_LABELS[mode]}
            </label>
          ))}
        </div>
        <p className="text-muted mt-1 text-xs">
          {draft.mode === 'always'
            ? 'Used for everything it fits, unless you untick it in a skill picker.'
            : 'Used only when you tick it in a skill picker (Create posts, Regenerate, a blog…).'}
        </p>
      </fieldset>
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
          <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">Pick at least one.</p>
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

function downloadSkill(skill: SkillRecord) {
  const blob = new Blob([skillToFile(skill)], { type: 'text/markdown' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `${
    skill.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'skill'
  }.SKILL.md`
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/**
 * Whether the "always on" skills for some kind of content are more than one
 * piece carries: the page then says the later ones are left out.
 */
function overBudget(skills: SkillRecord[]): SkillContentType | null {
  for (const type of SKILL_CONTENT_TYPES) {
    const on = skills.filter(s => s.active && s.mode === 'always' && s.contentTypes.includes(type))
    const chars = on.reduce((sum, s) => sum + s.name.length + s.instructions.length, 0)
    if (on.length > SKILL_BUDGET.skills || chars > SKILL_BUDGET.chars) return type
  }
  return null
}

export function SkillsClient({
  initialSkills,
  templates
}: {
  initialSkills: SkillRecord[]
  templates: TemplateView[]
}) {
  const [skills, setSkills] = useState(initialSkills)
  const [editing, setEditing] = useState<Draft | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<SkillRecord | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  const changed = (next: SkillRecord[]) => {
    setSkills(next)
    // Pickers on other pages read the library afresh.
    invalidateSkillLibrary()
  }
  const replace = (skill: SkillRecord) => changed(skills.map(s => (s.id === skill.id ? skill : s)))

  async function run<T extends { success: boolean }>(
    key: string,
    action: () => Promise<T | { success: false; error: string }>,
    onDone: (result: T) => void,
    toast?: string
  ): Promise<boolean> {
    setBusy(key)
    try {
      const result = await action()
      if (!result.success) throw new Error((result as { error: string }).error)
      onDone(result as T)
      if (toast) showToast({ type: 'success', title: toast })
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

  const move = (index: number, by: -1 | 1) => {
    const next = [...skills]
    const [item] = next.splice(index, 1)
    next.splice(index + by, 0, item!)
    const before = skills
    changed(next)
    void run(
      'move',
      () => moveSkills(next.map(s => s.id)),
      (res: { success: true; skills: SkillRecord[] }) => changed(res.skills)
    ).then(ok => {
      if (!ok) changed(before)
    })
  }

  const upload = async (file: File) => {
    if (file.size > SKILL_LIMITS.uploadBytes) {
      showToast({ type: 'error', title: 'File too large', message: 'A skill file can be at most 64 KB.' })
      return
    }
    const text = await file.text()
    await run(
      'upload',
      () => uploadSkill(text, file.name),
      (res: { success: true; skill: SkillRecord }) => changed([...skills, res.skill]),
      'Skill uploaded'
    )
  }

  const full = skills.length >= SKILL_LIMITS.count
  const tooMuch = overBudget(skills)
  const added = new Set(skills.map(s => s.templateSlug).filter(Boolean))

  return (
    <div className="space-y-5">
      <p className="text-muted text-sm">
        Skills are your own rules for the AI: how carousels end, a sign-off for Instagram, what
        every blog links to, words a field may not use. Keep a skill <strong>always on</strong>, or
        set it to <strong>when picked</strong> and tick it in the Skills picker when you create
        posts, start a run, regenerate a post or write a blog. A skill adds no AI request: only its
        own words, to the pieces it fits.
      </p>

      {tooMuch && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-700 dark:text-amber-400">
          Together, the always-on skills for {SKILL_CONTENT_LABELS[tooMuch].toLowerCase()} are
          more than one piece carries ({SKILL_BUDGET.chars.toLocaleString('en-US')} characters or{' '}
          {SKILL_BUDGET.skills} skills). The skills higher in this list go first; one that does not
          fit is left out of that piece.
        </div>
      )}

      <Section
        icon={Sparkles}
        title="Your skills"
        description="Used on the platforms and kinds of content you pick, in this order."
        action={
          !editing && (
            <div className="flex flex-wrap gap-2">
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
              <Button
                size="sm"
                variant="secondary"
                disabled={full || busy !== null}
                loading={busy === 'upload'}
                title="A SKILL.md (front matter with name and description, then the rules) or a .txt file"
                onClick={() => fileInput.current?.click()}
              >
                <Upload className="h-3.5 w-3.5" />
                Upload
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={full}
                title={full ? `An identity can have ${SKILL_LIMITS.count} skills.` : undefined}
                onClick={() => setEditing({ ...NEW_DRAFT })}
              >
                <Plus className="h-3.5 w-3.5" />
                Add a skill
              </Button>
            </div>
          )
        }
      >
        {editing && !editing.id && (
          <SkillEditor
            initial={editing}
            saving={busy === 'save'}
            onCancel={() => setEditing(null)}
            onSave={async draft => {
              const ok = await run(
                'save',
                () => addSkill(draft),
                (res: { success: true; skill: SkillRecord }) => changed([...skills, res.skill]),
                'Skill added'
              )
              if (ok) setEditing(null)
            }}
          />
        )}
        {skills.length === 0 && !editing ? (
          <p className="text-muted rounded-xl border border-dashed p-4 text-sm">
            No skills yet. Add one, upload a SKILL.md, or start from a template below.
          </p>
        ) : (
          <ul className="space-y-3">
            {skills.map((skill, index) =>
              editing?.id === skill.id ? (
                <li key={skill.id}>
                  <SkillEditor
                    initial={editing}
                    saving={busy === 'save'}
                    onCancel={() => setEditing(null)}
                    onSave={async draft => {
                      const ok = await run(
                        'save',
                        () => saveSkill(skill.id, draft),
                        (res: { success: true; skill: SkillRecord }) => replace(res.skill),
                        'Skill saved'
                      )
                      if (ok) setEditing(null)
                    }}
                  />
                </li>
              ) : (
                <li key={skill.id} className="border-border space-y-2 rounded-xl border p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <p
                        className={cn(
                          'text-sm font-semibold',
                          skill.active ? 'text-foreground' : 'text-muted line-through'
                        )}
                      >
                        {skill.name}
                        {skill.source === 'template' && (
                          <span className="text-muted ml-2 text-[11px] font-normal">Template</span>
                        )}
                        {skill.source === 'upload' && (
                          <span className="text-muted ml-2 text-[11px] font-normal">Uploaded</span>
                        )}
                      </p>
                      {skill.description && (
                        <p className="text-muted text-xs">{skill.description}</p>
                      )}
                      <ScopeChips skill={skill} />
                    </div>
                    <div className="flex shrink-0 flex-wrap items-center gap-1">
                      <select
                        aria-label={`When ${skill.name} is used`}
                        value={skill.mode}
                        disabled={busy !== null || !skill.active}
                        onChange={e =>
                          void run(
                            skill.id,
                            () => setSkillMode(skill.id, e.target.value),
                            (res: { success: true; skill: SkillRecord }) => replace(res.skill)
                          )
                        }
                        className="border-border bg-surface text-foreground mr-1 h-7 rounded-md border px-1.5 text-xs disabled:opacity-60"
                      >
                        {SKILL_MODES.map(mode => (
                          <option key={mode} value={mode}>
                            {SKILL_MODE_LABELS[mode]}
                          </option>
                        ))}
                      </select>
                      <Switch
                        checked={skill.active}
                        disabled={busy !== null}
                        label={`Use ${skill.name}`}
                        onChange={active =>
                          void run(
                            skill.id,
                            () => setSkillActive(skill.id, active),
                            (res: { success: true; skill: SkillRecord }) => replace(res.skill)
                          )
                        }
                      />
                      <button
                        type="button"
                        aria-label={`Move ${skill.name} up`}
                        disabled={busy !== null || index === 0}
                        onClick={() => move(index, -1)}
                        className={cn(ICON_BUTTON, 'ml-1')}
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Move ${skill.name} down`}
                        disabled={busy !== null || index === skills.length - 1}
                        onClick={() => move(index, 1)}
                        className={ICON_BUTTON}
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Download ${skill.name}`}
                        title="Download as a SKILL.md"
                        onClick={() => downloadSkill(skill)}
                        className={ICON_BUTTON}
                      >
                        <Download className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Edit ${skill.name}`}
                        disabled={busy !== null || editing !== null}
                        onClick={() =>
                          setEditing({
                            id: skill.id,
                            name: skill.name,
                            description: skill.description,
                            instructions: skill.instructions,
                            platforms: skill.platforms,
                            contentTypes: skill.contentTypes,
                            mode: skill.mode
                          })
                        }
                        className={ICON_BUTTON}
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
                  <details className="group">
                    <summary className="text-accent cursor-pointer text-xs font-medium select-none">
                      What it tells the AI
                    </summary>
                    <p className="text-muted mt-2 text-xs leading-relaxed whitespace-pre-line">
                      {skill.instructions}
                    </p>
                  </details>
                </li>
              )
            )}
          </ul>
        )}
      </Section>

      <Section
        icon={BookOpenCheck}
        title="Templates"
        description="Ready-made rules for a field or a readership. None is used until you add it; then it is your skill to change or delete."
      >
        <ul className="space-y-3">
          {templates.map(template => {
            const isAdded = added.has(template.slug)
            return (
              <li key={template.slug} className="border-border space-y-2 rounded-xl border p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <p className="text-foreground text-sm font-semibold">{template.name}</p>
                    <p className="text-muted text-xs">{template.description}</p>
                    {template.suggestion && (
                      <div className="pt-0.5">
                        <Chip>Suggested: {template.suggestion}</Chip>
                      </div>
                    )}
                  </div>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={isAdded || busy !== null || full}
                    loading={busy === `template:${template.slug}`}
                    onClick={() =>
                      void run(
                        `template:${template.slug}`,
                        () => addTemplate(template.slug),
                        (res: { success: true; skills: SkillRecord[] }) =>
                          changed([...skills, ...res.skills]),
                        `Added “${template.name}”`
                      )
                    }
                  >
                    {isAdded ? 'Added' : template.skills.length > 1 ? 'Add (2 skills)' : 'Add'}
                  </Button>
                </div>
                <details>
                  <summary className="text-accent cursor-pointer text-xs font-medium select-none">
                    What it tells the AI
                  </summary>
                  <div className="mt-2 space-y-3">
                    {template.skills.map(s => (
                      <div key={s.name}>
                        <p className="text-foreground mb-1 text-xs font-medium">
                          {s.contentTypes.includes('image') ? 'For images' : 'When writing'}
                        </p>
                        <p className="text-muted text-xs leading-relaxed whitespace-pre-line">
                          {s.instructions}
                        </p>
                      </div>
                    ))}
                  </div>
                </details>
              </li>
            )
          })}
        </ul>
      </Section>

      {deleting && (
        <ConfirmDialog
          title="Delete this skill?"
          description={`"${deleting.name}" will no longer be used. Posts already written keep their text.`}
          confirmLabel="Delete"
          pendingLabel="Deleting…"
          pending={busy === 'delete'}
          onCancel={() => setDeleting(null)}
          onConfirm={async () => {
            const gone = deleting
            await run('delete', () => removeSkill(gone.id), () =>
              changed(skills.filter(s => s.id !== gone.id)), 'Skill deleted')
            setDeleting(null)
          }}
        />
      )}
    </div>
  )
}
