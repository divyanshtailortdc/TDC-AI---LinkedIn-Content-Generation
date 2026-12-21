'use client'

import {
  assistantIdeaChoices,
  assistantRunProgress
} from '@/app/(app)/assistant-actions'
import {
  IDEATION_STAGES,
  ideationStageOf,
  runStatusDisplay
} from '@/app/(app)/runs/run-display'
import { Button } from '@/components/button'
import { cn } from '@/lib/cn'
import { FORMATS, isFormatId } from '@/lib/formats'
import { AlertTriangle, Check, Lightbulb, Loader2 } from 'lucide-react'
import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'
import {
  Card,
  Line,
  record,
  strings,
  text,
  type ToolCardProps
} from './tool-line'

type Choices = Extract<
  Awaited<ReturnType<typeof assistantIdeaChoices>>,
  { success: true }
>
type RunState = Extract<
  Awaited<ReturnType<typeof assistantRunProgress>>,
  { success: true }
>

const POLL_MS = 4000
const DEFAULT_COUNT = 3

const formatName = (id: string) => (isFormatId(id) ? FORMATS[id].label : id)

/**
 * "The user picks ideas in the chat": waits for the idea run Robin started
 * (or takes the ideas it named), then lists the ideas, best first, with the
 * formats to write them in. What the user ticks is the tool's result, and the
 * only ideas Robin may write posts for.
 */
