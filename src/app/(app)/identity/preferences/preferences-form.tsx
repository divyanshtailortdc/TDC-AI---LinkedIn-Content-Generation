'use client'

import {
  useStepSave,
  useStepView
} from '@/components/account-setup/setup-frame'
import { PrefillBanner } from '@/components/ai-setup/prefill-banner'
import { useSectionPrefill } from '@/components/ai-setup/use-section-prefill'
import { PlatformStyles } from '@/components/platform-styles'
import { showToast } from '@/components/toast-notification'
import { Select, TextArea, TextField } from '@/components/ui/field'
import {
  preferencesSuggestionValues,
  type PreferencesValues
} from '@/lib/settings-merge'
import {
  CREATABLE_FORMATS,
  defaultEmojiOf,
  EMOJI_LABELS,
  EMOJI_LEVELS,
  FORMAT_IDS,
  FORMATS,
  isEmojiLevel,
  CREATABLE_PLATFORMS,
  PLATFORMS,
  platformsOf,
  styleOf,
  type ChannelSettings,
  type ContentStyle,
  type EmojiLevel,
  type FormatId,
  type PlatformId
} from '@/lib/formats'
import { PlatformMark } from '@/components/platform-mark'
import {
  Ban,
  FileText,
  ListChecks,
  Mic,
  Plus,
  Share2,
  ShieldCheck,
  X
} from 'lucide-react'
import { useState } from 'react'
import { savePreferences, type PreferencesPayload } from './actions'
import { LearnedStyle, type LearnedStyleValue } from './learned-style'

const IDEAS_PER_RUN_OPTIONS = [3, 4, 5, 6, 8, 10, 12]

const splitList = (value: string) =>
  value
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)

/** Common topics to keep out, offered as one-click chips. */
const TOPIC_SUGGESTIONS = [
  'Politics',
  'Religion',
  'Competitor pricing',
  'Unreleased products',
  'Legal advice',
  'Medical claims'
]

/** Common rules, each added as its own line with one click. */
const RULE_EXAMPLES = [
  'Never mention client names without approval.',
  'Always cite a source for statistics.',
  'No pricing, discounts or offers.',
  'No financial or investment advice.'
]

const sameText = (a: string, b: string) =>
  a.trim().toLowerCase() === b.trim().toLowerCase()

/** A panel inside a section: a heading, a hint, then its field. */
function RulePanel({
  icon: Icon,
  title,
  badge,
  hint,
  children
}: {
  icon: typeof FileText
  title: string
  badge?: React.ReactNode
  hint?: string
  children: React.ReactNode
}) {
  return (
    <div className="border-border bg-background/40 flex min-w-0 flex-col gap-3 rounded-xl border p-4">
      <div>
        <div className="flex items-center gap-2">
          <Icon className="text-muted h-3.5 w-3.5 shrink-0" />
          <h3 className="text-foreground text-[13px] font-semibold">{title}</h3>
          {badge}
        </div>
        {hint && (
          <p className="text-muted mt-1 text-xs leading-relaxed">{hint}</p>
        )}
      </div>
      {children}
    </div>
  )
}

/**
 * Topics to avoid as chips: typed and added with Enter or a comma, removed
 * with their ×, or added from common suggestions. Kept as the comma list
 * the form saves.
 */
