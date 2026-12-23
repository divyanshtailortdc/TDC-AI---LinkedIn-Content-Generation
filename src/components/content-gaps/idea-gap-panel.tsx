'use client'

import {
  analyzeIdeaGapsAction,
  getIdeaGapAnalysisAction
} from '@/app/(app)/content-gap-actions'
import { useAiSkillOn } from '@/components/ai-skills-context'
import { cn } from '@/lib/cn'
import {
  IDEA_RECOMMENDATION_LABELS,
  type IdeaGapAnalysis,
  type IdeaRecommendation
} from '@/lib/content-gaps/types'
import { formatAbsoluteDateTime } from '@/lib/format-date'
import { useHasMounted } from '@/lib/hooks/use-has-mounted'
import { Loader2, RefreshCw, SearchCheck } from 'lucide-react'
import { useEffect, useState } from 'react'

const RECOMMENDATION_STYLE: Record<IdeaRecommendation, string> = {
  proceed: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
  strengthen: 'bg-amber-500/10 text-amber-700 dark:text-amber-400',
  reconsider: 'bg-rose-500/10 text-rose-700 dark:text-rose-400'
}

/**
 * Content Gap Finder for one idea, inside its Details. Loads any earlier
 * analysis when opened; analyses only when asked. It advises and never
 * changes or rejects the idea. Hidden when the identity turned it off.
 */
export function IdeaGapPanel({ ideaId }: { ideaId: string }) {
  const mounted = useHasMounted()
  // Competitor Intelligence turned off: nothing from its research is shown.
  const competitorsOn = useAiSkillOn('competitor_intelligence')
  const [loading, setLoading] = useState(true)
  const [enabled, setEnabled] = useState(false)
  const [analysis, setAnalysis] = useState<IdeaGapAnalysis | null>(null)
  const [current, setCurrent] = useState(true)
  const [running, setRunning] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    getIdeaGapAnalysisAction(ideaId).then(result => {
      if (cancelled) return
      setLoading(false)
      if (!result.success) {
        // Settings could not be read: leave the panel out rather than show a broken one.
        setEnabled(false)
        return
      }
      setEnabled(result.enabled)
      setAnalysis(result.analysis)
      setCurrent(result.current)
    })
    return () => {
      cancelled = true
    }
  }, [ideaId])

  const analyse = async () => {
    setRunning(true)
    setError(null)
    try {
      const result = await analyzeIdeaGapsAction(ideaId)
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

  if (loading || !enabled) return null
  const r = analysis?.result

  return (
    <div className="border-border rounded-lg border px-3 py-2.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-foreground flex items-center gap-1.5 font-semibold">
          <SearchCheck className="text-accent h-3.5 w-3.5" />
          Content gaps
          {r && (
            <span className="text-muted font-normal tabular-nums">
              · {r.score}/100
            </span>
          )}
        </p>
        <button
          type="button"
          onClick={analyse}
          disabled={running}
          className="border-border text-foreground hover:bg-surface-hover inline-flex h-7 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium transition-colors disabled:opacity-60"
        >
          {running ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : analysis ? (
            <RefreshCw className="h-3.5 w-3.5" />
          ) : (
            <SearchCheck className="h-3.5 w-3.5" />
          )}
          {running
            ? 'Analysing…'
            : analysis
              ? 'Analyse again'
              : 'Find content gaps'}
        </button>
      </div>

      {!analysis && !running && !error && (
        <p className="text-muted mt-1.5 leading-relaxed">
          Checks this idea for weak spots, missing perspectives and overlap with
          earlier posts. It only advises; the idea is not changed.
        </p>
      )}
      {error && (
        <p role="alert" className="mt-1.5 text-rose-600 dark:text-rose-400">
          {error}
        </p>
      )}

      {r && (
        <div className="mt-2 space-y-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={cn(
                'rounded-full px-2 py-0.5 font-semibold',
                RECOMMENDATION_STYLE[r.recommendation]
              )}
            >
              {IDEA_RECOMMENDATION_LABELS[r.recommendation]}
            </span>
            {mounted && (
              <span className="text-muted">
                Analysed {formatAbsoluteDateTime(analysis!.analyzedAt)}
                {competitorsOn && analysis!.competitorIntelAt
                  ? ' with competitor research'
                  : ''}
              </span>
            )}
          </div>
          {!current && (
            <p className="text-amber-700 dark:text-amber-400">
              The idea changed since this analysis. Analyse again for an
              up-to-date view.
            </p>
          )}
          <p className="text-foreground/85 leading-relaxed">
            {r.recommendationReason}
          </p>
          {r.closestEarlier && (
            <p
              className={cn(
                'leading-relaxed',
                r.coveredBefore
                  ? 'text-amber-700 dark:text-amber-400'
                  : 'text-muted'
              )}
            >
              Closest earlier: “{r.closestEarlier.title}” (
              {Math.round(r.closestEarlier.similarity * 100)}% similar
              {r.coveredBefore ? ', likely a repeat' : ''})
            </p>
          )}
          <GapList
            title="Weaknesses"
            items={r.weaknesses.map(w => ({
              head: w.title,
              text: w.explanation
            }))}
          />
          <GapList
            title="Missing perspectives"
            items={r.missingPerspectives.map(text => ({ text }))}
          />
          <GapList
            title="Where it can beat competitors"
            items={
              competitorsOn
                ? r.competitorOpportunities.map(text => ({ text }))
                : []
            }
          />
          <GapList
            title="Improvements"
            items={r.improvements.map(i => ({
              head: i.suggestion,
              text: i.why
            }))}
          />
          {r.betterOpportunity && (
            <div>
              <p className="text-muted mb-0.5 font-semibold">
                A stronger idea nearby
              </p>
              <p className="text-foreground/85 leading-relaxed">
                {r.betterOpportunity}
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function GapList({
  title,
  items
}: {
  title: string
  items: Array<{ head?: string; text: string }>
}) {
  if (items.length === 0) return null
  return (
    <div>
      <p className="text-muted mb-0.5 font-semibold">{title}</p>
      <ul className="text-foreground/85 list-disc space-y-0.5 pl-4 leading-relaxed">
        {items.map((item, i) => (
          <li key={i}>
            {item.head && (
              <span className="text-foreground font-medium">{item.head}: </span>
            )}
            {item.text}
          </li>
        ))}
      </ul>
    </div>
  )
}
