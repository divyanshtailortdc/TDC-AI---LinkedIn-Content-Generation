'use client'

import { ASSISTANT_NAME } from '@/lib/assistant/name'
import { assistantRunSetup } from '@/app/(app)/assistant-actions'
import { Button } from '@/components/button'
import { PlatformMark } from '@/components/platform-mark'
import { StatusChip } from '@/components/ui/status-chip'
import { TONES } from '@/components/ui/tone'
import { encodeRunChoices } from '@/lib/assistant/approval-choices'
import { MAX_PICKED_IDEAS } from '@/lib/assistant/tool-registry'
import { cn } from '@/lib/cn'
import {
  goalPlatformsLabel,
  goalServes,
  isPlatformId,
  type PlatformId
} from '@/lib/formats'
import { goalSkillTitles, SKILL_BUDGET } from '@/lib/skill-library'
import { getToolName } from 'ai'
import {
  AlertCircle,
  CircleSlash,
  FileSearch,
  FileText,
  Loader2,
  Play,
  Target
} from 'lucide-react'
import Link from 'next/link'
import { useEffect, useState, type ReactNode } from 'react'
import {
  FieldError,
  fieldProblem,
  ProblemList,
  useGenerationCheck
} from './generation-check'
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

/** More skills than this scroll inside the card. */
const SKILLS_SHOWN = 6

/** A goal or a skill to tick: highlighted while it is. */
const rowClass = (on: boolean, usable: boolean, className?: string) =>
  cn(
    'flex items-start gap-2.5 rounded-lg border px-2.5 py-2 transition-colors',
    usable ? 'cursor-pointer' : 'cursor-not-allowed',
    on
      ? 'border-brand/50 bg-brand/[0.06]'
      : 'border-border bg-background/60',
    !on && usable && 'hover:border-muted/50',
    className
  )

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
  error,
  children
}: {
  title: string
  hint?: string
  /** What is wrong here, once the user has tried to start. */
  error?: string | null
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
      {error && <FieldError>{error}</FieldError>}
    </fieldset>
  )
}

