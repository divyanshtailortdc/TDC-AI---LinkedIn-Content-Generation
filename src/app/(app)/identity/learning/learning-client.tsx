'use client'

import { Button } from '@/components/button'
import { ConfirmPopover } from '@/components/confirm-popover'
import { PageHeader } from '@/components/page-header'
import { IDENTITY_PATH } from '@/lib/identity-path'
import { showToast } from '@/components/toast-notification'
import { EmptyState } from '@/components/ui/empty-state'
import { LABEL_CLASS, Select, TextArea } from '@/components/ui/field'
import { SectionCard } from '@/components/ui/section-card'
import { StatTile } from '@/components/ui/stat-tile'
import { StatusChip } from '@/components/ui/status-chip'
import { TimeAgo } from '@/components/ui/time-ago'
import { cn } from '@/lib/cn'
import type { LearningMetrics, OutcomeGroup } from '@/lib/learning/metrics'
import {
  PREFERENCE_CATEGORIES,
  PREFERENCE_CATEGORY_LABELS,
  type PreferenceCategory
} from '@/lib/learning/types'
import {
  BarChart3,
  BookCheck,
  GraduationCap,
  Plus,
  RefreshCw,
  Shuffle,
  Sparkles
} from 'lucide-react'
import { useId, useState } from 'react'
import {
  createPreference,
  forgetLearning,
  learnNow,
  removePreference,
  rewordPreference,
  setLearningOn,
  setPreferenceFollowed
} from './actions'

/** A preference as the page shows it. */
export type PreferenceView = {
  id: string
  category: PreferenceCategory
  rule: string
  origin: 'learned' | 'pattern' | 'user'
  status: 'active' | 'candidate' | 'off'
  platforms: string[]
  support: number
  fromWords: boolean
  userEdited: boolean
  examples: Array<{ before: string | null; after: string | null; note: string | null }>
  updatedAt: string
}

type Overview = {
  enabled: boolean
  harvestedAt: string | null
  distilledAt: string | null
  lastError: string | null
  waiting: number
  outcomes: Partial<Record<string, number>>
}

type Place = { id: string; label: string }

const pct = (part: number, whole: number) =>
  whole > 0 ? `${Math.round((part / whole) * 100)}%` : '—'

/** Fewer reviewed posts than this say nothing about a group. */
const MIN_GROUP = 5

