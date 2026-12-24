'use client'

import { Button } from '@/components/button'
import { ConfirmPopover } from '@/components/confirm-popover'
import { PlatformMark } from '@/components/platform-mark'
import { showToast } from '@/components/toast-notification'
import { LABEL_CLASS, Select, TextArea, TextField } from '@/components/ui/field'
import { StatusChip } from '@/components/ui/status-chip'
import type {
  CompetitorFinding,
  CompetitorIntelligenceBrief,
  CompetitorResearchView,
  CompetitorView
} from '@/lib/competitors/types'
import { MAX_COMPETITORS } from '@/lib/competitors/types'
import { formatAbsoluteDate, formatAbsoluteDateTime } from '@/lib/format-date'
import { useHasMounted } from '@/lib/hooks/use-has-mounted'
import { PLATFORM_IDS, PLATFORMS, type PlatformId } from '@/lib/platforms'
import { CONFIGURATIONS_SETTINGS_PATH } from '@/lib/settings-path'
import {
  ChevronDown,
  ExternalLink,
  Globe,
  Pencil,
  Plus,
  RefreshCw,
  Settings2,
  Swords,
  Trash2,
  X
} from 'lucide-react'
import Link from 'next/link'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  addCompetitorAction,
  loadCompetitorsAction,
  refreshCompetitorResearchAction,
  removeCompetitorAction,
  updateCompetitorAction
} from './actions'

type PageState = {
  competitors: CompetitorView[]
  research: CompetitorResearchView
  brief: CompetitorIntelligenceBrief | null
  enabled: boolean
}

type Draft = {
  id?: string
  name: string
  websiteUrl: string
  profiles: Array<{ platform: PlatformId; url: string }>
  notes: string
}

const EMPTY_DRAFT: Draft = {
  name: '',
  websiteUrl: '',
  profiles: [{ platform: 'linkedin', url: '' }],
  notes: ''
}

const POLL_MS = 5000

const ICON_BUTTON =
  'text-muted hover:text-foreground hover:bg-surface-hover inline-flex h-7 w-7 items-center justify-center rounded-md disabled:opacity-40'

