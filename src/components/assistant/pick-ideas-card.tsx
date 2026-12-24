'use client'

import { ASSISTANT_NAME } from '@/lib/assistant/name'
import {
  assistantEditIdea,
  assistantIdeaChoices,
  assistantRejectIdea,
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
import { TextArea, TextField } from '@/components/ui/field'
import { ProgressBar } from '@/components/ui/meter'
import { StatusChip } from '@/components/ui/status-chip'
import { FOCUS_RING, TONES } from '@/components/ui/tone'
import { cn } from '@/lib/cn'
import { FORMATS, isFormatId } from '@/lib/formats'
import { KNOWLEDGE_PATH } from '@/lib/knowledge-path'
import {
  AlertTriangle,
  ArrowUpRight,
  Ban,
  Check,
  ChevronDown,
  FileText,
  Lightbulb,
  Loader2,
  PenLine,
  Quote,
  Sparkles,
  Target
} from 'lucide-react'
import Link from 'next/link'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  fieldProblem,
  ProblemList,
  useGenerationCheck,
  type CardProblem
} from './generation-check'
import { StopButton } from './stop-button'
import {
  Callout,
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

/** Why there is nothing to pick, as the card shows it and Kavi reads it. */
const NO_IDEAS_FROM_RUN =
  'The run wrote ideas, but none passed the checks: each idea needs sources for its facts, has to fit its goal, and must not repeat earlier posts.'
const NO_IDEAS_LEFT_IN_RUN =
  'Every idea from this run already has posts, or was rejected.'
const NO_IDEAS_LEFT = 'These ideas already have posts, or were removed.'

/**
 * The most a card's answer may say: the tool's result schema caps it, and a
 * longer one (a model error the run kept) makes the whole chat unreadable.
 */
const MAX_ANSWER_CHARS = 500
const clip = (value: string) =>
  value.length <= MAX_ANSWER_CHARS
    ? value
    : `${value.slice(0, MAX_ANSWER_CHARS - 1).trimEnd()}…`

/** The run's stages, in order, as its own page names them. */
const STAGES = ['running', 'researching', 'ideating'].map(
  status => ideationStageOf(status)?.label ?? status
)

/**
 * "The user picks ideas in the chat": waits for the idea run Kavi started
 * (or takes the ideas it named), then lists the ideas, best first, with the
 * formats to write them in. Nothing is ticked for the user. They can edit an
 * idea's angle and hook, reject one (with a reason the app learns from), read
 * the facts a file idea quotes, and tick skills Kavi suggests. What they
 * tick is the tool's result, recorded by the server, and the only pick
 * writePosts may write (src/lib/assistant/content-tools.ts).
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
  const [skills, setSkills] = useState<string[]>([])
  const [edited, setEdited] = useState<string[]>([])
  const [rejected, setRejected] = useState<string[]>([])
  const [factsOpen, setFactsOpen] = useState<string[]>([])
  const [editing, setEditing] = useState<string | null>(null)
  const [rejecting, setRejecting] = useState<string | null>(null)
  const suggestedSkills = strings(input.skillIds)
  const [stopping, setStopping] = useState(false)
  const [stopProblem, setStopProblem] = useState<string>()
  // The user stopped the run from this card: Kavi is told it was them.
  const stoppedHere = useRef(false)
  const answered = useRef(false)
  // Write was clicked: what is missing shows from then on, until it is not.
  const [tried, setTried] = useState(false)
  // The pick the server last checked: its problems are about that one only.
  const [checked, setChecked] = useState<string>()
  const { problems, checking, check } = useGenerationCheck(identityId)

  const runDone = runId ? Boolean(run && !run.running) : true
  // Ended without ideas: it wrote some, but none passed the checks.
  const runNoIdeas = Boolean(run && !run.running && run.noIdeas)
  // Failed, stopped, or still marked in progress long after any run ends.
  const runFailed =
    Boolean(run && !run.running) &&
    !runNoIdeas &&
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
    if (!open || choices || !runDone || runFailed || runNoIdeas) return
    let live = true
    assistantIdeaChoices(
      identityId,
      {
        ...(runId ? { runId } : { ideaIds: idsKey.split(',').filter(Boolean) }),
        formats: formatsKey.split(',').filter(Boolean)
      }
    )
      .then(res => {
        if (!live) return
        if (!res.success) {
          setProblem(res.error)
          return
        }
        // Nothing is ticked for the user: they pick the ideas and formats.
        setChoices(res)
      })
      .catch(() => live && setProblem('The ideas could not be loaded.'))
    return () => {
      live = false
    }
  }, [open, choices, runDone, runFailed, runNoIdeas, identityId, runId, idsKey, formatsKey])

  // No ideas to pick, or a run that failed: Kavi is told, and says so.
  // Finding no ideas is not an error: it goes as noIdeas, with the reason.
  useEffect(() => {
    if (!open || busy || answered.current) return
    let output: { noIdeas: string } | { error: string } | null = null
    if (runNoIdeas) output = { noIdeas: NO_IDEAS_FROM_RUN }
    else if (runFailed)
      output = {
        error: clip(
          run!.timedOut
            ? (run!.error ?? 'The run did not finish.')
            : run!.status === 'stopped'
              ? stoppedHere.current
                ? 'You stopped the idea run before it found any ideas.'
                : 'The run was stopped before it found ideas.'
              : `The run failed${run!.error ? `: ${run!.error}` : '.'}`
        )
      }
    else if (choices && choices.ideas.length === 0)
      output = { noIdeas: runId ? NO_IDEAS_LEFT_IN_RUN : NO_IDEAS_LEFT }
    if (!output) return
    answered.current = true
    onOutput(part.toolCallId, 'pickIdeas', output)
  }, [
    open,
    busy,
    runNoIdeas,
    runFailed,
    run,
    runId,
    choices,
    onOutput,
    part.toolCallId
  ])

  if (part.state === 'input-streaming')
    return (
      <Line icon={Loader2} spin>
        Getting ideas ready…
      </Line>
    )

  if (part.state === 'output-available') {
    const output = record(part.output)
    if (text(output.noIdeas))
      return <NoIdeasCard reason={text(output.noIdeas)} runId={runId} />
    if (text(output.error))
      return <Line icon={Lightbulb}>{text(output.error)}</Line>
    const ids = strings(output.ideaIds)
    const chosen = strings(output.formats).map(formatName)
    const changed = [
      strings(output.edited).length > 0 &&
        `edited ${plural(strings(output.edited).length, 'idea')}`,
      strings(output.rejected).length > 0 &&
        `rejected ${strings(output.rejected).length}`,
      strings(output.skillIds).length > 0 &&
        `with ${plural(strings(output.skillIds).length, 'extra skill')}`
    ].filter(Boolean)
    return (
      <Line icon={ids.length ? Check : Lightbulb} tone={ids.length ? 'done' : undefined}>
        {ids.length === 0
          ? 'You picked none of these ideas'
          : `You picked ${plural(ids.length, 'idea')} to write as ${chosen.join(' and ')}`}
        {changed.length > 0 && ` · ${changed.join(', ')}`}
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
              description={`The run stops and saves no ideas. You can ask ${ASSISTANT_NAME} for a new one any time.`}
              confirmLabel="Stop the run"
              cancelLabel="Keep going"
              tone="danger"
              align="start"
              onConfirm={stop}
              disabled={stopping}
            >
              <StopButton stopping={stopping} />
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
      formats: formatsPicked,
      ...(ideaIdsPicked.length > 0 && skills.length > 0 && { skillIds: skills }),
      ...(edited.length > 0 && { edited }),
      ...(rejected.length > 0 && { rejected })
    })
  }
  const writing = picked.length * Math.max(formats.length, 1)
  const ideaError =
    picked.length === 0
      ? 'Tick at least one idea.'
      : editing
        ? 'Save or cancel your change to the idea first.'
        : rejecting
          ? 'Finish or cancel rejecting the idea first.'
          : null
  const formatError =
    choices.formats.length === 0
      ? 'Turn on a format in Preferences first.'
      : formats.length === 0
        ? 'Tick at least one format.'
        : null
  const missing = [ideaError, formatError].filter(m => m !== null)
  const pickKey = [...picked, ...formats].join(',')
  const found = checked === pickKey ? problems : []
  // Not what the user asked for: said before anything is written, and theirs
  // to go on with.
  const mismatches: CardProblem[] =
    picked.length > 0 && formats.length > 0
      ? pickMismatches({
          asked: typeof input.count === 'number' ? input.count : null,
          askedFormats: wantedFormats,
          offered: choices.formats.map(f => f.id),
          formats,
          picked: picked.length,
          listed: choices.ideas.length,
          maxPicked: choices.maxPicked
        })
      : []
  const write = async () => {
    setTried(true)
    if (missing.length > 0) return
    const goingOn = found.length > 0 && !found.some(p => p.blocks)
    const now = await check({ work: 'write', ideaIds: picked, formats })
    setChecked(pickKey)
    if (now.some(p => p.blocks)) return
    // A warning the user has not seen yet: shown first, the next click goes on.
    if (now.length > 0 && !goingOn) return
    answer(picked, formats)
  }
  const shown = [
    ...(tried ? missing.map(fieldProblem) : []),
    ...found,
    ...mismatches
  ]
  const anyway =
    missing.length === 0 && shown.length > 0 && !shown.some(p => p.blocks)
  // Suggested ones the ideas do not all have already (ticked for the run).
  const offeredSkills = choices.skills.filter(
    sk =>
      suggestedSkills.includes(sk.id) &&
      !choices.ideas.every(i => i.skillIds.includes(sk.id))
  )
  const pickedIdeas = choices.ideas.filter(i => picked.includes(i.id))
  const pickedGoals = [...new Set(pickedIdeas.flatMap(i => i.goals))]
  const skillNames = choices.skills
    .filter(
      sk =>
        skills.includes(sk.id) || pickedIdeas.some(i => i.skillIds.includes(sk.id))
    )
    .map(sk => sk.name)
  const askedFormats = formatsKey.split(',').filter(Boolean).map(formatName)
  const asked =
    typeof input.count === 'number' || askedFormats.length > 0
      ? `You asked for ${typeof input.count === 'number' ? plural(input.count, 'post') : 'posts'}${askedFormats.length ? ` as ${askedFormats.join(' and ')}` : ''}.`
      : null

  // The idea saved or rejected on the server, then here.
  const saveEdit = async (id: string, edit: { angle: string; hook: string }) => {
    const res = await assistantEditIdea(identityId, id, {
      angle: edit.angle,
      hookConcept: edit.hook
    }).catch(() => null)
    if (!res?.success) return res?.error ?? 'The idea could not be saved.'
    setChoices(now =>
      now && {
        ...now,
        ideas: now.ideas.map(i =>
          i.id === id
            ? { ...i, angle: edit.angle.trim() || i.angle, hook: edit.hook.trim() || i.hook }
            : i
        )
      }
    )
    setEdited(now => (now.includes(id) ? now : [...now, id]))
    setEditing(null)
    return null
  }
  const reject = async (id: string, reason: string) => {
    const res = await assistantRejectIdea(identityId, id, reason).catch(() => null)
    if (!res?.success) return res?.error ?? 'The idea could not be rejected.'
    setChoices(now => now && { ...now, ideas: now.ideas.filter(i => i.id !== id) })
    setPicked(now => now.filter(x => x !== id))
    setRejected(now => [...now, id])
    setRejecting(null)
    return null
  }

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
            disabled={busy}
            loading={checking}
            onClick={() => void write()}
          >
            <PenLine aria-hidden className="h-3.5 w-3.5" />
            {picked.length > 0 ? `Write ${plural(writing, 'post')}` : 'Write posts'}
            {anyway && ' anyway'}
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
        </>
      }
    >
      {asked && <p className="text-muted mb-1.5 text-[11px]">{asked}</p>}
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-muted text-[11px]">
          {full
            ? `That is the most for one go (${choices.maxPicked}).`
            : 'Tick the ones worth writing. Nothing is ticked for you.'}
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
          const facts = idea.facts
          const showFacts = factsOpen.includes(idea.id)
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
                  {edited.includes(idea.id) && (
                    <span className="text-muted mt-1.5 block text-[11px]">
                      Edited by you
                    </span>
                  )}
                </span>
              </label>
              <div className="mt-1 flex flex-wrap items-center gap-0.5 pl-9">
                {facts.length > 0 && (
                  <TextButton
                    onClick={() =>
                      setFactsOpen(now =>
                        now.includes(idea.id)
                          ? now.filter(x => x !== idea.id)
                          : [...now, idea.id]
                      )
                    }
                  >
                    <Quote aria-hidden className="h-3 w-3" />
                    {showFacts ? 'Hide facts' : `Facts (${facts.length})`}
                  </TextButton>
                )}
                <TextButton
                  disabled={busy}
                  onClick={() => {
                    setRejecting(null)
                    setEditing(now => (now === idea.id ? null : idea.id))
                  }}
                >
                  <PenLine aria-hidden className="h-3 w-3" />
                  Edit
                </TextButton>
                <TextButton
                  disabled={busy}
                  onClick={() => {
                    setEditing(null)
                    setRejecting(now => (now === idea.id ? null : idea.id))
                  }}
                  className="text-rose-700 hover:bg-rose-500/10 dark:text-rose-300"
                >
                  <Ban aria-hidden className="h-3 w-3" />
                  Reject
                </TextButton>
              </div>
              {showFacts && <FactList facts={facts} />}
              {editing === idea.id && (
                <IdeaEditForm
                  angle={idea.angle ?? ''}
                  hook={idea.hook ?? ''}
                  disabled={busy}
                  onSave={edit => saveEdit(idea.id, edit)}
                  onCancel={() => setEditing(null)}
                />
              )}
              {rejecting === idea.id && (
                <IdeaRejectForm
                  disabled={busy}
                  onReject={reason => reject(idea.id, reason)}
                  onCancel={() => setRejecting(null)}
                />
              )}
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
        {choices.formats.length === 0 && (
          <p className="text-muted text-[11px]">
            No format is turned on.{' '}
            <Link href="/identity/preferences" className="text-brand-strong underline">
              Turn one on
            </Link>
            .
          </p>
        )}
      </fieldset>
      {offeredSkills.length > 0 && (
        <fieldset className="mt-3.5">
          <legend className="text-foreground mb-1.5 text-xs font-medium">
            Also use these skills
            <span className="text-muted ml-1.5 font-normal">
              {ASSISTANT_NAME} suggests them
            </span>
          </legend>
          <div className="flex flex-wrap gap-1.5">
            {offeredSkills.map(sk => (
              <ToggleChip
                key={sk.id}
                on={skills.includes(sk.id)}
                disabled={busy}
                onClick={() =>
                  setSkills(now =>
                    now.includes(sk.id) ? now.filter(x => x !== sk.id) : [...now, sk.id]
                  )
                }
              >
                {sk.name}
              </ToggleChip>
            ))}
          </div>
        </fieldset>
      )}
      {picked.length > 0 && formats.length > 0 && (
        <Callout tone="neutral" icon={Sparkles} className="mt-3.5" title="What gets written">
          <p className="text-muted">
            {plural(picked.length, 'idea')} ×{' '}
            {formats.map(formatName).join(', ')} = {plural(writing, 'post')}.
            {' '}Goals: {pickedGoals.length ? pickedGoals.join(', ') : 'none'}.
            {' '}Skills: {skillNames.length ? skillNames.join(', ') : 'none'}.
          </p>
        </Callout>
      )}
      <ProblemList problems={shown} />
    </Card>
  )
}

/**
 * Where the pick differs from what the user asked for in the chat: more or
 * fewer posts, or a format they named left out.
 */
function pickMismatches(pick: {
  /** How many posts they asked for; null when they did not say. */
  asked: number | null
  askedFormats: string[]
  offered: string[]
  formats: string[]
  picked: number
  /** The ideas on the card. */
  listed: number
  maxPicked: number
}): CardProblem[] {
  const out: CardProblem[] = []
  const writing = pick.picked * pick.formats.length
  if (pick.asked !== null && writing !== pick.asked) {
    const said = `You asked for ${plural(pick.asked, 'post')}, but this writes ${writing}.`
    const need = Math.ceil(pick.asked / pick.formats.length) - pick.picked
    const left = Math.min(pick.listed, pick.maxPicked) - pick.picked
    const more =
      writing > pick.asked
        ? 'Untick an idea or a format to write fewer.'
        : need <= left
          ? `Tick ${need} more ${need === 1 ? 'idea' : 'ideas'} to reach ${pick.asked}.`
          : `There ${pick.listed === 1 ? 'is' : 'are'} only ${plural(pick.listed, 'idea')} here: tick another format, or start another run after this.`
    out.push({ message: `${said} ${more}`, blocks: false })
  }
  const leftOut = pick.askedFormats.filter(f => !pick.formats.includes(f))
  const off = leftOut.filter(f => !pick.offered.includes(f))
  const unticked = leftOut.filter(f => pick.offered.includes(f))
  if (unticked.length > 0)
    out.push({
      message: `You asked for ${unticked.map(formatName).join(' and ')}, not ticked here.`,
      blocks: false
    })
  if (off.length > 0)
    out.push({
      message: `You asked for ${off.map(formatName).join(' and ')}, turned off for this identity.`,
      link: { href: '/identity/preferences', label: 'Open Preferences' },
      blocks: false
    })
  return out
}

/** The facts a file idea quotes, with the file, the page and whether they were checked. */
function FactList({ facts }: { facts: Choices['ideas'][number]['facts'] }) {
  return (
    <ul className="border-border mt-1.5 ml-9 space-y-2 border-l-2 pl-3">
      {facts.map((fact, i) => (
        <li key={`${fact.file}-${i}`} className="leading-snug">
          <span className="text-foreground block">“{fact.quote || fact.claim}”</span>
          <span className="text-muted mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11px]">
            <FileText aria-hidden className="h-3 w-3" />
            {fact.file}
            {fact.page !== null && ` · page ${fact.page}`}
            <span
              className={cn(
                'font-medium',
                fact.checked ? TONES.success.text : TONES.warning.text
              )}
            >
              · {fact.checked ? 'found in the file' : 'read by the AI, not checked'}
            </span>
          </span>
        </li>
      ))}
    </ul>
  )
}

/** Edit an idea's angle and hook, as on the Ideas page. */
function IdeaEditForm({
  angle: startAngle,
  hook: startHook,
  disabled,
  onSave,
  onCancel
}: {
  angle: string
  hook: string
  disabled: boolean
  /** Null when saved, else what went wrong. */
  onSave: (edit: { angle: string; hook: string }) => Promise<string | null>
  onCancel: () => void
}) {
  const [angle, setAngle] = useState(startAngle)
  const [hook, setHook] = useState(startHook)
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const changed = angle.trim() !== startAngle.trim() || hook.trim() !== startHook.trim()
  return (
    <form
      className="border-border bg-background/60 mt-1.5 ml-9 space-y-2 rounded-lg border p-2.5"
      onSubmit={async e => {
        e.preventDefault()
        setSaving(true)
        setProblem(await onSave({ angle, hook }))
        setSaving(false)
      }}
    >
      <label className="text-foreground block text-[11px] font-medium">
        Angle
        <TextArea
          rows={2}
          maxRows={5}
          maxLength={600}
          value={angle}
          onChange={e => setAngle(e.target.value)}
          className="mt-1 text-xs"
        />
      </label>
      <label className="text-foreground block text-[11px] font-medium">
        Hook
        <TextArea
          rows={2}
          maxRows={5}
          maxLength={600}
          value={hook}
          onChange={e => setHook(e.target.value)}
          className="mt-1 text-xs"
        />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={disabled || saving || !changed}>
          {saving ? 'Saving…' : 'Save'}
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
        {problem && <span className={cn('text-[11px]', TONES.danger.text)}>{problem}</span>}
      </div>
    </form>
  )
}

/** Reject an idea, with a reason the app learns from (optional). */
function IdeaRejectForm({
  disabled,
  onReject,
  onCancel
}: {
  disabled: boolean
  /** Null when rejected, else what went wrong. */
  onReject: (reason: string) => Promise<string | null>
  onCancel: () => void
}) {
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  return (
    <form
      className={cn(
        'mt-1.5 ml-9 space-y-2 rounded-lg border p-2.5',
        TONES.danger.border
      )}
      onSubmit={async e => {
        e.preventDefault()
        setSaving(true)
        setProblem(await onReject(reason))
        setSaving(false)
      }}
    >
      <label className="text-foreground block text-[11px] font-medium">
        Why? <span className="text-muted font-normal">Optional: the app learns from it</span>
        <TextField
          maxLength={600}
          value={reason}
          onChange={e => setReason(e.target.value)}
          placeholder="For example: we said this last month."
          className="mt-1 text-xs"
        />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="submit"
          size="sm"
          disabled={disabled || saving}
          className="bg-rose-600 text-white hover:bg-rose-700"
        >
          {saving ? 'Rejecting…' : 'Reject idea'}
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
        {problem && <span className={cn('text-[11px]', TONES.danger.text)}>{problem}</span>}
      </div>
    </form>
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

const FOOTER_LINK = cn(
  'text-muted hover:text-foreground hover:bg-surface-hover inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-[13px] font-medium transition-colors',
  FOCUS_RING
)

/**
 * No ideas came out of a run or a file. Not an error: the reason, and where
 * to look or add sources; Kavi then offers what to try next.
 */
export function NoIdeasCard({
  reason,
  runId,
  knowledge = true
}: {
  reason: string
  /** The run's page, to see what it found and why each idea was left out. */
  runId?: string | null
  /** Offer the knowledge base: more sources give a run more to build on. */
  knowledge?: boolean
}) {
  const links = (
    <>
      {runId && (
        <Link href={`/runs/${runId}`} className={FOOTER_LINK}>
          See the run
          <ArrowUpRight aria-hidden className="h-3.5 w-3.5" />
        </Link>
      )}
      {knowledge && (
        <Link href={KNOWLEDGE_PATH} className={FOOTER_LINK}>
          Add sources
          <ArrowUpRight aria-hidden className="h-3.5 w-3.5" />
        </Link>
      )}
    </>
  )
  return (
    <Card
      label="No ideas this time"
      icon={Lightbulb}
      tone="neutral"
      title="No ideas this time"
      subtitle={reason}
      footer={runId || knowledge ? links : undefined}
    />
  )
}