export function LearningClient({
  accountId,
  identityName,
  overview,
  preferences,
  metrics,
  places
}: {
  accountId: string
  identityName: string
  overview: Overview
  preferences: PreferenceView[]
  metrics: LearningMetrics
  places: Place[]
}) {
  const [busy, setBusy] = useState<'learn' | 'toggle' | null>(null)
  const followed = preferences.filter(p => p.status === 'active')
  const seenOnce = preferences.filter(p => p.status === 'candidate')
  const off = preferences.filter(p => p.status === 'off')
  const placeLabel = (id: string) => places.find(p => p.id === id)?.label ?? id

  const runLearn = async () => {
    setBusy('learn')
    const res = await learnNow(accountId)
    setBusy(null)
    if (!res.success) {
      showToast({ type: 'error', title: 'Could not learn just now', message: res.error })
      return
    }
    showToast({
      type: 'success',
      title: res.note ? 'Nothing new to learn' : 'Up to date',
      message:
        res.note ??
        (res.read === 0
          ? 'There was no new feedback to learn from.'
          : `Read ${res.read} piece${res.read === 1 ? '' : 's'} of feedback; ${res.changed} preference${res.changed === 1 ? '' : 's'} changed.`)
    })
  }

  const toggle = async () => {
    setBusy('toggle')
    const res = await setLearningOn(accountId, !overview.enabled)
    setBusy(null)
    if (!res.success) showToast({ type: 'error', title: 'Could not change learning', message: res.error })
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader
        breadcrumbs={[{ label: 'Account Setup', href: IDENTITY_PATH }]}
        title="Learned Preferences"
        description={`What ${identityName}'s edits, rewrite requests and decisions have taught the writer`}
        wrapActions
        actions={
          <>
            <label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
              <input
                type="checkbox"
                role="switch"
                checked={overview.enabled}
                disabled={busy !== null}
                onChange={toggle}
                className="accent-accent h-4 w-4 cursor-pointer"
              />
              Learning {overview.enabled ? 'on' : 'off'}
            </label>
            <Button
              size="sm"
              variant="secondary"
              loading={busy === 'learn'}
              disabled={!overview.enabled || busy !== null}
              onClick={runLearn}
            >
              {busy !== 'learn' && <RefreshCw aria-hidden className="h-3.5 w-3.5" />}
              Learn now
            </Button>
          </>
        }
      />
      <div className="clear-help-button min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
        <div className="mx-auto max-w-5xl space-y-4">
          <StatusLine overview={overview} />

          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatTile
              label="Followed"
              value={followed.length}
              hint="in every new idea, post and blog"
              icon={BookCheck}
              tone={followed.length > 0 ? 'success' : 'neutral'}
            />
            <StatTile
              label="Seen once"
              value={seenOnce.length}
              hint="followed once they come up again"
              icon={Sparkles}
            />
            <StatTile
              label="Approved as written"
              value={pct(
                metrics.groups.reduce((n, g) => n + g.approvedAsWritten, 0),
                metrics.groups.reduce((n, g) => n + g.approved, 0)
              )}
              hint="of approved posts, no edits"
              icon={BarChart3}
            />
            <StatTile
              label="Opening variety"
              value={
                metrics.variety.hookVariety === null
                  ? '—'
                  : `${Math.round(metrics.variety.hookVariety * 100)}%`
              }
              hint={`over the last ${metrics.variety.measured} posts`}
              icon={Shuffle}
            />
          </div>

          <SectionCard
            title="Followed in new content"
            icon={GraduationCap}
            description="Learned from feedback that came up on more than one piece, or that you stated as a rule. They take priority over the general style guidance, never over your guardrails or the facts."
            flush={followed.length > 0}
          >
            {followed.length === 0 ? (
              <EmptyState
                compact
                bordered={false}
                icon={GraduationCap}
                title="Nothing learned yet"
                description="Edit, reject or ask for rewrites of posts as usual. When the same change comes up on two pieces, or you say “always” or “never”, it is added here."
              />
            ) : (
              <PreferenceList
                accountId={accountId}
                items={followed}
                places={places}
                placeLabel={placeLabel}
              />
            )}
          </SectionCard>

          {seenOnce.length > 0 && (
            <SectionCard
              title="Seen once"
              icon={Sparkles}
              description="Noticed on one piece only, so it may have been about that piece. It is followed once it comes up again; turn it on to follow it now."
              flush
            >
              <PreferenceList
                accountId={accountId}
                items={seenOnce}
                places={places}
                placeLabel={placeLabel}
              />
            </SectionCard>
          )}

          {off.length > 0 && (
            <SectionCard
              title="Turned off"
              description="Never followed, and never learned again from the same feedback."
              flush
            >
              <PreferenceList
                accountId={accountId}
                items={off}
                places={places}
                placeLabel={placeLabel}
              />
            </SectionCard>
          )}

          <AddPreference accountId={accountId} places={places} />

          <Outcomes groups={metrics.groups} />
          <Variety metrics={metrics} />

          <SectionCard
            title="Start over"
            description="Forget everything learned for this identity. Feedback from before now is not read again. Preferences you wrote or edited yourself stay."
          >
            <ConfirmPopover
              title="Forget what was learned?"
              description="Learned preferences are deleted and feedback so far is set aside. Your own preferences stay."
              confirmLabel="Forget"
              onConfirm={async () => {
                const res = await forgetLearning(accountId)
                if (!res.success) {
                  showToast({ type: 'error', title: 'Could not reset', message: res.error })
                  return
                }
                showToast({ type: 'success', title: 'Learning starts over', message: 'New feedback is learned from now on.' })
              }}
            >
              <Button size="sm" variant="secondary" className="hover:text-rose-500">
                Forget what was learned
              </Button>
            </ConfirmPopover>
          </SectionCard>
        </div>
      </div>
    </div>
  )
}

function StatusLine({ overview }: { overview: Overview }) {
  return (
    <div className="text-muted flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
      {overview.enabled ? (
        <StatusChip tone="success">Learning</StatusChip>
      ) : (
        <StatusChip tone="neutral">Off: new content ignores these preferences</StatusChip>
      )}
      {overview.distilledAt ? (
        <TimeAgo value={overview.distilledAt} prefix="Last learned" />
      ) : (
        <span>Not learned from feedback yet</span>
      )}
      {overview.waiting > 0 && (
        <span>
          {overview.waiting} piece{overview.waiting === 1 ? '' : 's'} of feedback waiting
        </span>
      )}
      {overview.lastError && (
        <span className="text-rose-500">Last attempt failed: {overview.lastError}</span>
      )}
    </div>
  )
}

