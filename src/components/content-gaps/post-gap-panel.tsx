'use client'

import {
  analyzePostGapsAction,
  applyPostGapAction,
  getPostGapAnalysisAction
} from '@/app/(app)/content-gap-actions'
import { useAiSkillOn } from '@/components/ai-skills-context'
import { Button } from '@/components/button'
import { showToast } from '@/components/toast-notification'
import { cn } from '@/lib/cn'
import type { GapPostText } from '@/lib/content-gaps/apply'
import type { AppliedPostGap } from '@/lib/content-gaps/service'
import {
  NO_GAPS_MESSAGE,
  POST_GAP_CATEGORY_LABELS,
  type PostGap,
  type PostGapAnalysis
} from '@/lib/content-gaps/types'
import { formatAbsoluteDateTime } from '@/lib/format-date'
import { useHasMounted } from '@/lib/hooks/use-has-mounted'
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  PenLine,
  RefreshCw,
  SearchCheck
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

const FIELD_LABEL = {
  hook: 'Opening',
  body: 'Text',
  first_comment: 'First comment'
} as const

/**
 * "Find content gaps" on a post, for every platform. It runs only when
 * pressed and never changes the post by itself: each suggestion with a
 * ready-made change can be applied one at a time, and is saved as a new
 * version (like any edit). Nothing is published.
 * Hidden when the identity turned the Content Gap Finder off.
 */
