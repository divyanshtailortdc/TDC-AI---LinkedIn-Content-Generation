'use client'

import { assistantDraftProgress } from '@/app/(app)/assistant-actions'
import { ProgressBar } from '@/components/ui/meter'
import { StatusChip } from '@/components/ui/status-chip'
import { AlertCircle, Check, FileText, Loader2, PenLine } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { FixChoice, fixSummary } from './fix-choice'
import {
  draftIdeaSettled,
  draftProgressSettled,
  type DraftStage
} from '@/lib/assistant/progress'
import {
  Card,
  Line,
  PostLinks,
  plural,
  record,
  strings,
  text,
  type ToolCardProps
} from './tool-line'
import { FAST_POLL_MS, usePoll } from './use-poll'

type WrittenPost = {
  postId: string
  format: string
  opening: string
  problems: string[]
}

type Progress = Extract<
  Awaited<ReturnType<typeof assistantDraftProgress>>,
  { success: true }
>

/** What a post still being written is doing, after "1 post". */
const STAGE_NOTES: Record<DraftStage, string> = {
  writing: 'being written',
  checking: 'being checked',
  picture: 'getting its picture'
}

/** "1 post being checked · 2 posts getting their pictures", in stage order. */
function stagesLine(stages: readonly DraftStage[]): string {
  return (Object.keys(STAGE_NOTES) as DraftStage[])
    .map(stage => ({ stage, n: stages.filter(s => s === stage).length }))
    .filter(({ n }) => n > 0)
    .map(({ stage, n }) =>
      `${plural(n, 'post')} ${
        stage === 'picture' && n > 1 ? 'getting their pictures' : STAGE_NOTES[stage]
      }`
    )
    .join(' · ')
}

/** waitForPosts' result: the posts, the ideas not written, and the posts to fix. */
function writingResult(progress: Progress, idsKey: string, fix: string[]) {
  const found = new Map(progress.ideas.map(idea => [idea.id, idea]))
  return {
    posts: progress.posts.slice(0, 40),
    failed: idsKey
      .split(',')
      .filter(Boolean)
      .filter(id => !progress.posts.some(p => p.ideaId === id))
      .map(id => ({
        ideaId: id,
        error:
          found.get(id)?.error ??
          (found.has(id) ? 'It could not be written.' : 'This idea was not found.')
      })),
    fix
  }
}

/**
 * Follows the posts writePosts started. It waits until each idea has a post
 * or a reported failure. Then, if the checks found problems, the user ticks
 * the posts Kavi should fix (nothing is ticked for them); the results, with
 * those posts as `fix`, go to Kavi. With no problems they go at once.
 */