function originLabel(p: PreferenceView): string {
  if (p.origin === 'user') return 'Your rule'
  if (p.userEdited) return 'Learned, edited by you'
  if (p.fromWords) return 'From your words'
  return p.origin === 'pattern' ? 'From your edits' : 'Learned'
}

function PreferenceList({
  accountId,
  items,
  places,
  placeLabel
}: {
  accountId: string
  items: PreferenceView[]
  places: Place[]
  placeLabel: (id: string) => string
}) {
  const grouped = PREFERENCE_CATEGORIES.map(category => ({
    category,
    items: items.filter(p => p.category === category)
  })).filter(g => g.items.length > 0)
  return (
    <div className="divide-border border-border divide-y border-t">
      {grouped.map(group => (
        <div key={group.category} className="px-4 py-3 sm:px-5">
          <p className="text-muted mb-2 text-[11px] font-semibold tracking-[0.12em] uppercase">
            {PREFERENCE_CATEGORY_LABELS[group.category]}
          </p>
          <ul className="space-y-3">
            {group.items.map(p => (
              <PreferenceRow
                key={`${p.id}:${p.updatedAt}`}
                accountId={accountId}
                pref={p}
                places={places}
                placeLabel={placeLabel}
              />
            ))}
          </ul>
        </div>
      ))}
    </div>
  )
}

