'use client'

import {
  assistantIdeaChoices,
  assistantRunProgress,
  stopAssistantRun
} from '@/app/(app)/assistant-actions'
import {
  IDEATION_STAGES,
  ideationStageOf,
  runStatusDisplay
} from '@/app/(app)/runs/run-display'
import { Button } from '@/components/button'
import { ConfirmPopover } from '@/components/confirm-popover'
import { ProgressBar } from '@/components/ui/meter'
import { StatusChip } from '@/components/ui/status-chip'
import { FOCUS_RING, TONES } from '@/components/ui/tone'
import { cn } from '@/lib/cn'
import { FORMATS, isFormatId } from '@/lib/formats'
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  ChevronDown,
  FileText,
  Lightbulb,
  Loader2,
  PenLine,
  Square,
  Target
} from 'lucide-react'
import Link from 'next/link'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Card,
  CheckBox,
  Line,
  TextButton,
  ToggleChip,
  plural,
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

/** A hook longer than this is cut to two lines, with More to read it all. */
const LONG_HOOK = 140

/** The run's stages, in order, as its own page names them. */
const STAGES = ['running', 'researching', 'ideating'].map(
  status => ideationStageOf(status)?.label ?? status
)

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
  const [opened, setOpened] = useState<string[]>([])
  const [stopping, setStopping] = useState(false)
  const [stopProblem, setStopProblem] = useState<string>()
  // The user stopped the run from this card: Robin is told it was them.
  const stoppedHere = useRef(false)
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
          ? stoppedHere.current
            ? 'You stopped the idea run before it found any ideas.'
            : 'The run was stopped before it found ideas.'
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
      <Line icon={ids.length ? Check : Lightbulb} tone={ids.length ? 'done' : undefined}>
        {ids.length === 0
          ? 'You picked none of these ideas'
          : `You picked ${plural(ids.length, 'idea')} to write as ${chosen.join(' and ')}`}
      </Line>
    )
  }

  if (part.state !== 'input-available') return null
  if (!isNewest)
    return <Line icon={Lightbulb}>Not answered: no posts were written.</Line>

  if (problem)
    return (
      <Line icon={AlertTriangle} tone="error">
        {problem}
      </Line>
    )

  if (runId && !runDone) {
    const stage = run ? ideationStageOf(run.status) : null
    const at = stage?.stage ?? 0
    // The run reads stopped at once; its worker notices within seconds.
    // The card then reads it as stopped (or done, if it finished first).
    const stop = async () => {
      setStopping(true)
      setStopProblem(undefined)
      const res = await stopAssistantRun(identityId, runId).catch(() => null)
      if (res?.success) stoppedHere.current = true
      const now = await assistantRunProgress(identityId, runId).catch(
        () => null
      )
      if (now?.success) setRun(now)
      // Finished meanwhile: its ideas show next, so nothing to say.
      if (!res?.success && !(now?.success && !now.running))
        setStopProblem(res?.error ?? 'The run could not be stopped.')
      setStopping(false)
    }
    return (
      <Card
        label="Finding ideas"
        icon={Lightbulb}
        title="Finding ideas"
        subtitle={
          stopping
            ? 'Stopping the run…'
            : run
              ? (stage?.label ?? runStatusDisplay(run.status).label)
              : 'Starting the run…'
        }
        status={
          <StatusChip tone="brand" spinning>
            {at > 0 ? `Stage ${at} of ${IDEATION_STAGES}` : 'Starting'}
          </StatusChip>
        }
        footer={
          <>
            <ConfirmPopover
              title="Stop finding ideas?"
              description="The run stops and saves no ideas. You can ask Robin for a new one any time."
              confirmLabel="Stop the run"
              cancelLabel="Keep going"
              tone="danger"
              align="start"
              onConfirm={stop}
              disabled={stopping}
            >
              <button
                type="button"
                disabled={stopping}
                className={cn(
                  'inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-3 text-[13px] font-medium transition-colors hover:bg-rose-500/10 disabled:cursor-not-allowed disabled:opacity-60',
                  TONES.danger.border,
                  TONES.danger.text,
                  FOCUS_RING
                )}
              >
                {stopping ? (
                  <Loader2
                    aria-hidden
                    className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none"
                  />
                ) : (
                  <Square aria-hidden className="h-3 w-3 fill-current" />
                )}
                {stopping ? 'Stopping…' : 'Stop'}
              </button>
            </ConfirmPopover>
            <Link
              href={`/runs/${runId}`}
              className={cn(
                'text-muted hover:text-foreground hover:bg-surface-hover inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-[13px] font-medium transition-colors',
                FOCUS_RING
              )}
            >
              Watch the run
              <ArrowUpRight aria-hidden className="h-3.5 w-3.5" />
            </Link>
            {stopProblem && (
              <span className={cn('text-[11px]', TONES.danger.text)}>
                {stopProblem}
              </span>
            )}
          </>
        }
      >
        <ProgressBar
          value={at}
          max={IDEATION_STAGES}
          indeterminate={at === 0}
          label="How far the idea run is"
        />
        <ol className="mt-2 grid grid-cols-3 gap-2 text-[11px]">
          {STAGES.map((label, i) => {
            const n = i + 1
            const done = at > n
            const now = at === n
            return (
              <li
                key={label}
                className={cn(
                  'flex min-w-0 items-center gap-1',
                  done || now ? 'text-foreground' : 'text-muted'
                )}
              >
                {done ? (
                  <Check
                    aria-hidden
                    className={cn('h-3 w-3 shrink-0', TONES.success.text)}
                  />
                ) : now ? (
                  <Loader2
                    aria-hidden
                    className="text-brand-strong h-3 w-3 shrink-0 animate-spin"
                  />
                ) : (
                  <span
                    aria-hidden
                    className="border-muted/50 h-2.5 w-2.5 shrink-0 rounded-full border"
                  />
                )}
                <span className="truncate">{label}</span>
              </li>
            )
          })}
        </ol>
        <p className="text-muted mt-3 leading-relaxed">
          Research and ideas take a few minutes. You can keep using the app;
          the ideas show here when they are ready.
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
  const toggleOpened = (id: string) =>
    setOpened(now =>
      now.includes(id) ? now.filter(x => x !== id) : [...now, id]
    )
  const full = picked.length >= choices.maxPicked
  const top = choices.ideas
    .slice(0, Math.min(Math.max(count, 1), choices.maxPicked))
    .map(i => i.id)
  const onlyTop =
    picked.length === top.length && top.every(id => picked.includes(id))
  const answer = (ideaIdsPicked: string[], formatsPicked: string[]) => {
    answered.current = true
    onOutput(part.toolCallId, 'pickIdeas', {
      ideaIds: ideaIdsPicked,
      formats: formatsPicked
    })
  }
  const writing = picked.length * Math.max(formats.length, 1)

  return (
    <Card
      label="Pick ideas to write"
      icon={Lightbulb}
      title="Pick the ideas to write"
      subtitle={`${plural(choices.ideas.length, 'idea')}, best first. Pick up to ${choices.maxPicked}.`}
      status={
        <StatusChip
          tone={full ? 'warning' : picked.length ? 'brand' : 'neutral'}
          icon={picked.length ? Check : undefined}
        >
          {picked.length} of {choices.maxPicked} picked
        </StatusChip>
      }
      footer={
        <>
          <Button
            type="button"
            size="sm"
            disabled={busy || picked.length === 0 || formats.length === 0}
            onClick={() => answer(picked, formats)}
          >
            <PenLine aria-hidden className="h-3.5 w-3.5" />
            Write {plural(writing, 'post')}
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
          {formats.length === 0 && picked.length > 0 && (
            <span className="text-muted text-[11px]">Pick a format too.</span>
          )}
        </>
      }
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-muted text-[11px]">
          {full
            ? `That is the most for one go (${choices.maxPicked}).`
            : 'Tick the ones worth writing.'}
        </span>
        <span className="flex shrink-0 items-center gap-0.5">
          <TextButton
            disabled={busy || onlyTop}
            onClick={() => setPicked(top)}
          >
            Pick top {top.length}
          </TextButton>
          <TextButton
            disabled={busy || picked.length === 0}
            onClick={() => setPicked([])}
          >
            Clear
          </TextButton>
        </span>
      </div>
      <ul className="-mx-1 max-h-88 space-y-2 overflow-y-auto px-1 pb-0.5">
        {choices.ideas.map((idea, i) => {
          const checked = picked.includes(idea.id)
          const disabled = busy || (!checked && full)
          const long = (idea.hook?.length ?? 0) > LONG_HOOK
          const isOpen = opened.includes(idea.id)
          return (
            <li key={idea.id}>
              <label
                className={cn(
                  'flex gap-3 rounded-lg border p-3 transition-colors',
                  disabled ? 'cursor-not-allowed' : 'cursor-pointer',
                  checked
                    ? 'border-brand/50 bg-brand/[0.06]'
                    : 'border-border bg-background/60 hover:border-muted/50',
                  disabled && !checked && 'opacity-60'
                )}
              >
                <CheckBox
                  checked={checked}
                  disabled={disabled}
                  onChange={() => toggle(idea.id)}
                />
                <span className="min-w-0 flex-1">
                  <span className="flex items-start gap-2">
                    <span className="text-foreground flex-1 text-[13px] leading-snug font-medium">
                      {idea.title}
                    </span>
                    <span
                      className="bg-surface-hover text-muted shrink-0 rounded-md px-1.5 py-px text-[10px] font-semibold tabular-nums"
                      title={i === 0 ? 'The best idea' : `Ranked ${i + 1}`}
                    >
                      #{i + 1}
                    </span>
                  </span>
                  {idea.hook && (
                    <span
                      className={cn(
                        'text-muted mt-1 block leading-relaxed',
                        long && !isOpen && 'line-clamp-2'
                      )}
                    >
                      {idea.hook}
                    </span>
                  )}
                  {long && (
                    <TextButton
                      onClick={() => toggleOpened(idea.id)}
                      className="mt-0.5 -ml-1.5"
                    >
                      {isOpen ? 'Less' : 'More'}
                      <ChevronDown
                        aria-hidden
                        className={cn(
                          'h-3 w-3 transition-transform',
                          isOpen && 'rotate-180'
                        )}
                      />
                    </TextButton>
                  )}
                  {(idea.goals.length > 0 || idea.files.length > 0) && (
                    <span className="mt-2 flex flex-wrap gap-1">
                      {idea.goals.map(goal => (
                        <Tag key={`g-${goal}`} icon={Target} title="Goal">
                          {goal}
                        </Tag>
                      ))}
                      {idea.files.map(file => (
                        <Tag key={`f-${file}`} icon={FileText} title="From the file">
                          {file}
                        </Tag>
                      ))}
                    </span>
                  )}
                  {idea.unchecked > 0 && (
                    <span
                      className={cn(
                        'mt-2 flex items-start gap-1.5 rounded-md border px-2 py-1.5 text-[11px] leading-snug',
                        TONES.warning.border,
                        TONES.warning.soft,
                        TONES.warning.text
                      )}
                    >
                      <AlertTriangle
                        aria-hidden
                        className="mt-px h-3 w-3 shrink-0"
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
      <fieldset className="mt-3.5">
        <legend className="text-foreground mb-1.5 text-xs font-medium">
          Write them as
        </legend>
        <div className="flex flex-wrap gap-1.5">
          {choices.formats.map(f => (
            <ToggleChip
              key={f.id}
              on={formats.includes(f.id)}
              disabled={busy}
              onClick={() => toggleFormat(f.id)}
            >
              {f.label}
            </ToggleChip>
          ))}
        </div>
      </fieldset>
    </Card>
  )
}

/** A small label on an idea: a goal it serves, the file it came from. */
function Tag({
  icon: Icon,
  title,
  children
}: {
  icon: typeof Target
  title: string
  children: ReactNode
}) {
  return (
    <span
      title={title}
      className="border-border bg-surface text-muted inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-px text-[11px]"
    >
      <Icon aria-hidden className="h-3 w-3 shrink-0" />
      <span className="truncate">{children}</span>
    </span>
  )
}
