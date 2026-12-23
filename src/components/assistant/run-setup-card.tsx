'use client'

import { ASSISTANT_NAME } from '@/lib/assistant/name'
import { assistantRunSetup } from '@/app/(app)/assistant-actions'
import { Button } from '@/components/button'
import { StatusChip } from '@/components/ui/status-chip'
import { encodeRunChoices } from '@/lib/assistant/approval-choices'
import { MAX_PICKED_IDEAS } from '@/lib/assistant/tool-registry'
import { cn } from '@/lib/cn'
import { isPlatformId, type PlatformId } from '@/lib/platforms'
import { getToolName } from 'ai'
import {
  AlertCircle,
  CircleSlash,
  FileSearch,
  FileText,
  Loader2,
  Play,
  Sparkles,
  Target
} from 'lucide-react'
import Link from 'next/link'
import { useEffect, useState, type ReactNode } from 'react'
import {
  Callout,
  Card,
  CheckBox,
  LINK_CLASS,
  Line,
  TextButton,
  ToggleChip,
  plural,
  record,
  strings,
  text,
  type ToolCardProps
} from './tool-line'

type Setup = Extract<
  Awaited<ReturnType<typeof assistantRunSetup>>,
  { success: true }
>

/** Kavi's suggestion, marked; never ticked for the user. */
function Suggested() {
  return (
    <StatusChip tone="brand" size="xs">
      Suggested
    </StatusChip>
  )
}

function Section({
  title,
  hint,
  action,
  children
}: {
  title: string
  hint?: string
  /** A small button at the end of the title row. */
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <fieldset className="mt-3.5 first:mt-0">
      <legend className="text-foreground mb-1.5 flex min-h-5.5 w-full items-center justify-between gap-2 text-xs font-medium">
        <span>
          {title}
          {hint && <span className="text-muted ml-1.5 font-normal">{hint}</span>}
        </span>
        {action}
      </legend>
      {children}
    </fieldset>
  )
}

/**
 * "The user confirms what an idea run (or reading a file) uses": the
 * identity's active goals, its platforms and its skills, from the server,
 * with Kavi's suggestions marked but not ticked. Start answers the approval
 * with what the user ticked (encodeRunChoices); the server runs with that,
 * not with Kavi's suggestions. Not now starts nothing.
 */