function PreferenceRow({
  accountId,
  pref,
  places,
  placeLabel
}: {
  accountId: string
  pref: PreferenceView
  places: Place[]
  placeLabel: (id: string) => string
}) {
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)

  const follow = async (on: boolean) => {
    setBusy(true)
    const res = await setPreferenceFollowed(accountId, pref.id, on)
    setBusy(false)
    if (!res.success) showToast({ type: 'error', title: 'Could not change it', message: res.error })
  }

  if (editing) {
    return (
      <li>
        <PreferenceForm
          places={places}
          initial={{ rule: pref.rule, category: pref.category, platforms: pref.platforms }}
          submitLabel="Save"
          onCancel={() => setEditing(false)}
          onSubmit={async value => {
            const res = await rewordPreference(accountId, pref.id, value)
            if (!res.success) return res.error
            setEditing(false)
            return null
          }}
        />
      </li>
    )
  }

  return (
    <li className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0 space-y-1">
        <p className={cn('text-foreground text-sm', pref.status === 'off' && 'text-muted line-through')}>
          {pref.rule}
        </p>
        <p className="text-muted text-[11px]">
          {[
            originLabel(pref),
            pref.support > 0 ? `seen on ${pref.support} piece${pref.support === 1 ? '' : 's'}` : null,
            pref.platforms.length > 0 ? pref.platforms.map(placeLabel).join(', ') : 'everywhere'
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
        {pref.examples.length > 0 && (
          <details className="text-muted text-xs">
            <summary className="cursor-pointer select-none">What it was learned from</summary>
            <ul className="mt-1.5 space-y-1.5">
              {pref.examples.map((e, i) => (
                <li key={i} className="border-border rounded-md border px-2.5 py-1.5 leading-relaxed">
                  {e.note && <p>You asked: “{e.note}”</p>}
                  {e.before && <p className="line-through opacity-80">{e.before}</p>}
                  {e.after && <p className="text-foreground">{e.after}</p>}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-3 text-xs font-medium">
        {pref.status === 'active' ? (
          <button type="button" disabled={busy} onClick={() => follow(false)} className="text-muted hover:text-foreground disabled:opacity-50">
            Turn off
          </button>
        ) : (
          <button type="button" disabled={busy} onClick={() => follow(true)} className="text-accent hover:text-accent-hover disabled:opacity-50">
            {pref.status === 'candidate' ? 'Follow now' : 'Turn on'}
          </button>
        )}
        <button type="button" disabled={busy} onClick={() => setEditing(true)} className="text-muted hover:text-foreground disabled:opacity-50">
          Edit
        </button>
        <ConfirmPopover
          title="Delete this preference?"
          description={
            pref.origin === 'user'
              ? 'It is no longer followed.'
              : 'It may be learned again if the same feedback keeps coming. Turn it off instead to never follow it.'
          }
          confirmLabel="Delete"
          disabled={busy}
          onConfirm={async () => {
            const res = await removePreference(accountId, pref.id)
            if (!res.success) showToast({ type: 'error', title: 'Could not delete it', message: res.error })
          }}
        >
          <button type="button" disabled={busy} className="text-muted hover:text-rose-500 disabled:opacity-50">
            Delete
          </button>
        </ConfirmPopover>
      </div>
    </li>
  )
}

type FormValue = { rule: string; category: PreferenceCategory; platforms: string[] }

function PreferenceForm({
  places,
  initial,
  submitLabel,
  onSubmit,
  onCancel
}: {
  places: Place[]
  initial: FormValue
  submitLabel: string
  /** The error to show, or null when it saved. */
  onSubmit: (value: FormValue) => Promise<string | null>
  onCancel?: () => void
}) {
  const [value, setValue] = useState<FormValue>(initial)
  const [saving, setSaving] = useState(false)
  const ruleId = useId()
  const categoryId = useId()
  const [error, setError] = useState<string | null>(null)

  const submit = async () => {
    setSaving(true)
    setError(null)
    const failed = await onSubmit(value)
    setSaving(false)
    if (failed) setError(failed)
  }

  return (
    <div className="space-y-3">
      <div>
        <label htmlFor={ruleId} className={LABEL_CLASS}>
          The preference
        </label>
        <TextArea
          id={ruleId}
          rows={2}
          maxLength={220}
          value={value.rule}
          onChange={e => setValue(v => ({ ...v, rule: e.target.value }))}
          placeholder="e.g. Never open a post with a question."
        />
      </div>
      <div className="flex flex-wrap items-end gap-4">
        <div>
          <label htmlFor={categoryId} className={LABEL_CLASS}>
            About
          </label>
          <Select
            id={categoryId}
            value={value.category}
            onChange={e => setValue(v => ({ ...v, category: e.target.value as PreferenceCategory }))}
            wrapperClassName="w-48"
          >
            {PREFERENCE_CATEGORIES.map(c => (
              <option key={c} value={c}>
                {PREFERENCE_CATEGORY_LABELS[c]}
              </option>
            ))}
          </Select>
        </div>
        <fieldset className="min-w-0">
          <legend className="text-foreground mb-1.5 text-sm font-medium">Where</legend>
          <div className="flex flex-wrap gap-x-3 gap-y-1.5">
            {places.map(place => (
              <label key={place.id} className="text-foreground flex items-center gap-1.5 text-xs">
                <input
                  type="checkbox"
                  checked={value.platforms.includes(place.id)}
                  onChange={e =>
                    setValue(v => ({
                      ...v,
                      platforms: e.target.checked
                        ? [...v.platforms, place.id]
                        : v.platforms.filter(p => p !== place.id)
                    }))
                  }
                  className="accent-accent h-3.5 w-3.5"
                />
                {place.label}
              </label>
            ))}
          </div>
          <p className="text-muted mt-1 text-[11px]">None ticked: everywhere.</p>
        </fieldset>
      </div>
      {error && <p className="text-xs text-rose-500">{error}</p>}
      <div className="flex items-center gap-2">
        <Button size="sm" loading={saving} disabled={value.rule.trim().length < 8} onClick={submit}>
          {submitLabel}
        </Button>
        {onCancel && (
          <Button size="sm" variant="secondary" disabled={saving} onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
    </div>
  )
}

function AddPreference({ accountId, places }: { accountId: string; places: Place[] }) {
  const [open, setOpen] = useState(false)
  const [round, setRound] = useState(0)
  return (
    <SectionCard
      title="Add your own"
      icon={Plus}
      description="A rule you want followed from now on, in your own words. Learning never changes it."
      actions={
        !open && (
          <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
            <Plus aria-hidden className="h-3.5 w-3.5" />
            Add a preference
          </Button>
        )
      }
    >
      {open && (
        <PreferenceForm
          key={round}
          places={places}
          initial={{ rule: '', category: 'tone', platforms: [] }}
          submitLabel="Add"
          onCancel={() => setOpen(false)}
          onSubmit={async value => {
            const res = await createPreference(accountId, value)
            if (!res.success) return res.error
            setRound(r => r + 1)
            setOpen(false)
            showToast({ type: 'success', title: 'Preference added', message: 'New content follows it from now on.' })
            return null
          }}
        />
      )}
    </SectionCard>
  )
}

function Outcomes({ groups }: { groups: OutcomeGroup[] }) {
  const label: Record<OutcomeGroup['key'], string> = {
    guided: 'With learned preferences',
    unguided: 'Without'
  }
  const shown = groups.filter(g => g.reviewed > 0 || g.rewritten > 0)
  return (
    <SectionCard
      title="Is it working?"
      icon={BarChart3}
      description="Posts of the last four months, by whether they were written with learned preferences. Fewer edits and rewrite requests mean the writer has learned."
    >
      {shown.length === 0 ? (
        <p className="text-muted text-sm">No posts have been approved or rejected yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[32rem] text-left text-sm">
            <thead className="text-muted text-[11px] tracking-wide uppercase">
              <tr>
                <th className="py-1.5 pr-3 font-semibold">Posts</th>
                <th className="py-1.5 pr-3 font-semibold">Reviewed</th>
                <th className="py-1.5 pr-3 font-semibold">Approved</th>
                <th className="py-1.5 pr-3 font-semibold">As written</th>
                <th className="py-1.5 pr-3 font-semibold">Changed on average</th>
                <th className="py-1.5 font-semibold">Rewrite requested</th>
              </tr>
            </thead>
            <tbody className="divide-border divide-y">
              {shown.map(g => (
                <tr key={g.key}>
                  <td className="text-foreground py-2 pr-3 font-medium">
                    {label[g.key]}
                    {g.reviewed < MIN_GROUP && (
                      <span className="text-muted block text-[11px] font-normal">too few to compare yet</span>
                    )}
                  </td>
                  <td className="py-2 pr-3">{g.reviewed}</td>
                  <td className="py-2 pr-3">{pct(g.approved, g.reviewed)}</td>
                  <td className="py-2 pr-3">{pct(g.approvedAsWritten, g.approved)}</td>
                  <td className="py-2 pr-3">
                    {g.meanEdit === null ? '—' : `${Math.round(g.meanEdit * 100)}% of the words`}
                  </td>
                  <td className="py-2">{g.rewritten}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </SectionCard>
  )
}

function Variety({ metrics }: { metrics: LearningMetrics }) {
  const v = metrics.variety
  const rows: Array<[string, string]> = [
    [
      'Most used opening',
      v.topStyle ? `${v.topStyle.label} (${v.topStyle.count} of ${v.measured})` : '—'
    ],
    ['Openings used twice', v.measured > 0 ? String(v.repeatedOpenings) : '—'],
    [
      'One shape taking over',
      v.dominantShape ? `${v.dominantShape.label}: ${v.dominantShape.count} of the last ${v.dominantShape.of}` : 'No'
    ],
    [
      'Closest to an earlier post',
      v.closeness.mean === null
        ? '—'
        : `${Math.round(v.closeness.mean * 100)}% alike on average; ${v.closeness.caught} first draft${v.closeness.caught === 1 ? '' : 's'} retold for repeating one${v.closeness.stillClose > 0 ? `, ${v.closeness.stillClose} still close` : ''}`
    ]
  ]
  return (
    <SectionCard
      title="How varied the posts are"
      icon={Shuffle}
      description="New posts are steered away from the openings, shapes and wording the recent ones used, and rewritten when one says what an earlier post already said."
    >
      {v.measured === 0 ? (
        <p className="text-muted text-sm">No posts yet.</p>
      ) : (
        <div className="space-y-3">
          <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
            {rows.map(([term, value]) => (
              <div key={term}>
                <dt className="text-muted text-[11px] font-semibold tracking-wide uppercase">{term}</dt>
                <dd className="text-foreground text-sm">{value}</dd>
              </div>
            ))}
          </dl>
          {v.phrases.length > 0 && (
            <div>
              <p className="text-muted text-[11px] font-semibold tracking-wide uppercase">
                Wording the recent posts keep reusing
              </p>
              <p className="text-foreground mt-0.5 text-sm">
                {v.phrases.map(p => `“${p.phrase}” (${p.count} posts)`).join(', ')}
              </p>
            </div>
          )}
        </div>
      )}
    </SectionCard>
  )
}