export function PostGapPanel({
  postId,
  text,
  cta,
  platformName,
  lockedReason,
  blocked,
  onApplied
}: {
  postId: string
  /** The post's text in use, as the editor saves it. */
  text: GapPostText
  cta: string | null
  platformName: string
  /** Published or being published: suggestions are shown, not applied. */
  lockedReason: string | null
  /** A save is running or the editor holds unsaved edits. */
  blocked: boolean
  /** Called with the post's text as saved after Apply. */
  onApplied: (applied: AppliedPostGap) => void
}) {
  const mounted = useHasMounted()
  // Competitor Intelligence turned off: nothing from its research is shown,
  // in analyses made before too.
  const competitorsOn = useAiSkillOn('competitor_intelligence')
  const [loaded, setLoaded] = useState(false)
  const [enabled, setEnabled] = useState(false)
  const [analysis, setAnalysis] = useState<PostGapAnalysis | null>(null)
  const [current, setCurrent] = useState(true)
  const [running, setRunning] = useState(false)
  const [applying, setApplying] = useState<string | null>(null)
  // Folded to its header once a suggestion is applied; opened again by the
  // toggle or by a new check.
  const [collapsed, setCollapsed] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Only the latest request's answer is used: a reload started by a save
  // must not overwrite what Apply recorded after it.
  const seq = useRef(0)

  const textKey = JSON.stringify([text.hook, text.body, text.firstComment, cta])

  // On open, and whenever the text in use changes (an edit, Apply, a version
  // switch), read whether the saved analysis still matches it.
  useEffect(() => {
    const mine = ++seq.current
    getPostGapAnalysisAction(postId).then(result => {
      if (mine !== seq.current) return
      setLoaded(true)
      if (!result.success) return
      setEnabled(result.enabled)
      setAnalysis(result.analysis)
      setCurrent(result.current)
    })
  }, [postId, textKey])

  const analyse = async () => {
    const mine = ++seq.current
    setRunning(true)
    setCollapsed(false)
    setError(null)
    try {
      const result = await analyzePostGapsAction(postId)
      if (mine !== seq.current) return
      if (!result.success) {
        setError(result.error)
        return
      }
      setAnalysis(result.analysis)
      setCurrent(true)
    } finally {
      setRunning(false)
    }
  }

  const apply = async (gap: PostGap) => {
    if (!gap.edit) return
    const mine = ++seq.current
    setApplying(gap.id)
    try {
      const result = await applyPostGapAction(postId, gap.id)
      if (!result.success) {
        showToast({
          type: 'error',
          title: 'Suggestion not applied',
          message: result.error
        })
        return
      }
      if (mine === seq.current) {
        setAnalysis(result.applied.analysis)
        setCurrent(true)
      }
      setCollapsed(true)
      onApplied(result.applied)
    } finally {
      setApplying(null)
    }
  }

  if (!loaded || !enabled) return null

  const result = analysis?.result
  const gaps =
    result?.gaps.filter(
      g => competitorsOn || g.category !== 'competitor_overlap'
    ) ?? []
  const critical = gaps.filter(g => g.severity === 'critical')
  const optional = gaps.filter(g => g.severity === 'optional')
  const canApply =
    !lockedReason && !blocked && current && applying === null && !running
  // Why Apply is off, when it is off for a reason the user can act on.
  const applyHint =
    lockedReason ??
    (!current
      ? 'The post changed since this check. Check again first.'
      : blocked && applying === null
        ? 'Save or discard your open edits first.'
        : null)

  return (
    <section
      aria-label="Content gaps"
      className="border-border bg-surface space-y-3 rounded-2xl border p-4 text-sm shadow-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-foreground flex items-center gap-1.5 text-sm font-semibold">
            <SearchCheck className="text-accent h-4 w-4" />
            Content gaps
            {result && (
              <span className="text-muted text-xs font-normal tabular-nums">
                · {result.score}/100
              </span>
            )}
          </h3>
          {analysis && mounted && (
            <p className="text-muted mt-0.5 text-xs">
              Checked {formatAbsoluteDateTime(analysis.analyzedAt)} for{' '}
              {platformName}
              {competitorsOn && analysis.competitorIntelAt
                ? ', with competitor research'
                : ''}
              {analysis.applied.length > 0 &&
                ` · ${analysis.applied.length} applied`}
            </p>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            variant="secondary"
            size="sm"
            onClick={analyse}
            loading={running}
            disabled={running || applying !== null}
          >
            {!running &&
              (analysis ? (
                <RefreshCw className="h-3.5 w-3.5" />
              ) : (
                <SearchCheck className="h-3.5 w-3.5" />
              ))}
            {running
              ? 'Analysing…'
              : analysis
                ? 'Check again'
                : 'Find content gaps'}
          </Button>
          {result && (
            <button
              type="button"
              onClick={() => setCollapsed(v => !v)}
              aria-expanded={!collapsed}
              aria-label={
                collapsed ? 'Expand content gaps' : 'Collapse content gaps'
              }
              title={collapsed ? 'Expand' : 'Collapse'}
              className="border-border bg-surface text-foreground hover:bg-surface-hover focus-visible:ring-accent inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border focus-visible:ring-2 focus-visible:outline-none"
            >
              <ChevronDown
                className={cn(
                  'h-4 w-4 transition-transform',
                  !collapsed && 'rotate-180'
                )}
              />
            </button>
          )}
        </div>
      </div>

      {!(collapsed && result) && (
        <>
          {!analysis && !running && !error && (
            <p className="text-muted text-xs leading-relaxed">
              Looks for missing information, weak arguments, unsupported claims
              and repetition of earlier posts, judged for {platformName}. If
              nothing important is missing, it says so. Nothing changes unless
              you apply a suggestion.
            </p>
          )}
          {running && (
            <p className="text-muted text-xs">This takes up to a minute.</p>
          )}
          {error && (
            <p
              role="alert"
              className="text-xs text-rose-600 dark:text-rose-400"
            >
              {error}
            </p>
          )}

          {result && !current && (
            <p className="flex items-start gap-1.5 rounded-lg bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
              <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />
              The post changed since this check, so suggestions can no longer be
              applied. Check again for an up-to-date view.
            </p>
          )}

          {result?.status === 'no_significant_gaps' && (
            <div className="flex items-start gap-2 rounded-lg bg-emerald-500/10 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-300">
              <CheckCircle2 className="mt-px h-4 w-4 shrink-0" />
              <div>
                <p className="font-semibold">{NO_GAPS_MESSAGE}</p>
                {result.summary && (
                  <p className="mt-0.5 opacity-90">{result.summary}</p>
                )}
              </div>
            </div>
          )}

          {result?.status === 'gaps_found' && (
            <>
              {result.summary && (
                <p className="text-foreground/85 text-xs leading-relaxed">
                  {result.summary}
                </p>
              )}
              {current &&
                applyHint &&
                gaps.some(g => g.edit && !analysis!.applied.includes(g.id)) && (
                  <p className="text-muted text-xs">
                    Suggestions can’t be applied now: {applyHint}
                  </p>
                )}
              <GapGroup
                title="Worth fixing before publishing"
                tone="critical"
                gaps={critical}
                applied={analysis!.applied}
                applying={applying}
                canApply={canApply}
                hint={applyHint}
                onApply={apply}
              />
              <GapGroup
                title="Optional improvements"
                tone="optional"
                gaps={optional}
                applied={analysis!.applied}
                applying={applying}
                canApply={canApply}
                hint={applyHint}
                onApply={apply}
              />
              {competitorsOn && result.competitorDifferentiation.length > 0 && (
                <div>
                  <p className="text-muted mb-0.5 text-xs font-semibold">
                    Stand apart from competitors
                  </p>
                  <ul className="text-foreground/85 list-disc space-y-0.5 pl-4 text-xs leading-relaxed">
                    {result.competitorDifferentiation.map((line, i) => (
                      <li key={i}>{line}</li>
                    ))}
                  </ul>
                </div>
              )}
              {result.recommendation && (
                <p className="text-foreground/85 border-border border-t pt-2 text-xs leading-relaxed">
                  <span className="font-semibold">Recommendation: </span>
                  {result.recommendation}
                </p>
              )}
            </>
          )}
        </>
      )}
    </section>
  )
}

function GapGroup({
  title,
  tone,
  gaps,
  applied,
  applying,
  canApply,
  hint,
  onApply
}: {
  title: string
  tone: 'critical' | 'optional'
  gaps: PostGap[]
  applied: string[]
  applying: string | null
  canApply: boolean
  hint: string | null
  onApply: (gap: PostGap) => void
}) {
  if (gaps.length === 0) return null
  return (
    <div>
      <p
        className={cn(
          'mb-1.5 text-xs font-semibold',
          tone === 'critical'
            ? 'text-rose-700 dark:text-rose-400'
            : 'text-muted'
        )}
      >
        {title} ({gaps.length})
      </p>
      <ul className="space-y-2">
        {gaps.map(gap => {
          const done = applied.includes(gap.id)
          return (
            <li
              key={gap.id}
              className={cn(
                'rounded-lg border px-3 py-2 text-xs leading-relaxed',
                tone === 'critical'
                  ? 'border-rose-500/25 bg-rose-500/5'
                  : 'border-border bg-surface-hover/60'
              )}
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-muted rounded bg-black/5 px-1.5 py-px text-[10px] font-medium dark:bg-white/10">
                  {POST_GAP_CATEGORY_LABELS[gap.category] ?? gap.category}
                </span>
                <p className="text-foreground font-semibold">{gap.title}</p>
              </div>
              <p className="text-foreground/85 mt-1">{gap.explanation}</p>
              {gap.evidence && (
                <p className="text-muted border-border mt-1 border-l-2 pl-2 italic">
                  {gap.evidence}
                </p>
              )}
              <p className="text-foreground/85 mt-1">
                <span className="font-medium">Suggestion: </span>
                {gap.suggestion}
              </p>
              {gap.needsAuthorInput && (
                <p className="mt-1 flex items-start gap-1 text-amber-700 dark:text-amber-400">
                  <PenLine className="mt-px h-3 w-3 shrink-0" />
                  Needs facts or experience only you have, so it is not written
                  for you.
                </p>
              )}
              {gap.edit && !gap.needsAuthorInput && (
                <div className="border-border bg-surface mt-2 space-y-1 rounded-md border px-2 py-1.5">
                  <p className="text-muted text-[10px] font-semibold tracking-wide uppercase">
                    {FIELD_LABEL[gap.edit.field]}:{' '}
                    {gap.edit.op === 'replace' ? 'replace' : 'add after'}
                  </p>
                  <p
                    className={cn(
                      'text-foreground/70 whitespace-pre-wrap',
                      gap.edit.op === 'replace' &&
                        'line-through decoration-rose-500/60'
                    )}
                  >
                    {gap.edit.target}
                  </p>
                  <p className="whitespace-pre-wrap text-emerald-700 dark:text-emerald-400">
                    {gap.edit.op === 'insert_after' ? '+ ' : ''}
                    {gap.edit.text}
                  </p>
                  <div className="flex justify-end pt-1">
                    {done ? (
                      <span className="inline-flex items-center gap-1 font-medium text-emerald-700 dark:text-emerald-400">
                        <Check className="h-3.5 w-3.5" />
                        Applied
                      </span>
                    ) : (
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => onApply(gap)}
                        loading={applying === gap.id}
                        disabled={!canApply}
                        title={hint ?? undefined}
                      >
                        Apply
                      </Button>
                    )}
                  </div>
                </div>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