export function CompetitorsClient({
  initialCompetitors,
  initialResearch,
  initialBrief,
  initialEnabled,
  refreshDays
}: {
  initialCompetitors: CompetitorView[]
  initialResearch: CompetitorResearchView
  initialBrief: CompetitorIntelligenceBrief | null
  initialEnabled: boolean
  refreshDays: number
}) {
  const mounted = useHasMounted()
  const [state, setState] = useState<PageState>({
    competitors: initialCompetitors,
    research: initialResearch,
    brief: initialBrief,
    enabled: initialEnabled
  })
  const [draft, setDraft] = useState<Draft | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)

  const { competitors, research, brief, enabled } = state
  // The last status seen, so the poll can tell when a run finished.
  const lastStatus = useRef(research.status)
  useEffect(() => {
    lastStatus.current = research.status
  }, [research.status])
  const active = research.status === 'refreshing' || research.queued

  const apply = useCallback(
    (
      result: Awaited<ReturnType<typeof loadCompetitorsAction>>,
      failTitle: string
    ): boolean => {
      if (!result.success) {
        showToast({ type: 'error', title: failTitle, message: result.error })
        return false
      }
      const { success: _ok, ...next } = result
      setState(next)
      return true
    },
    []
  )

  // While research is queued or running, follow it; it keeps running when
  // the user leaves the page, and the page shows where it got to on return.
  useEffect(() => {
    if (!active) return
    const timer = setInterval(async () => {
      const result = await loadCompetitorsAction()
      if (result.success) {
        const { success: _ok, ...next } = result
        const was = lastStatus.current
        lastStatus.current = next.research.status
        if (was === 'refreshing' && next.research.status === 'ready') {
          showToast({
            type: 'success',
            title: 'Competitor research updated',
            message: 'New ideas will use it.'
          })
        } else if (was === 'refreshing' && next.research.status === 'failed') {
          showToast({
            type: 'error',
            title: 'Competitor research failed',
            message: next.research.error ?? 'It will be retried.'
          })
        }
        setState(next)
      }
    }, POLL_MS)
    return () => clearInterval(timer)
  }, [active])

  const refresh = async () => {
    setBusy('refresh')
    try {
      if (
        apply(
          await refreshCompetitorResearchAction(),
          'Could not start research'
        )
      ) {
        showToast({
          type: 'success',
          title: 'Research started',
          message: 'It runs in the background; you can leave this page.'
        })
      }
    } finally {
      setBusy(null)
    }
  }

  const save = async () => {
    if (!draft) return
    setBusy('save')
    setFormError(null)
    try {
      const payload = {
        name: draft.name,
        websiteUrl: draft.websiteUrl || null,
        profiles: draft.profiles.filter(p => p.url.trim()),
        notes: draft.notes
      }
      const result = draft.id
        ? await updateCompetitorAction(draft.id, payload)
        : await addCompetitorAction(payload)
      if (!result.success) {
        setFormError(result.error)
        return
      }
      const { success: _ok, ...next } = result
      setState(next)
      setDraft(null)
      showToast({
        type: 'success',
        title: draft.id ? 'Competitor updated' : 'Competitor added',
        message: enabled
          ? 'It is researched on the next refresh.'
          : 'Turn on Competitor Intelligence in Settings → Configurations to research it.'
      })
    } finally {
      setBusy(null)
    }
  }

  const remove = async (id: string) => {
    setBusy(`remove-${id}`)
    try {
      if (apply(await removeCompetitorAction(id), 'Competitor not removed')) {
        showToast({
          type: 'success',
          title: 'Competitor removed',
          message: 'The next refresh no longer covers it.'
        })
      }
    } finally {
      setBusy(null)
    }
  }

  const canAdd = competitors.length < MAX_COMPETITORS

  return (
    <div className="space-y-5">
      {/* The capability and its research status */}
      <section className="border-border bg-surface space-y-4 rounded-2xl border p-5 shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="text-foreground flex items-center gap-2.5 text-base font-semibold">
              <span className="bg-accent/10 rounded-lg p-1.5">
                <Swords className="text-accent h-4 w-4" />
              </span>
              Competitor Intelligence
              <span className="text-muted text-[11px] font-medium">
                Optional
              </span>
            </h2>
            <p className="text-muted mt-1 max-w-2xl text-xs leading-relaxed">
              Researches your competitors’ public content in the background, so
              ideas can cover what they miss and say what they do not. Only
              public search results and their own websites are read; nothing is
              ever made up. Skip this step if you do not want it.
            </p>
          </div>
          {/* Turned on or off in Settings → Configurations, with the other AI features. */}
          <div className="flex flex-col items-end gap-1">
            <StatusChip tone={enabled ? 'success' : 'neutral'}>
              {enabled ? 'On' : 'Off'}
            </StatusChip>
            <Link
              href={CONFIGURATIONS_SETTINGS_PATH}
              className="text-accent inline-flex items-center gap-1 text-xs font-medium hover:underline"
            >
              <Settings2 className="h-3 w-3" />
              {enabled ? 'Change in Settings' : 'Turn on in Settings'}
            </Link>
          </div>
        </div>

        <div className="border-border flex flex-wrap items-center justify-between gap-3 border-t pt-4">
          <ResearchStatus
            research={research}
            enabled={enabled}
            refreshDays={refreshDays}
            mounted={mounted}
            hasCompetitors={competitors.length > 0}
          />
          <Button
            variant="secondary"
            size="sm"
            onClick={refresh}
            loading={busy === 'refresh'}
            disabled={
              !enabled || competitors.length === 0 || active || busy !== null
            }
            title={
              !enabled
                ? 'Turn on Competitor Intelligence in Settings → Configurations first'
                : competitors.length === 0
                  ? 'Add a competitor first'
                  : undefined
            }
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh now
          </Button>
        </div>
      </section>

      {/* Competitors */}
      <section className="border-border bg-surface space-y-4 rounded-2xl border p-5 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-foreground text-base font-semibold">
              Competitors
            </h2>
            <p className="text-muted mt-1 text-xs">
              Up to {MAX_COMPETITORS}. Add the public profiles you want
              researched; platforms without one are not guessed at.
            </p>
          </div>
          {!draft && (
            <Button
              size="sm"
              onClick={() => {
                setFormError(null)
                setDraft({
                  ...EMPTY_DRAFT,
                  profiles: [...EMPTY_DRAFT.profiles]
                })
              }}
              disabled={!canAdd || busy !== null}
            >
              <Plus className="h-3.5 w-3.5" />
              Add competitor
            </Button>
          )}
        </div>

        {draft && !draft.id && (
          <CompetitorForm
            draft={draft}
            onChange={setDraft}
            onCancel={() => setDraft(null)}
            onSave={save}
            saving={busy === 'save'}
            error={formError}
          />
        )}

        {competitors.length === 0 && !draft ? (
          <div className="border-border text-muted rounded-xl border border-dashed p-6 text-center text-sm">
            No competitors yet. This step is optional: without competitors,
            ideas are written as before.
          </div>
        ) : (
          <ul className="space-y-3">
            {competitors.map(c =>
              draft?.id === c.id ? (
                <li key={c.id}>
                  <CompetitorForm
                    draft={draft}
                    onChange={setDraft}
                    onCancel={() => setDraft(null)}
                    onSave={save}
                    saving={busy === 'save'}
                    error={formError}
                  />
                </li>
              ) : (
                <li key={c.id} className="border-border rounded-xl border p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-foreground text-sm font-semibold">
                          {c.name}
                        </p>
                        <CompetitorStatus
                          competitor={c}
                          enabled={enabled}
                          mounted={mounted}
                        />
                      </div>
                      {c.websiteUrl && (
                        <a
                          href={c.websiteUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-accent mt-1 inline-flex max-w-full items-center gap-1 text-xs hover:underline"
                        >
                          <Globe className="h-3 w-3 shrink-0" />
                          <span className="truncate">
                            {c.websiteUrl.replace(/^https?:\/\//, '')}
                          </span>
                          {c.coverage?.website.status === 'unreadable' && (
                            <span className="text-amber-700 dark:text-amber-400">
                              · could not be read
                            </span>
                          )}
                        </a>
                      )}
                      {c.notes && (
                        <p className="text-muted mt-1 text-xs leading-relaxed">
                          {c.notes}
                        </p>
                      )}
                      <ul className="mt-2 flex flex-wrap gap-1.5">
                        {c.profiles.map(p => {
                          const cov = c.coverage?.platforms.find(
                            x => x.platform === p.platform
                          )
                          return (
                            <li key={p.platform}>
                              <a
                                href={p.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                title={cov?.note ?? p.url}
                                className="border-border hover:bg-surface-hover inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px]"
                              >
                                <PlatformMark
                                  platform={p.platform}
                                  className="h-3 w-3"
                                />
                                {PLATFORMS[p.platform].name}
                                {cov && (
                                  <span
                                    className={
                                      cov.status === 'found'
                                        ? 'text-muted'
                                        : 'text-amber-700 dark:text-amber-400'
                                    }
                                  >
                                    ·{' '}
                                    {cov.status === 'found'
                                      ? `${cov.sources} found`
                                      : 'nothing public found'}
                                  </span>
                                )}
                              </a>
                            </li>
                          )
                        })}
                      </ul>
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        className={ICON_BUTTON}
                        aria-label={`Edit ${c.name}`}
                        title="Edit"
                        disabled={busy !== null || draft !== null}
                        onClick={() => {
                          setFormError(null)
                          setDraft({
                            id: c.id,
                            name: c.name,
                            websiteUrl: c.websiteUrl ?? '',
                            profiles: c.profiles.length
                              ? c.profiles.map(p => ({ ...p }))
                              : [{ platform: 'linkedin', url: '' }],
                            notes: c.notes
                          })
                        }}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <ConfirmPopover
                        title={`Remove ${c.name}?`}
                        description="It is no longer researched. Ideas already written are not changed."
                        confirmLabel="Remove"
                        onConfirm={() => remove(c.id)}
                        disabled={busy !== null}
                      >
                        <button
                          type="button"
                          className={ICON_BUTTON}
                          aria-label={`Remove ${c.name}`}
                          title="Remove"
                          disabled={busy !== null}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </ConfirmPopover>
                    </div>
                  </div>
                </li>
              )
            )}
          </ul>
        )}
      </section>

      {brief && <BriefSummary brief={brief} enabled={enabled} />}
    </div>
  )
}

function ResearchStatus({
  research,
  enabled,
  refreshDays,
  mounted,
  hasCompetitors
}: {
  research: CompetitorResearchView
  enabled: boolean
  refreshDays: number
  mounted: boolean
  hasCompetitors: boolean
}) {
  const when = (iso: string | null) =>
    iso && mounted ? formatAbsoluteDateTime(iso) : '…'
  let chip: React.ReactNode
  if (!enabled) chip = <StatusChip tone="neutral">Off</StatusChip>
  else if (research.status === 'refreshing')
    chip = (
      <StatusChip tone="info" spinning>
        Researching
      </StatusChip>
    )
  else if (research.queued)
    chip = (
      <StatusChip tone="info" pulse>
        Starting
      </StatusChip>
    )
  else if (research.status === 'failed')
    chip = <StatusChip tone="danger">Failed</StatusChip>
  else if (research.hasBrief && research.outOfDate)
    chip = <StatusChip tone="warning">Out of date</StatusChip>
  else if (research.hasBrief)
    chip = <StatusChip tone="success">Up to date</StatusChip>
  else chip = <StatusChip tone="neutral">Not researched yet</StatusChip>

  const lines: string[] = []
  if (research.status === 'refreshing' && research.startedAt)
    lines.push(
      `Started ${when(research.startedAt)}. It keeps running if you leave this page.`
    )
  if (research.fetchedAt)
    lines.push(`Last researched ${when(research.fetchedAt)}.`)
  if (enabled && research.expiresAt && research.status !== 'refreshing')
    lines.push(
      `Next scheduled refresh ${when(research.expiresAt)} (every ${refreshDays} days).`
    )
  if (
    enabled &&
    !research.fetchedAt &&
    hasCompetitors &&
    research.status !== 'refreshing'
  )
    lines.push('Research runs in the background shortly, or press Refresh now.')
  if (research.outOfDate && enabled)
    lines.push(
      'Competitors changed since the last research; the next refresh covers them.'
    )
  if (!enabled)
    lines.push(
      'No research runs and ideas do not use it. Competitors and past research are kept.'
    )

  return (
    <div className="min-w-0 flex-1 space-y-1">
      <div className="flex items-center gap-2">{chip}</div>
      {lines.map(l => (
        <p key={l} className="text-muted text-xs">
          {l}
        </p>
      ))}
      {research.status === 'failed' && research.error && (
        <p className="text-xs text-rose-600 dark:text-rose-400">
          {research.error}
          {research.attempts > 0 && research.attempts < 3
            ? ' It will be retried automatically.'
            : ''}
        </p>
      )}
    </div>
  )
}

function CompetitorStatus({
  competitor,
  enabled,
  mounted
}: {
  competitor: CompetitorView
  enabled: boolean
  mounted: boolean
}) {
  if (competitor.researchStatus === 'researched' && competitor.researchedAt) {
    return (
      <StatusChip
        tone="success"
        size="xs"
        title={
          mounted
            ? `Researched ${formatAbsoluteDateTime(competitor.researchedAt)}`
            : undefined
        }
      >
        Researched {mounted ? formatAbsoluteDate(competitor.researchedAt) : ''}
      </StatusChip>
    )
  }
  if (competitor.researchStatus === 'pending') {
    return (
      <StatusChip tone="warning" size="xs">
        {enabled ? 'Changed; next refresh' : 'Changed since research'}
      </StatusChip>
    )
  }
  return (
    <StatusChip tone="neutral" size="xs">
      Not researched yet
    </StatusChip>
  )
}

function CompetitorForm({
  draft,
  onChange,
  onCancel,
  onSave,
  saving,
  error
}: {
  draft: Draft
  onChange: (draft: Draft) => void
  onCancel: () => void
  onSave: () => void
  saving: boolean
  error: string | null
}) {
  const used = new Set(draft.profiles.map(p => p.platform))
  const nextPlatform = PLATFORM_IDS.find(p => !used.has(p))
  const setProfile = (i: number, patch: Partial<Draft['profiles'][number]>) =>
    onChange({
      ...draft,
      profiles: draft.profiles.map((p, j) => (j === i ? { ...p, ...patch } : p))
    })
  return (
    <form
      className="border-accent/30 bg-background/40 space-y-4 rounded-xl border p-4"
      onSubmit={e => {
        e.preventDefault()
        onSave()
      }}
    >
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <label className={LABEL_CLASS} htmlFor="competitor-name">
            Company name
          </label>
          <TextField
            id="competitor-name"
            value={draft.name}
            maxLength={120}
            autoComplete="off"
            placeholder="e.g. Acme Analytics"
            onChange={e => onChange({ ...draft, name: e.target.value })}
          />
        </div>
        <div>
          <label className={LABEL_CLASS} htmlFor="competitor-site">
            Website (optional)
          </label>
          <TextField
            id="competitor-site"
            value={draft.websiteUrl}
            autoComplete="off"
            placeholder="acme.com"
            onChange={e => onChange({ ...draft, websiteUrl: e.target.value })}
          />
        </div>
      </div>

      <fieldset className="space-y-2">
        <legend className={LABEL_CLASS}>Public profiles</legend>
        {draft.profiles.map((p, i) => (
          <div
            key={i}
            className="flex flex-wrap items-center gap-2 sm:flex-nowrap"
          >
            <div className="w-full sm:w-40">
              <Select
                aria-label="Platform"
                value={p.platform}
                onChange={e =>
                  setProfile(i, { platform: e.target.value as PlatformId })
                }
              >
                {PLATFORM_IDS.filter(
                  id => id === p.platform || !used.has(id)
                ).map(id => (
                  <option key={id} value={id}>
                    {PLATFORMS[id].name}
                  </option>
                ))}
              </Select>
            </div>
            <div className="min-w-0 flex-1">
              <TextField
                aria-label={`${PLATFORMS[p.platform].name} profile link`}
                value={p.url}
                autoComplete="off"
                placeholder={PROFILE_PLACEHOLDER[p.platform]}
                onChange={e => setProfile(i, { url: e.target.value })}
              />
            </div>
            <button
              type="button"
              className={ICON_BUTTON}
              aria-label="Remove this profile"
              onClick={() =>
                onChange({
                  ...draft,
                  profiles: draft.profiles.filter((_, j) => j !== i)
                })
              }
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
        {nextPlatform && (
          <button
            type="button"
            className="text-accent inline-flex items-center gap-1 text-xs font-medium hover:underline"
            onClick={() =>
              onChange({
                ...draft,
                profiles: [
                  ...draft.profiles,
                  { platform: nextPlatform, url: '' }
                ]
              })
            }
          >
            <Plus className="h-3 w-3" />
            Add a profile
          </button>
        )}
      </fieldset>

      <div>
        <label className={LABEL_CLASS} htmlFor="competitor-notes">
          Notes (optional)
        </label>
        <TextArea
          id="competitor-notes"
          rows={2}
          maxLength={500}
          value={draft.notes}
          placeholder="What they sell, or why they compete with you"
          onChange={e => onChange({ ...draft, notes: e.target.value })}
        />
      </div>

      {error && (
        <p role="alert" className="text-xs text-rose-600 dark:text-rose-400">
          {error}
        </p>
      )}

      <div className="flex justify-end gap-2">
        <Button
          variant="secondary"
          size="sm"
          onClick={onCancel}
          disabled={saving}
        >
          Cancel
        </Button>
        <Button size="sm" type="submit" loading={saving}>
          {draft.id ? 'Save changes' : 'Add competitor'}
        </Button>
      </div>
    </form>
  )
}

const PROFILE_PLACEHOLDER: Record<PlatformId, string> = {
  linkedin: 'linkedin.com/company/acme',
  x: 'x.com/acme',
  threads: 'threads.net/@acme',
  facebook: 'facebook.com/acme',
  instagram: 'instagram.com/acme',
  youtube: 'youtube.com/@acme'
}

function FindingList({
  title,
  items
}: {
  title: string
  items: CompetitorFinding[]
}) {
  if (items.length === 0) return null
  return (
    <div>
      <p className="text-muted mb-1 text-xs font-semibold">{title}</p>
      <ul className="space-y-1 text-xs leading-relaxed">
        {items.map((f, i) => (
          <li key={i} className="text-foreground/85">
            <span className="text-foreground font-medium">{f.title}</span>:{' '}
            {f.detail}
            {f.classification === 'assumption' && (
              <span className="text-muted"> (inferred)</span>
            )}
            {f.sourceUrls[0] && (
              <a
                href={f.sourceUrls[0]}
                target="_blank"
                rel="noopener noreferrer"
                className="text-accent ml-1 inline-flex items-center align-[-1px]"
                aria-label="Source"
              >
                <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}

function BriefSummary({
  brief,
  enabled
}: {
  brief: CompetitorIntelligenceBrief
  enabled: boolean
}) {
  const [open, setOpen] = useState(false)
  return (
    <section className="border-border bg-surface rounded-2xl border p-5 shadow-xs">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(v => !v)}
        className="flex w-full items-center justify-between gap-3 text-left"
      >
        <div>
          <h2 className="text-foreground text-base font-semibold">
            What the research found
          </h2>
          <p className="text-muted mt-1 text-xs">
            {enabled
              ? 'Ideas use a short summary of this.'
              : 'Kept while Competitor Intelligence is off; ideas do not use it.'}
          </p>
        </div>
        <ChevronDown
          className={`text-muted h-4 w-4 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>
      {open && (
        <div className="border-border mt-4 space-y-4 border-t pt-4">
          {brief.summary && (
            <p className="text-foreground/85 text-sm leading-relaxed">
              {brief.summary}
            </p>
          )}
          {brief.opportunities.length > 0 && (
            <div>
              <p className="text-muted mb-1.5 text-xs font-semibold">
                Opportunities for you
              </p>
              <ul className="space-y-2">
                {brief.opportunities.map(o => (
                  <li
                    key={o.id}
                    className="bg-surface-hover rounded-lg px-3 py-2 text-xs leading-relaxed"
                  >
                    <p className="text-foreground font-medium">
                      {o.opportunity}
                      {o.classification === 'assumption' && (
                        <span className="text-muted font-normal">
                          {' '}
                          (inferred)
                        </span>
                      )}
                    </p>
                    <p className="text-foreground/80 mt-0.5">
                      Angle: {o.uniqueAngle}
                    </p>
                    <p className="text-muted mt-0.5">
                      Unlike competitors: {o.competitorDifferentiation}
                    </p>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <FindingList
              title="What competitors post about"
              items={brief.topThemes}
            />
            <FindingList
              title="What they overlook"
              items={brief.overlookedTopics}
            />
            <FindingList title="Emerging topics" items={brief.emergingTopics} />
            <FindingList
              title="Content patterns"
              items={brief.contentPatterns}
            />
          </div>
          <div className="space-y-3">
            {brief.competitors.map(c => (
              <details
                key={c.competitorId}
                className="border-border rounded-lg border px-3 py-2"
              >
                <summary className="text-foreground cursor-pointer text-sm font-medium">
                  {c.name}
                </summary>
                <div className="mt-2 space-y-2 text-xs leading-relaxed">
                  <p className="text-foreground/85">{c.overview}</p>
                  {c.positioning && (
                    <p className="text-foreground/80">
                      <span className="text-muted">Positioning:</span>{' '}
                      {c.positioning}
                    </p>
                  )}
                  <FindingList title="Themes" items={c.themes} />
                  <FindingList title="Formats" items={c.formats} />
                  <FindingList
                    title="Audience problems"
                    items={c.audienceProblems}
                  />
                  {c.engagementNote && (
                    <p className="text-foreground/80">
                      <span className="text-muted">Engagement:</span>{' '}
                      {c.engagementNote}
                    </p>
                  )}
                  {c.limitations.length > 0 && (
                    <ul className="list-disc pl-4 text-amber-700 dark:text-amber-400">
                      {c.limitations.map(l => (
                        <li key={l}>{l}</li>
                      ))}
                    </ul>
                  )}
                </div>
              </details>
            ))}
          </div>
        </div>
      )}
    </section>
  )
}