export function DraftProgressCard({
  part,
  identityId,
  chatId,
  isNewest,
  busy,
  onOutput
}: ToolCardProps) {
  const ideaIds = strings(record(part.input).ideaIds)
  const idsKey = ideaIds.join(',')
  const open = part.state === 'input-available' && isNewest
  const answered = useRef(false)
  // When the card first saw each idea approved with no error, so it stops
  // waiting on one whose error never comes (draftIdeaSettled).
  const approvedSince = useRef(new Map<string, number>())
  const { value: progress, problem } = usePoll({
    // Only once the reply has finished: Kavi can call the work and this
    // card in one step, and a check made before the work has started
    // would read it as already over.
    active: open && !busy,
    key: idsKey,
    load: async () => {
      const res = await assistantDraftProgress(
        identityId,
        idsKey.split(',').filter(Boolean),
        chatId
      )
      if (!res.success) return res
      const now = Date.now()
      const since = approvedSince.current
      return {
        ...res,
        ideas: res.ideas.map(idea => {
          if (idea.status !== 'approved' || idea.error) {
            since.delete(idea.id)
            return idea
          }
          const first = since.get(idea.id) ?? now
          since.set(idea.id, first)
          return { ...idea, approvedForMs: now - first }
        })
      }
    },
    done: res => draftProgressSettled(res.ideas),
    everyMs: FAST_POLL_MS
  })
  const done =
    progress !== undefined && draftProgressSettled(progress.ideas)

  const written = progress?.posts.slice(0, 40) ?? []
  const flagged = written.filter(p => p.problems.length > 0)
  const answer = (fix: string[]) => {
    if (!progress || answered.current) return
    answered.current = true
    onOutput(part.toolCallId, 'waitForPosts', writingResult(progress, idsKey, fix))
  }

  // Nothing to decide: every post passed the checks, or none was written.
  useEffect(() => {
    if (!open || busy || !done || answered.current || !progress) return
    if (progress.posts.slice(0, 40).some(p => p.problems.length > 0)) return
    answered.current = true
    onOutput(part.toolCallId, 'waitForPosts', writingResult(progress, idsKey, []))
  }, [open, busy, done, progress, idsKey, onOutput, part.toolCallId])

  if (part.state === 'input-streaming')
    return (
      <Line icon={Loader2} spin>
        Following the writing…
      </Line>
    )

  if (part.state === 'output-available') {
    const output = record(part.output)
    const posts = (Array.isArray(output.posts) ? output.posts : []).map(
      p => record(p) as unknown as WrittenPost
    )
    const failed = Array.isArray(output.failed) ? output.failed.length : 0
    const fixing = fixSummary(strings(output.fix))
    return (
      <div>
        <Line
          icon={posts.length ? Check : AlertCircle}
          tone={posts.length ? 'done' : 'error'}
        >
          {posts.length === 0
            ? 'No post could be written.'
            : `${plural(posts.length, 'post')} written${failed ? `; ${plural(failed, 'idea')} could not be written` : ''}`}
          {fixing && ` · ${fixing}`}
        </Line>
        <PostLinks
          posts={posts.map(p => {
            const problems = Array.isArray(p.problems) ? p.problems.length : 0
            return {
              postId: p.postId,
              label: `${text(p.format)}: ${text(p.opening)}`,
              note: problems ? plural(problems, 'problem') : 'Passes checks',
              noteTone: problems ? 'warning' : 'success'
            }
          })}
        />
      </div>
    )
  }

  if (part.state !== 'input-available') return null
  if (!isNewest) return <Line icon={FileText}>Not followed to the end.</Line>
  if (problem)
    return (
      <Line icon={AlertCircle} tone="error">
        {problem}
      </Line>
    )

  if (done && flagged.length > 0)
    return (
      <FixChoice
        title={`${plural(written.length, 'post')} written`}
        posts={flagged.map(p => ({
          postId: p.postId,
          label: `${p.format}: ${p.opening}`,
          problems: p.problems
        }))}
        passing={written.length - flagged.length}
        busy={busy}
        onAnswer={answer}
      />
    )

  const finished = progress
    ? progress.ideas.filter(draftIdeaSettled).length
    : 0
  const total = progress?.ideas.length ?? ideaIds.length
  const stages = progress?.writing ?? []
  const stillDrafting = progress
    ? progress.ideas.some(idea => idea.status === 'drafting')
    : false
  // A post shows up in `writing` once its first call ends (the text).
  const now =
    stages.length > 0
      ? stagesLine(stages)
      : stillDrafting
        ? 'writing the text'
        : null
  return (
    <Card
      label="Writing posts"
      icon={PenLine}
      title="Writing posts"
      subtitle="Each post is written from its idea and checked against the platform's rules. This takes a minute or two per idea."
      status={
        <StatusChip tone="brand" spinning>
          {progress ? `${finished} of ${plural(total, 'idea')}` : 'Starting'}
        </StatusChip>
      }
    >
      <ProgressBar
        value={finished}
        max={Math.max(total, 1)}
        indeterminate={!progress || finished === 0}
        label="How many ideas are written"
      />
      {now && (
        <p className="text-muted mt-2 text-xs" aria-live="polite">
          Now: {now}
        </p>
      )}
    </Card>
  )
}