export function PickIdeasCard({
  part,
  identityId,
  isNewest,
  busy,
  onOutput
}: ToolCardProps) {
  const input = record(part.input)
  const runId = text(input.runId) || null
  const ideaIds = strings(input.ideaIds)
  const idsKey = ideaIds.join(',')
  const count = typeof input.count === 'number' ? input.count : DEFAULT_COUNT
  const wantedFormats = strings(input.formats)
  const formatsKey = wantedFormats.join(',')

  // Only the newest message's card is still waiting for an answer.
  const open = part.state === 'input-available' && isNewest
  const [run, setRun] = useState<RunState>()
  const [choices, setChoices] = useState<Choices>()
  const [problem, setProblem] = useState<string>()
  const [picked, setPicked] = useState<string[]>([])
  const [formats, setFormats] = useState<string[]>([])
  const answered = useRef(false)

  const runDone = runId ? Boolean(run && !run.running) : true
  // Failed, stopped, or still marked in progress long after any run ends.
  const runFailed =
    Boolean(run && !run.running) &&
    (run!.status === 'failed' || run!.status === 'stopped' || run!.timedOut)

  // Wait for the run, checking every few seconds.
  useEffect(() => {
    if (!open || !runId || runDone) return
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const check = async () => {
      const res = await assistantRunProgress(identityId, runId).catch(
        () => null
      )
      if (!live) return
      if (res?.success) {
        setRun(res)
        if (!res.running) return
      } else if (res && !res.success) {
        setProblem(res.error)
        return
      }
      timer = setTimeout(check, POLL_MS)
    }
    void check()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [open, runId, runDone, identityId])

  // Then the ideas.
  useEffect(() => {
    if (!open || choices || !runDone || runFailed) return
    let live = true
    assistantIdeaChoices(
      identityId,
      runId ? { runId } : { ideaIds: idsKey.split(',').filter(Boolean) }
    )
      .then(res => {
        if (!live) return
        if (!res.success) {
          setProblem(res.error)
          return
        }
        setChoices(res)
        setPicked(
          res.ideas
            .slice(0, Math.min(Math.max(count, 1), res.maxPicked))
            .map(i => i.id)
        )
        const asked = formatsKey
          .split(',')
          .filter(f => res.formats.some(x => x.id === f))
        setFormats(
          asked.length ? asked : res.formats.slice(0, 1).map(f => f.id)
        )
      })
      .catch(() => live && setProblem('The ideas could not be loaded.'))
    return () => {
      live = false
    }
  }, [
    open,
    choices,
    runDone,
    runFailed,
    identityId,
    runId,
    idsKey,
    count,
    formatsKey
  ])

  // A run that failed, or nothing to pick: Robin is told, and says so.
  useEffect(() => {
    if (!open || busy || answered.current) return
    let error: string | null = null
    if (runFailed)
      error = run!.timedOut
        ? (run!.error ?? 'The run did not finish.')
        : run!.status === 'stopped'
          ? 'The run was stopped before it found ideas.'
          : `The run failed${run!.error ? `: ${run!.error}` : '.'}`
    else if (choices && choices.ideas.length === 0)
      error =
        'There are no ideas to pick from: the run found none, or they all have posts already.'
    if (!error) return
    answered.current = true
    onOutput(part.toolCallId, 'pickIdeas', { error })
  }, [open, busy, runFailed, run, choices, onOutput, part.toolCallId])

  if (part.state === 'input-streaming')
    return (
      <Line icon={Loader2} spin>
        Getting ideas ready…
      </Line>
    )

  if (part.state === 'output-available') {
    const output = record(part.output)
    if (text(output.error))
      return <Line icon={Lightbulb}>{text(output.error)}</Line>
    const ids = strings(output.ideaIds)
    const chosen = strings(output.formats).map(formatName)
    return (
      <Line icon={Check} tone="done">
        {ids.length === 0
          ? 'You picked none of these ideas'
          : `You picked ${ids.length} ${ids.length === 1 ? 'idea' : 'ideas'} to write as ${chosen.join(' and ')}`}
      </Line>
    )
  }

  if (part.state !== 'input-available') return null
  if (!isNewest)
    return <Line icon={Lightbulb}>Not answered: no posts were written.</Line>

  if (problem)
    return (
      <Line icon={Lightbulb} tone="error">
        {problem}
      </Line>
    )

  if (runId && !runDone) {
    const stage = run ? ideationStageOf(run.status) : null
    return (
      <Card label="Finding ideas">
        <p className="text-foreground flex items-center gap-1.5 font-medium">
          <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" />
          Finding ideas
          {run
            ? `: ${stage?.label ?? runStatusDisplay(run.status).label}`
            : '…'}
        </p>
        {stage && stage.stage > 0 && (
          <p className="text-muted mt-0.5">
            Stage {stage.stage} of {IDEATION_STAGES}
          </p>
        )}
        <p className="text-muted mt-1">
          Research and ideas take a few minutes. You can keep using the app; the
          ideas show here when they are ready.{' '}
          <Link
            href={`/runs/${runId}`}
            className="text-brand-strong underline underline-offset-2"
          >
            Watch the run
          </Link>
        </p>
      </Card>
    )
  }

  if (!choices || runFailed)
    return (
      <Line icon={Loader2} spin>
        Loading the ideas…
      </Line>
    )
  if (choices.ideas.length === 0) return null

  const toggle = (id: string) =>
    setPicked(now =>
      now.includes(id) ? now.filter(x => x !== id) : [...now, id]
    )
  const toggleFormat = (id: string) =>
    setFormats(now =>
      now.includes(id) ? now.filter(x => x !== id) : [...now, id]
    )
  const full = picked.length >= choices.maxPicked
  const answer = (ideaIdsPicked: string[], formatsPicked: string[]) => {
    answered.current = true
    onOutput(part.toolCallId, 'pickIdeas', {
      ideaIds: ideaIdsPicked,
      formats: formatsPicked
    })
  }

  return (
    <Card label="Pick ideas to write">
      <p className="text-foreground font-medium">
        Pick the ideas to write
        <span className="text-muted font-normal">
          {' '}
          · up to {choices.maxPicked}
        </span>
      </p>
      <ul className="mt-2 max-h-80 space-y-1.5 overflow-y-auto pr-0.5">
        {choices.ideas.map(idea => {
          const checked = picked.includes(idea.id)
          return (
            <li key={idea.id}>
              <label
                className={cn(
                  'flex cursor-pointer gap-2 rounded-lg border p-2 transition-colors',
                  checked
                    ? 'border-brand bg-surface-hover'
                    : 'border-border hover:bg-surface-hover'
                )}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={busy || (!checked && full)}
                  onChange={() => toggle(idea.id)}
                  className="accent-brand mt-0.5 shrink-0"
                />
                <span className="min-w-0">
                  <span className="text-foreground block font-medium">
                    {idea.title}
                  </span>
                  {idea.hook && (
                    <span className="text-muted mt-0.5 line-clamp-2 block">
                      {idea.hook}
                    </span>
                  )}
                  {idea.goals.length > 0 && (
                    <span className="text-muted mt-0.5 block truncate">
                      For: {idea.goals.join(', ')}
                    </span>
                  )}
                  {idea.files.length > 0 && (
                    <span className="text-muted mt-0.5 block truncate">
                      From: {idea.files.join(', ')}
                    </span>
                  )}
                  {idea.unchecked > 0 && (
                    <span className="mt-0.5 flex items-start gap-1 text-amber-700 dark:text-amber-400">
                      <AlertTriangle
                        aria-hidden
                        className="mt-px h-3.5 w-3.5 shrink-0"
                      />
                      {idea.unchecked === 1
                        ? '1 fact was read from an image or a scan and could not be checked. Check its figures.'
                        : `${idea.unchecked} facts were read from an image or a scan and could not be checked. Check their figures.`}
                    </span>
                  )}
                </span>
              </label>
            </li>
          )
        })}
      </ul>
      <fieldset className="mt-2.5">
        <legend className="text-muted mb-1">Write them as</legend>
        <div className="flex flex-wrap gap-1.5">
          {choices.formats.map(f => {
            const on = formats.includes(f.id)
            return (
              <button
                key={f.id}
                type="button"
                aria-pressed={on}
                disabled={busy}
                onClick={() => toggleFormat(f.id)}
                className={cn(
                  'rounded-full border px-2.5 py-1 transition-colors',
                  on
                    ? 'border-accent bg-accent text-background'
                    : 'border-border text-foreground hover:bg-surface-hover'
                )}
              >
                {f.label}
              </button>
            )
          })}
        </div>
      </fieldset>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          disabled={busy || picked.length === 0 || formats.length === 0}
          onClick={() => answer(picked, formats)}
        >
          Write {picked.length} {picked.length === 1 ? 'post' : 'posts'}
          {formats.length > 1 ? ` × ${formats.length} formats` : ''}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={busy}
          onClick={() => answer([], [])}
        >
          None of these
        </Button>
      </div>
    </Card>
  )
}