function TopicChips({
  value,
  onChange,
  editing
}: {
  value: string
  onChange: (value: string) => void
  editing: boolean
}) {
  const [draft, setDraft] = useState('')
  const topics = splitList(value)
  const has = (topic: string) => topics.some(t => sameText(t, topic))
  const add = (raw: string) => {
    const next = splitList(raw).filter(t => !has(t))
    if (next.length > 0) onChange([...topics, ...next].join(', '))
    setDraft('')
  }
  const remove = (topic: string) =>
    onChange(topics.filter(t => t !== topic).join(', '))
  const suggestions = TOPIC_SUGGESTIONS.filter(t => !has(t))

  return (
    <div className="space-y-3">
      {topics.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5" aria-label="Topics to avoid">
          {topics.map(topic => (
            <li
              key={topic}
              className="border-border bg-surface text-foreground inline-flex max-w-full items-center gap-1 rounded-full border py-1 pr-1 pl-2.5 text-xs font-medium"
            >
              <span className="truncate">{topic}</span>
              {editing ? (
                <button
                  type="button"
                  onClick={() => remove(topic)}
                  aria-label={`Remove ${topic}`}
                  className="text-muted hover:bg-surface-hover hover:text-foreground cursor-pointer rounded-full p-0.5"
                >
                  <X className="h-3 w-3" />
                </button>
              ) : (
                <span className="w-1" />
              )}
            </li>
          ))}
        </ul>
      ) : (
        !editing && <p className="text-muted text-sm">None</p>
      )}

      {editing && (
        <>
          {/* Chrome's autofill read this as a vehicle licence plate and
              offered to save "politics"; none of these fields are personal
              details a browser should remember. */}
          <div className="flex gap-2">
            <TextField
              autoComplete="off"
              value={draft}
              onChange={e => {
                const text = e.target.value
                // A comma (typed or pasted) ends a topic
                if (text.includes(',')) add(text)
                else setDraft(text)
              }}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  add(draft)
                } else if (e.key === 'Backspace' && !draft && topics.length) {
                  remove(topics[topics.length - 1]!)
                }
              }}
              onBlur={() => add(draft)}
              placeholder={
                topics.length ? 'Add another topic' : 'e.g. politics, competitor pricing'
              }
              aria-label="Add a topic to avoid"
            />
            <button
              type="button"
              onClick={() => add(draft)}
              disabled={!draft.trim()}
              className="border-border bg-surface text-foreground hover:bg-surface-hover inline-flex h-10 shrink-0 cursor-pointer items-center gap-1 rounded-lg border px-3 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" />
              Add
            </button>
          </div>
          {suggestions.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-muted text-[11px]">Common:</span>
              {suggestions.map(topic => (
                <button
                  key={topic}
                  type="button"
                  onClick={() => add(topic)}
                  className="border-border text-muted hover:text-foreground hover:bg-surface-hover inline-flex cursor-pointer items-center gap-1 rounded-full border border-dashed px-2 py-0.5 text-[11px] transition-colors"
                >
                  <Plus className="h-3 w-3" />
                  {topic}
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  )
}

function Section({
  icon: Icon,
  title,
  description,
  action,
  children
}: {
  icon: typeof FileText
  title: string
  description?: string
  action?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <section className="border-border bg-surface space-y-4 rounded-2xl border p-5 shadow-xs">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-foreground flex items-center gap-2.5 text-base font-semibold">
            <div className="bg-accent/10 rounded-lg p-1.5">
              <Icon className="text-accent h-4 w-4" />
            </div>
            {title}
          </h2>
          {description && (
            <p className="text-muted mt-0.5 text-xs">{description}</p>
          )}
        </div>
        {action}
      </div>
      {children}
    </section>
  )
}

export function PreferencesForm({
  accountId,
  initial,
  hasSaved,
  voiceEmoji,
  learned: initialLearned = {}
}: {
  accountId: string
  initial: PreferencesPayload
  /** False until preferences are first saved, when every value is a default. */
  hasSaved: boolean
  /** The voice's emoji level: LinkedIn's, and professional platforms' by default. */
  voiceEmoji: EmojiLevel
  /** Each platform's style learned from its posts; saved apart from the form. */
  learned?: Partial<Record<PlatformId, LearnedStyleValue>>
}) {
  // Learning saves at once, so Cancel never puts these back.
  const [learned, setLearned] = useState(initialLearned)
  const [ideasPerRun, setIdeasPerRun] = useState(initial.ideasPerRun)
  const [constraints, setConstraints] = useState(initial.post_constraints)
  const [bannedTopicsInput, setBannedTopicsInput] = useState(
    initial.guardrails.banned_topics.join(', ')
  )
  const [complianceNotes, setComplianceNotes] = useState(
    initial.guardrails.compliance_notes
  )
  const initialChannels = initial.channels ?? {
    enabledFormats: ['linkedin.post'],
    settings: {}
  }
  const [enabledFormats, setEnabledFormats] = useState<string[]>(
    initialChannels.enabledFormats
  )
  const [channelSettings, setChannelSettings] = useState<ChannelSettings>(
    initialChannels.settings
  )
  const toggleFormat = (id: FormatId, on: boolean) =>
    setEnabledFormats(current =>
      on ? [...current, id] : current.filter(f => f !== id)
    )
  const setNote = (
    platform: PlatformId,
    field: 'audience' | 'tone',
    value: string
  ) =>
    setChannelSettings(current => ({
      ...current,
      [platform]: { ...current[platform], [field]: value }
    }))
  const setStyle = (platform: PlatformId, style: ContentStyle) =>
    setChannelSettings(current => ({
      ...current,
      [platform]: { ...current[platform], style }
    }))
  // Undefined follows the platform's style (defaultEmojiOf).
  const setEmoji = (platform: PlatformId, emoji: EmojiLevel | undefined) =>
    setChannelSettings(current => ({
      ...current,
      [platform]: { ...current[platform], emoji }
    }))
  // The platforms with a format turned on: each has a style.
  const activePlatforms = platformsOf(
    FORMAT_IDS.filter(f => enabledFormats.includes(f))
  )
  // Other than LinkedIn, which takes its audience and tone from the profile
  // and voice, each also has notes.
  const notePlatforms = activePlatforms.filter(p => p !== 'linkedin')

  const [error, setError] = useState<string | null>(null)

  // AI setup suggestions fill blank settings only; saving is still manual.
  const prefill = useSectionPrefill<PreferencesValues>({
    draftKey: accountId,
    section: 'preferences',
    getCurrent: () => ({
      bannedTopics: splitList(bannedTopicsInput),
      complianceNotes
    }),
    setValues: next => {
      if (next.bannedTopics !== undefined)
        setBannedTopicsInput(next.bannedTopics.join(', '))
      if (next.complianceNotes !== undefined)
        setComplianceNotes(next.complianceNotes)
    },
    suggestionValues: s => preferencesSuggestionValues(s.preferences),
    isBlank: () => !hasSaved
  })

  // Runs from the header's Save; false keeps the user on this step.
  const save = async (): Promise<boolean> => {
    setError(null)
    try {
      const saved = await savePreferences(accountId, {
        ideasPerRun,
        post_constraints: constraints,
        guardrails: {
          banned_topics: splitList(bannedTopicsInput),
          compliance_notes: complianceNotes
        },
        channels: { enabledFormats, settings: channelSettings }
      })
      if (!saved.success) throw new Error(saved.error)
      showToast({
        type: 'success',
        title: 'Preferences Saved',
        message: 'Content preferences saved successfully.'
      })
      prefill.markSaved()
      return true
    } catch (err: any) {
      setError(err.message || 'Failed to save preferences')
      showToast({
        type: 'error',
        title: 'Save Failed',
        message: err.message || 'Failed to save preferences'
      })
      return false
    }
  }
  useStepSave(save)

  // The header's Cancel puts every setting back to what is saved.
  const resetToSaved = () => {
    prefill.undo()
    setIdeasPerRun(initial.ideasPerRun)
    setConstraints(initial.post_constraints)
    setBannedTopicsInput(initial.guardrails.banned_topics.join(', '))
    setComplianceNotes(initial.guardrails.compliance_notes)
    setEnabledFormats(initialChannels.enabledFormats)
    setChannelSettings(initialChannels.settings)
    setError(null)
  }
  // Settings the AI filled in are unsaved changes, so they keep the form open.
  const editing = useStepView({
    dirty: prefill.active && prefill.filled.length > 0,
    onCancel: resetToSaved
  })

  return (
    <div className="space-y-5">
      {error && (
        <div className="rounded-xl border border-rose-500/20 bg-rose-500/10 p-4 text-sm text-rose-600 dark:text-rose-400">
          {error}
        </div>
      )}

      <PrefillBanner section="preferences" prefill={prefill} />

      {/* 1. Ideas */}
      <Section icon={FileText} title="Ideas" description="What each run suggests.">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="text-foreground mb-1 block text-xs font-medium">
              Ideas per run
            </label>
            <Select
              value={ideasPerRun}
              onChange={e => setIdeasPerRun(Number(e.target.value))}
            >
              {Array.from(new Set([...IDEAS_PER_RUN_OPTIONS, ideasPerRun]))
                .sort((a, b) => a - b)
                .map(n => (
                  <option key={n} value={n}>
                    {n} ideas
                  </option>
                ))}
            </Select>
          </div>

          <div>
            <p className="text-foreground mb-1 text-xs font-medium">Call to action</p>
            {editing ? (
              <label className="border-border bg-surface-hover flex cursor-pointer items-center gap-3 rounded-md border px-3 py-2">
                <input
                  type="checkbox"
                  checked={constraints.cta_required}
                  onChange={e =>
                    setConstraints({
                      ...constraints,
                      cta_required: e.target.checked
                    })
                  }
                  className="accent-accent"
                />
                <span className="text-foreground text-sm">End every post with one</span>
              </label>
            ) : (
              // The checkbox is hidden while viewing, so say which it is.
              <p className="text-foreground py-2 text-sm">
                {constraints.cta_required ? 'At the end of every post' : 'Off'}
              </p>
            )}
          </div>
        </div>
      </Section>

      {/* 2. Platforms */}
      <Section
        icon={Share2}
        title="Platforms"
        description="The kinds of posts written for each platform."
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {/* While viewing, only the platforms with something turned on: the
              checkboxes are hidden then, so an off format would look on. */}
          {(editing ? CREATABLE_PLATFORMS : activePlatforms).map(platform => (
            <fieldset
              key={platform}
              className="border-border min-w-0 rounded-lg border p-3"
            >
              <legend className="text-foreground flex items-center gap-1.5 px-1 text-xs font-semibold">
                <PlatformMark platform={platform} colored className="h-3.5 w-3.5" />
                {PLATFORMS[platform].label}
              </legend>
              <div className="space-y-1.5">
                {CREATABLE_FORMATS.filter(
                  f =>
                    FORMATS[f].platform === platform &&
                    (editing || enabledFormats.includes(f))
                ).map(
                  id => (
                    <label
                      key={id}
                      className="flex cursor-pointer items-center gap-2.5 text-xs"
                    >
                      <input
                        type="checkbox"
                        id={`format-${id}`}
                        checked={enabledFormats.includes(id)}
                        onChange={e => toggleFormat(id, e.target.checked)}
                        className="accent-accent"
                      />
                      <span className="text-foreground font-medium">
                        {FORMATS[id].label}
                      </span>
                      <span className="text-muted">
                        {FORMATS[id].limits.seconds
                          ? `script for a ~${FORMATS[id].limits.seconds.target}s video`
                          : `up to ${FORMATS[id].limits.maxChars.toLocaleString()} characters${FORMATS[id].structure === 'thread' ? ' a post' : ''}`}
                      </span>
                    </label>
                  )
                )}
              </div>
            </fieldset>
          ))}
        </div>
        {enabledFormats.length === 0 && (
          <p className="text-xs text-rose-600 dark:text-rose-400">
            Turn on at least one format.
          </p>
        )}
      </Section>

      {/* 3. Style per platform */}
      {activePlatforms.length > 0 && (
        <Section
          icon={Mic}
          title="Style per platform"
          description="How posts sound on each platform."
        >
          <div className="space-y-2">
            <PlatformStyles
              platforms={activePlatforms}
              value={Object.fromEntries(
                activePlatforms.map(p => [p, styleOf(channelSettings, p)])
              )}
              onChange={setStyle}
            />
          </div>

          {notePlatforms.map(platform => {
            const label = PLATFORMS[platform].label
            const defaultEmoji = defaultEmojiOf(channelSettings, platform, voiceEmoji)
            return (
              <fieldset
                key={platform}
                className="border-border min-w-0 space-y-3 rounded-lg border p-3"
              >
                <legend className="text-foreground flex items-center gap-1.5 px-1 text-xs font-semibold">
                  <PlatformMark platform={platform} colored className="h-3.5 w-3.5" />
                  {label}
                </legend>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="min-w-0">
                    <label
                      htmlFor={`audience-${platform}`}
                      className="text-foreground mb-1 block text-xs font-medium"
                    >
                      Who follows you here (optional)
                    </label>
                    <TextArea
                      id={`audience-${platform}`}
                      autoComplete="off"
                      rows={2}
                      maxRows={10}
                      value={channelSettings[platform]?.audience ?? ''}
                      onChange={e => setNote(platform, 'audience', e.target.value)}
                      placeholder={editing ? 'e.g. Customers and local followers' : 'Not set'}
                      className="leading-relaxed"
                    />
                  </div>
                  <div className="min-w-0">
                    <label
                      htmlFor={`tone-${platform}`}
                      className="text-foreground mb-1 block text-xs font-medium"
                    >
                      How you sound here (optional)
                    </label>
                    <TextArea
                      id={`tone-${platform}`}
                      autoComplete="off"
                      rows={2}
                      maxRows={10}
                      value={channelSettings[platform]?.tone ?? ''}
                      onChange={e => setNote(platform, 'tone', e.target.value)}
                      placeholder={editing ? 'e.g. Lighter, more personal, first names' : 'Not set'}
                      className="leading-relaxed"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="min-w-0">
                    <label
                      htmlFor={`emoji-${platform}`}
                      className="text-foreground mb-1 block text-xs font-medium"
                    >
                      Emoji
                    </label>
                    <Select
                      id={`emoji-${platform}`}
                      value={channelSettings[platform]?.emoji ?? ''}
                      onChange={e =>
                        setEmoji(
                          platform,
                          isEmojiLevel(e.target.value) ? e.target.value : undefined
                        )
                      }
                    >
                      <option value="">
                        Default: {EMOJI_LABELS[defaultEmoji]}
                      </option>
                      {EMOJI_LEVELS.map(level => (
                        <option key={level} value={level}>
                          {EMOJI_LABELS[level]}
                        </option>
                      ))}
                    </Select>
                  </div>
                </div>
                <LearnedStyle
                  accountId={accountId}
                  platform={platform}
                  value={learned[platform] ?? null}
                  onChange={next =>
                    setLearned(current => {
                      const { [platform]: _old, ...rest } = current
                      return next ? { ...rest, [platform]: next } : rest
                    })
                  }
                />
              </fieldset>
            )
          })}
        </Section>
      )}

      {/* 4. Guardrails */}
      <Section
        icon={ShieldCheck}
        title="Preference Rules"
        description="Guardrails every idea and post follows. A draft that breaks one is flagged in its checks."
      >
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <RulePanel
            icon={Ban}
            title="Topics to avoid"
            badge={
              splitList(bannedTopicsInput).length > 0 && (
                <span className="bg-surface-hover text-muted rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums">
                  {splitList(bannedTopicsInput).length}
                </span>
              )
            }
            hint={
              editing
                ? 'Posts never cover these. Press Enter or a comma to add one.'
                : 'Posts never cover these.'
            }
          >
            <TopicChips
              value={bannedTopicsInput}
              onChange={setBannedTopicsInput}
              editing={editing}
            />
          </RulePanel>

          <RulePanel
            icon={ListChecks}
            title="Rules posts must follow"
            badge={
              <span className="text-muted text-[10px] font-medium">
                Optional
              </span>
            }
          >
            {/* Fixed height (~5 lines); longer notes scroll inside the box
                rather than clipping or stretching the page. */}
            <TextArea
              autoComplete="off"
              rows={editing ? 4 : 1}
              maxRows={14}
              value={complianceNotes}
              onChange={e => setComplianceNotes(e.target.value)}
              placeholder={editing ? 'e.g. Never mention client names without approval.' : 'None'}
              className="scrollbar-visible leading-relaxed"
              aria-label="Rules posts must follow"
            />
            {editing && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-muted text-[11px]">Examples:</span>
                {RULE_EXAMPLES.filter(
                  rule =>
                    !complianceNotes
                      .split('\n')
                      .some(line => sameText(line, rule))
                ).map(rule => (
                  <button
                    key={rule}
                    type="button"
                    onClick={() =>
                      setComplianceNotes(current =>
                        current.trim() ? `${current.trimEnd()}\n${rule}` : rule
                      )
                    }
                    className="border-border text-muted hover:text-foreground hover:bg-surface-hover inline-flex cursor-pointer items-center gap-1 rounded-full border border-dashed px-2 py-0.5 text-[11px] transition-colors"
                  >
                    <Plus className="h-3 w-3" />
                    {rule.replace(/\.$/, '')}
                  </button>
                ))}
              </div>
            )}
          </RulePanel>
        </div>
      </Section>
    </div>
  )
}