/**
 * "The user confirms what an idea run (or reading a file) uses": the
 * identity's active goals, every platform the app writes for and the
 * identity's skills, from the server, with Kavi's suggestions marked but not
 * ticked. Start answers the approval with what the user ticked
 * (encodeRunChoices); the server runs with exactly that, not with Kavi's
 * suggestions or the "always on" skills. Only the skills a ticked goal adds
 * itself are on without a tick, and locked. Start always answers: with what
 * is still missing or in the way (./generation-check.tsx), or by starting.
 * Not now starts nothing.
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
  // `platform`: what a card from before several could be ticked suggested.
  const suggestedPlatforms = [...strings(input.platforms), text(input.platform)]
    .filter(isPlatformId)
  const files = strings(input.files)
  const asking = part.state === 'approval-requested'
  const canRespond = isNewest && !busy

  const [setup, setSetup] = useState<Setup>()
  const [problem, setProblem] = useState<string>()
  const [goals, setGoals] = useState<string[]>([])
  const [platforms, setPlatforms] = useState<PlatformId[]>([])
  const [skills, setSkills] = useState<string[]>([])
  const [count, setCount] = useState(
    typeof input.count === 'number'
      ? Math.min(Math.max(input.count, 1), MAX_PICKED_IDEAS)
      : 3
  )

  // Start was clicked: what is missing shows from then on, until it is not.
  const [tried, setTried] = useState(false)
  const work = fromFile ? 'file' : 'run'
  const { problems, checking, check } = useGenerationCheck(identityId, {
    active: asking && isNewest,
    onOpen: { work }
  })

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
  // A goal or a skill for other platforms than those ticked is not used; its
  // tick is kept, so changing the platforms back brings it back.
  const goalFits = (goal: Setup['goals'][number]) =>
    platforms.length === 0 || platforms.some(p => goalServes(goal, p))
  const skillFits = (skill: Setup['skills'][number]) =>
    skill.platforms.length === 0 ||
    platforms.length === 0 ||
    skill.platforms.some(p => platforms.includes(p))
  const usedGoals = setup.goals
    .filter(g => goals.includes(g.id) && goalFits(g))
    .map(g => g.id)
  const suggestedLeft = setup.goals
    .filter(
      g => suggestedGoals.includes(g.id) && !goals.includes(g.id) && goalFits(g)
    )
    .map(g => g.id)
  const fromGoals = goalSkillTitles(setup.goalSkills, usedGoals)
  const usedSkills = setup.skills.filter(
    s => skillFits(s) && (fromGoals.has(s.id) || skills.includes(s.id))
  ).length
  const turnedOff = setup.platforms.filter(
    p => !p.on && platforms.includes(p.id)
  )
  const videoOnly = setup.platforms.filter(p => p.formats.length === 0)
  const names = platforms
    .map(id => setup.platforms.find(p => p.id === id)?.label ?? id)
    .join(', ')
  const goalError =
    fromFile || usedGoals.length > 0
      ? null
      : setup.goals.length === 0
        ? 'Add an active goal first: a run writes ideas for a goal.'
        : goals.length > 0 || !setup.goals.some(goalFits)
          ? `No goal ticked is for ${names}. Tick another goal, or change the platforms.`
          : 'Tick at least one goal.'
  const platformError =
    platforms.length === 0 ? 'Tick at least one platform.' : null
  const missing = [goalError, platformError].filter(m => m !== null)
  const start = async () => {
    setTried(true)
    if (missing.length > 0) return
    // Checked again now: a run may have started, or a limit been reached,
    // since the card opened.
    if ((await check({ work })).some(p => p.blocks)) return
    respond()
  }
  const respond = () =>
    onRespond(
      approvalId,
      true,
      encodeRunChoices({
        goalIds: usedGoals,
        platforms,
        // With none to tick, the identity's default is left as it is.
        skillIds:
          setup.skills.length > 0
            ? setup.skills
                .filter(s => skillFits(s) && skills.includes(s.id))
                .map(s => s.id)
            : null,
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
            disabled={!canRespond}
            loading={checking}
            onClick={() => void start()}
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
        error={tried ? goalError : null}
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
              const fits = goalFits(goal)
              const on = fits && goals.includes(goal.id)
              return (
                <li key={goal.id}>
                  <label
                    className={rowClass(on, canRespond && fits)}
                  >
                    <CheckBox
                      checked={on}
                      disabled={!canRespond || !fits}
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
                      {goal.platforms.length > 0 && (
                        <span
                          className={cn(
                            'mt-0.5 block text-[11px] leading-snug',
                            fits ? 'text-muted' : TONES.warning.text
                          )}
                        >
                          {fits
                            ? goalPlatformsLabel(goal.platforms)
                            : `For ${goalPlatformsLabel(goal.platforms)}: not used with the platforms ticked`}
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

      <Section
        title="Platforms"
        hint="Tick at least one"
        error={tried ? platformError : null}
      >
        <div className="flex flex-wrap gap-1.5">
          {setup.platforms.map(p => {
            const writable = p.formats.length > 0
            return (
              <ToggleChip
                key={p.id}
                on={platforms.includes(p.id)}
                disabled={!canRespond || !writable}
                onClick={() =>
                  setPlatforms(now =>
                    now.includes(p.id) ? now.filter(x => x !== p.id) : [...now, p.id]
                  )
                }
              >
                <PlatformMark platform={p.id} className="h-3.5 w-3.5 shrink-0" />
                {p.label}
                {writable && suggestedPlatforms.includes(p.id) && (
                  <span className="text-muted font-normal"> · suggested</span>
                )}
              </ToggleChip>
            )
          })}
        </div>
        {turnedOff.length > 0 && (
          <p className="text-muted mt-1.5 text-[11px] leading-snug">
            {turnedOff.map(p => p.label).join(' and ')}{' '}
            {turnedOff.length === 1 ? 'is' : 'are'} off in Preferences: used this
            time only, as {turnedOff.flatMap(p => p.formats).join(' and ')}.
          </p>
        )}
        {videoOnly.length > 0 && (
          <p className="text-muted mt-1.5 text-[11px] leading-snug">
            {videoOnly.map(p => p.label).join(' and ')}: videos only, from Create
            posts → Short video.
          </p>
        )}
      </Section>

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

      {skillList.length > 0 && (
        <Section title="Skills" hint="Optional: only ticked ones are used">
          <ul
            className={cn(
              'space-y-1',
              skillList.length > SKILLS_SHOWN && 'max-h-64 overflow-y-auto pr-1'
            )}
          >
            {skillList.map(skill => {
              const goalTitles = fromGoals.get(skill.id)
              const fits = skillFits(skill)
              const on =
                fits && (Boolean(goalTitles) || skills.includes(skill.id))
              const locked = Boolean(goalTitles) || !fits
              return (
                <li key={skill.id}>
                  <label
                    title={
                      goalTitles
                        ? `Added by the goal ${goalTitles.map(t => `“${t}”`).join(', ')}. Change it on the goal.`
                        : skill.description || undefined
                    }
                    className={rowClass(on, canRespond && !locked, 'py-1.5')}
                  >
                    <CheckBox
                      checked={on}
                      disabled={!canRespond || locked}
                      onChange={() => setSkills(now => toggle(now, skill.id))}
                    />
                    <span className={cn('min-w-0 flex-1', !fits && 'opacity-60')}>
                      <span className="text-foreground block truncate leading-snug font-medium">
                        {skill.name}
                      </span>
                      {(skill.description || skill.platforms.length > 0) && (
                        <span className="text-muted mt-0.5 block truncate text-[11px] leading-snug">
                          {[goalPlatformsLabel(skill.platforms), skill.description]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      )}
                    </span>
                    {goalTitles ? (
                      <StatusChip tone="neutral" size="xs">
                        From goal
                      </StatusChip>
                    ) : suggestedSkills.includes(skill.id) ? (
                      <Suggested />
                    ) : (
                      skill.usual && (
                        <StatusChip tone="neutral" size="xs">
                          Usually on
                        </StatusChip>
                      )
                    )}
                  </label>
                </li>
              )
            })}
          </ul>
          {usedSkills > SKILL_BUDGET.skills && (
            <p className="text-muted mt-1.5 text-[11px] leading-snug">
              One idea or post uses at most {SKILL_BUDGET.skills} skills, so some of
              these may be left out.
            </p>
          )}
        </Section>
      )}

      {text(input.request) && (
        <p className="text-muted mt-3 leading-snug">
          About: “{text(input.request)}”
        </p>
      )}
      <ProblemList
        problems={[
          ...(tried ? missing.map(fieldProblem) : []),
          ...problems
        ]}
      />
    </Card>
  )
}