export function RunSetupCard({
  part,
  identityId,
  isNewest,
  busy,
  onRespond
}: ToolCardProps) {
  const fromFile = getToolName(part) === 'ideasFromFile'
  const input = record(part.input)
  const suggestedGoals = strings(input.goalIds)
  const suggestedSkills = strings(input.skillIds)
  const suggestedPlatform = isPlatformId(input.platform) ? input.platform : null
  const files = strings(input.files)
  const asking = part.state === 'approval-requested'
  const canRespond = isNewest && !busy

  const [setup, setSetup] = useState<Setup>()
  const [problem, setProblem] = useState<string>()
  const [goals, setGoals] = useState<string[]>([])
  const [platform, setPlatform] = useState<PlatformId | null>(null)
  const [skills, setSkills] = useState<string[]>([])
  const [count, setCount] = useState(
    typeof input.count === 'number'
      ? Math.min(Math.max(input.count, 1), MAX_PICKED_IDEAS)
      : 3
  )

  useEffect(() => {
    if (!asking || !isNewest) return
    let live = true
    assistantRunSetup(identityId)
      .then(res => {
        if (!live) return
        if (res.success) setSetup(res)
        else setProblem(res.error)
      })
      .catch(() => live && setProblem('Your goals could not be loaded.'))
    return () => {
      live = false
    }
  }, [asking, isNewest, identityId])

  if (part.state === 'approval-responded')
    return part.approval.approved ? (
      <Line icon={Loader2} spin>
        {fromFile ? 'Reading the file for ideas…' : 'Starting the idea run…'}
      </Line>
    ) : (
      <Line icon={CircleSlash}>
        {fromFile ? 'The file was not read' : 'No idea run was started'}
      </Line>
    )
  if (part.state === 'output-denied')
    return (
      <Line icon={CircleSlash}>
        {fromFile ? 'The file was not read' : 'No idea run was started'}
      </Line>
    )
  if (!asking) return null
  if (!isNewest)
    return (
      <Line icon={CircleSlash}>
        Not answered: {fromFile ? 'the file was not read.' : 'no run was started.'}
      </Line>
    )
  if (problem)
    return (
      <Line icon={AlertCircle} tone="error">
        {problem}
      </Line>
    )
  if (!setup)
    return (
      <Line icon={Loader2} spin>
        Loading your goals…
      </Line>
    )

  const approvalId = part.approval.id
  const toggle = (list: string[], id: string) =>
    list.includes(id) ? list.filter(x => x !== id) : [...list, id]
  // Kavi's suggestions first, then the rest, as the server lists them.
  const byFirst = <T extends { id: string }>(items: T[], first: string[]) => [
    ...items.filter(i => first.includes(i.id)),
    ...items.filter(i => !first.includes(i.id))
  ]
  const goalList = byFirst(setup.goals, suggestedGoals)
  const skillList = byFirst(setup.skills, suggestedSkills)
  const suggestedLeft = setup.goals
    .map(g => g.id)
    .filter(id => suggestedGoals.includes(id) && !goals.includes(id))
  const needsGoal = !fromFile
  const blocked = needsGoal && goals.length === 0
  const start = () =>
    onRespond(
      approvalId,
      true,
      encodeRunChoices({
        goalIds: goals,
        platform,
        skillIds: skills,
        ...(fromFile ? { count } : {})
      })
    )

  return (
    <Card
      label={fromFile ? 'Find ideas in the file' : 'Start an idea run'}
      icon={fromFile ? FileSearch : Play}
      title={
        fromFile
          ? files.length > 1
            ? 'Find ideas in these files?'
            : 'Find ideas in the file?'
          : 'Start an idea run?'
      }
      subtitle={
        fromFile
          ? `${ASSISTANT_NAME} reads the file and writes ideas whose facts are quoted from it. Tick what to use; ${ASSISTANT_NAME}’s suggestions are marked.`
          : `The run researches and writes ideas for a few minutes. Tick what it uses; ${ASSISTANT_NAME}’s suggestions are marked.`
      }
      footer={
        <>
          <Button
            type="button"
            size="sm"
            disabled={!canRespond || blocked}
            onClick={start}
          >
            {fromFile ? (
              <FileSearch aria-hidden className="h-3.5 w-3.5" />
            ) : (
              <Play aria-hidden className="h-3.5 w-3.5" />
            )}
            {fromFile ? `Find ${plural(count, 'idea')}` : 'Start the run'}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={!canRespond}
            onClick={() => onRespond(approvalId, false)}
          >
            Not now
          </Button>
          {blocked && setup.goals.length > 0 && (
            <span className="text-muted text-[11px]">Tick a goal first.</span>
          )}
        </>
      }
    >
      {fromFile && (
        <Section title="Files">
          <ul className="space-y-1">
            {(files.length ? files : ['The files on your newest message']).map(
              name => (
                <li
                  key={name}
                  className="text-foreground flex min-w-0 items-center gap-1.5"
                >
                  <FileText aria-hidden className="text-muted h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{name}</span>
                </li>
              )
            )}
          </ul>
        </Section>
      )}

      <Section
        title="Goals"
        hint={fromFile ? 'Optional: ideas can serve no goal' : 'Tick at least one'}
        action={
          suggestedLeft.length > 0 && (
            <TextButton
              disabled={!canRespond}
              onClick={() => setGoals(now => [...now, ...suggestedLeft])}
            >
              Tick {suggestedLeft.length} suggested
            </TextButton>
          )
        }
      >
        {setup.goals.length === 0 ? (
          <Callout tone={fromFile ? 'neutral' : 'warning'} icon={Target}>
            You have no active goals.{' '}
            <Link href="/goals" className={LINK_CLASS}>
              Add one in Goals
            </Link>
            {fromFile ? '; the ideas can serve no goal.' : ' first.'}
          </Callout>
        ) : (
          <ul className="space-y-1.5">
            {goalList.map(goal => {
              const on = goals.includes(goal.id)
              return (
                <li key={goal.id}>
                  <label
                    className={cn(
                      'flex gap-2.5 rounded-lg border px-2.5 py-2 transition-colors',
                      canRespond ? 'cursor-pointer' : 'cursor-not-allowed',
                      on
                        ? 'border-brand/50 bg-brand/[0.06]'
                        : 'border-border bg-background/60 hover:border-muted/50'
                    )}
                  >
                    <CheckBox
                      checked={on}
                      disabled={!canRespond}
                      onChange={() => setGoals(now => toggle(now, goal.id))}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-start gap-2">
                        <span className="text-foreground flex-1 text-[13px] leading-snug font-medium">
                          {goal.title}
                        </span>
                        {suggestedGoals.includes(goal.id) && <Suggested />}
                      </span>
                      {goal.objective && (
                        <span className="text-muted mt-0.5 line-clamp-2 block leading-snug">
                          {goal.objective}
                        </span>
                      )}
                    </span>
                  </label>
                </li>
              )
            })}
          </ul>
        )}
      </Section>

      {setup.platforms.length > 1 && (
        <Section title="Platform">
          <div className="flex flex-wrap gap-1.5">
            <ToggleChip
              on={platform === null}
              disabled={!canRespond}
              onClick={() => setPlatform(null)}
            >
              All platforms
            </ToggleChip>
            {setup.platforms.map(p => (
              <ToggleChip
                key={p.id}
                on={platform === p.id}
                disabled={!canRespond}
                onClick={() => setPlatform(p.id)}
              >
                {p.label}
                {suggestedPlatform === p.id && (
                  <span className="text-muted font-normal"> · suggested</span>
                )}
              </ToggleChip>
            ))}
          </div>
        </Section>
      )}

      {fromFile && (
        <Section title="How many ideas">
          <div className="flex flex-wrap gap-1.5">
            {Array.from({ length: MAX_PICKED_IDEAS }, (_, i) => i + 1).map(n => (
              <ToggleChip
                key={n}
                on={count === n}
                disabled={!canRespond}
                onClick={() => setCount(n)}
              >
                {n}
              </ToggleChip>
            ))}
          </div>
        </Section>
      )}

      {(skillList.length > 0 || setup.alwaysOn.length > 0) && (
        <Section title="Skills">
          {setup.alwaysOn.length > 0 && (
            <p className="text-muted mb-1.5 flex items-start gap-1.5 leading-snug">
              <Sparkles aria-hidden className="mt-px h-3 w-3 shrink-0" />
              <span>Always used: {setup.alwaysOn.join(', ')}</span>
            </p>
          )}
          {skillList.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {skillList.map(skill => (
                <ToggleChip
                  key={skill.id}
                  on={skills.includes(skill.id)}
                  disabled={!canRespond}
                  onClick={() => setSkills(now => toggle(now, skill.id))}
                >
                  {skill.name}
                  {suggestedSkills.includes(skill.id) && (
                    <span className="text-muted font-normal"> · suggested</span>
                  )}
                </ToggleChip>
              ))}
            </div>
          )}
        </Section>
      )}

      {text(input.request) && (
        <p className="text-muted mt-3 leading-snug">
          About: “{text(input.request)}”
        </p>
      )}
    </Card>
  )
}
