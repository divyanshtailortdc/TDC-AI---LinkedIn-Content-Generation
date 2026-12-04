'use client'

import { Button } from '@/components/button'
import { StatusChip } from '@/components/ui/status-chip'
import { getToolName, type UIMessage } from 'ai'
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ExternalLink,
  FileText,
  Lightbulb,
  Loader2,
  ShieldAlert,
  Sparkles,
  Wrench,
  XCircle
} from 'lucide-react'
import Link from 'next/link'
import { useEffect, useMemo, useState } from 'react'

export type AgentToolUIPart = Extract<
  UIMessage['parts'][number],
  { toolCallId: string }
>

const CRITICAL_TOOL_NAMES = new Set([
  'deleteGoal',
  'deleteIdeas',
  'approvePost',
  'publishOrSchedulePost',
  'cancelPublication',
  'deletePost',
  'startDrafting'
])

const TOOL_LABELS: Record<string, string> = {
  loadSkill: 'Loaded workflow playbook',
  getIdentityOverview: 'Checked brand identity',
  searchKnowledgeBase: 'Searched knowledge base',
  listKnowledgeDocuments: 'Listed knowledge documents',
  listGoals: 'Listed goals',
  listIdeas: 'Listed ideas',
  listPosts: 'Listed posts',
  getPostDetail: 'Inspected post draft',
  getRunStatus: 'Checked run progress',
  getCalendarOverview: 'Checked calendar & connections',
  suggestGoals: 'Generated goal suggestions',
  saveGoal: 'Saved goal',
  deleteGoal: 'Delete Goal',
  startIdeationRun: 'Started ideation run',
  stopIdeationRun: 'Stopped ideation run',
  decideIdeas: 'Updated idea decisions',
  deleteIdeas: 'Delete Ideas',
  startDrafting: 'Start Drafting Posts',
  updatePostText: 'Updated post copy',
  regeneratePost: 'Regenerated post',
  regeneratePostMedia: 'Updated post media',
  addPlatformVersion: 'Created platform version',
  approvePost: 'Approve Post',
  planPostSchedule: 'Updated calendar plan',
  publishOrSchedulePost: 'Publish or Schedule Post',
  cancelPublication: 'Cancel Publication',
  deletePost: 'Delete Post'
}

const ACTIVE_RUN_STATUSES = new Set([
  'queued',
  'running',
  'researching',
  'ideating'
])

interface PolledRunState {
  id: string
  status: string
  channel: string | null
  currentStep: number
  totalSteps: number
  error: string | null
  ideasCount: number
}

function RunProgressCard({
  accountId,
  initialOutput,
  onCompleted
}: {
  accountId: string
  initialOutput: Record<string, unknown>
  onCompleted?: () => void
}) {
  const initialRun =
    (initialOutput.run as Record<string, unknown> | undefined) ?? initialOutput
  const runId = String(initialRun.id ?? initialOutput.runId ?? '')
  const [polled, setPolled] = useState<PolledRunState | null>(() =>
    runId
      ? {
          id: runId,
          status: String(initialRun.status ?? 'queued'),
          channel:
            typeof initialRun.channel === 'string' ? initialRun.channel : null,
          currentStep: Number(initialRun.currentStep ?? 0),
          totalSteps: Number(initialRun.totalSteps ?? 3),
          error: typeof initialRun.error === 'string' ? initialRun.error : null,
          ideasCount: Number(initialRun.ideasCount ?? 0)
        }
      : null
  )

  const isWorking = Boolean(polled && ACTIVE_RUN_STATUSES.has(polled.status))

  useEffect(() => {
    if (!runId || !isWorking) return
    let active = true
    const timer = setInterval(async () => {
      try {
        const res = await fetch(
          `/api/agent/jobs/status?accountId=${encodeURIComponent(accountId)}&runId=${encodeURIComponent(runId)}`
        )
        if (!res.ok) return
        const data = (await res.json()) as { run: PolledRunState | null }
        if (!active || !data.run) return
        setPolled(data.run)
        if (!ACTIVE_RUN_STATUSES.has(data.run.status)) {
          onCompleted?.()
        }
      } catch {
        // Retry on next interval
      }
    }, 4000)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [accountId, runId, isWorking, onCompleted])

  if (!runId || !polled) return null

  return (
    <div className="border-border bg-surface-subtle mt-2 rounded-xl border p-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-medium">
          {isWorking ? (
            <Loader2 className="text-brand h-3.5 w-3.5 animate-spin" />
          ) : polled.status === 'failed' || polled.status === 'stopped' ? (
            <XCircle className="text-danger h-3.5 w-3.5" />
          ) : (
            <CheckCircle2 className="text-success h-3.5 w-3.5" />
          )}
          <span>Ideation Run</span>
          {polled.channel ? (
            <span className="text-muted">({polled.channel})</span>
          ) : null}
        </div>
        <StatusChip
          tone={
            isWorking
              ? 'info'
              : polled.status === 'failed'
                ? 'danger'
                : 'success'
          }
        >
          {polled.status.replace(/_/g, ' ')}
        </StatusChip>
      </div>
      <div className="text-muted mt-1.5 flex items-center justify-between gap-2">
        <span>
          Step {polled.currentStep}/{polled.totalSteps}
          {polled.ideasCount > 0 ? ` · ${polled.ideasCount} ideas` : ''}
        </span>
        <Link
          href={`/runs/${runId}`}
          className="text-brand hover:underline inline-flex items-center gap-1 font-medium"
        >
          Open Run <ExternalLink className="h-3 w-3" />
        </Link>
      </div>
      {polled.error ? (
        <p className="text-danger mt-1.5">{polled.error}</p>
      ) : null}
    </div>
  )
}

function IdeaShortlistCard({
  output
}: {
  output: {
    ideas?: Array<{
      id: string
      title: string
      hook?: string
      status: string
      score?: number | null
      formatFit?: string[] | null
    }>
  }
}) {
  const ideas = output.ideas ?? []
  if (ideas.length === 0) return null

  return (
    <div className="border-border bg-surface-subtle mt-2 space-y-2 rounded-xl border p-3 text-xs">
      <div className="flex items-center justify-between">
        <span className="inline-flex items-center gap-1.5 font-medium">
          <Lightbulb className="text-brand h-3.5 w-3.5" />
          {ideas.length} {ideas.length === 1 ? 'Idea' : 'Ideas'}
        </span>
        <Link
          href="/ideas"
          className="text-brand hover:underline inline-flex items-center gap-1 font-medium"
        >
          View All <ExternalLink className="h-3 w-3" />
        </Link>
      </div>
      <div className="space-y-1.5">
        {ideas.slice(0, 5).map(idea => (
          <div
            key={idea.id}
            className="border-border bg-surface rounded-lg border px-2.5 py-2"
          >
            <div className="flex items-start justify-between gap-2">
              <span className="font-medium leading-snug">{idea.title}</span>
              <span className="text-muted shrink-0 capitalize">
                {idea.status}
              </span>
            </div>
            {idea.hook ? (
              <p className="text-muted mt-1 line-clamp-2">{idea.hook}</p>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  )
}

function DraftingProgressCard({
  accountId,
  output,
  onCompleted
}: {
  accountId: string
  output: Record<string, unknown>
  onCompleted?: () => void
}) {
  const queuedIds = useMemo(
    () =>
      Array.isArray(output.queuedIds)
        ? output.queuedIds.filter((id): id is string => typeof id === 'string')
        : [],
    [output.queuedIds]
  )
  const [statuses, setStatuses] = useState<
    Array<{ id: string; status: string; postsCount?: number }>
  >([])

  const stillActive =
    queuedIds.length > 0 &&
    (statuses.length === 0 ||
      statuses.some(s => s.status === 'approved' || s.status === 'drafting'))

  useEffect(() => {
    if (!stillActive) return
    let active = true
    const poll = async () => {
      try {
        const res = await fetch(
          `/api/agent/jobs/status?accountId=${encodeURIComponent(accountId)}&ideaIds=${encodeURIComponent(queuedIds.join(','))}`
        )
        if (!res.ok) return
        const data = (await res.json()) as {
          ideas?: Array<{ id: string; status: string; postsCount?: number }> | null
        }
        if (!active || !Array.isArray(data.ideas)) return
        setStatuses(data.ideas)
        const done = data.ideas.every(
          s => s.status !== 'approved' && s.status !== 'drafting'
        )
        if (done) onCompleted?.()
      } catch {
        // Retry next interval
      }
    }
    void poll()
    const timer = setInterval(poll, 4000)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [accountId, stillActive, queuedIds, onCompleted])

  if (queuedIds.length === 0) return null

  const draftedCount = statuses.filter(s => s.status === 'drafted').length

  return (
    <div className="border-border bg-surface-subtle mt-2 rounded-xl border p-3 text-xs">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5 font-medium">
          {stillActive ? (
            <Loader2 className="text-brand h-3.5 w-3.5 animate-spin" />
          ) : (
            <CheckCircle2 className="text-success h-3.5 w-3.5" />
          )}
          <span>
            {stillActive
              ? `Drafting ${queuedIds.length} ${queuedIds.length === 1 ? 'idea' : 'ideas'}...`
              : `Drafting complete (${draftedCount}/${queuedIds.length})`}
          </span>
        </div>
        <Link
          href="/posts"
          className="text-brand hover:underline inline-flex items-center gap-1 font-medium"
        >
          Posts <ExternalLink className="h-3 w-3" />
        </Link>
      </div>
    </div>
  )
}

function PostPreviewCard({ output }: { output: Record<string, unknown> }) {
  const post =
    (output.post as Record<string, unknown> | undefined) ?? output
  const draftId = String(post.id ?? output.draftId ?? '')
  if (!draftId) return null

  const platform = String(post.platform ?? '')
  const status = String(post.status ?? '')
  const hook = typeof post.hook === 'string' ? post.hook : ''
  const charCount =
    typeof post.charCount === 'number' ? post.charCount : null
  const findings = Array.isArray(post.lintFindings)
    ? (post.lintFindings as Array<{ passed: boolean; severity: string }>)
    : []
  const errors = findings.filter(f => !f.passed && f.severity === 'error').length

  return (
    <div className="border-border bg-surface-subtle mt-2 rounded-xl border p-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 font-medium">
          <FileText className="text-brand h-3.5 w-3.5" />
          <span className="capitalize">{platform || 'Post'}</span> Draft
          {charCount !== null ? (
            <span className="text-muted">({charCount} chars)</span>
          ) : null}
        </span>
        <div className="flex items-center gap-1.5">
          {errors > 0 ? (
            <StatusChip tone="danger">{errors} lint error</StatusChip>
          ) : findings.length > 0 ? (
            <StatusChip tone="success">Lint passed</StatusChip>
          ) : null}
          {status ? (
            <StatusChip tone="neutral">{status.replace(/_/g, ' ')}</StatusChip>
          ) : null}
        </div>
      </div>
      {hook ? (
        <p className="text-foreground mt-2 line-clamp-3 leading-relaxed">
          {hook}
        </p>
      ) : null}
      <div className="mt-2 flex justify-end">
        <Link
          href={`/posts/${draftId}`}
          className="text-brand hover:underline inline-flex items-center gap-1 font-medium"
        >
          Open Post <ExternalLink className="h-3 w-3" />
        </Link>
      </div>
    </div>
  )
}

function summarizeApprovalArgs(
  toolName: string,
  input: unknown
): Array<{ label: string; value: string }> {
  const args = (input ?? {}) as Record<string, unknown>
  const rows: Array<{ label: string; value: string }> = []

  if (typeof args.draftId === 'string') {
    rows.push({ label: 'Post ID', value: args.draftId.slice(0, 8) + '...' })
  }
  if (typeof args.goalId === 'string') {
    rows.push({ label: 'Goal ID', value: args.goalId.slice(0, 8) + '...' })
  }
  if (typeof args.publicationId === 'string') {
    rows.push({
      label: 'Publication',
      value: args.publicationId.slice(0, 8) + '...'
    })
  }
  if (typeof args.mode === 'string') {
    rows.push({
      label: 'Mode',
      value: args.mode === 'now' ? 'Publish immediately' : 'Schedule'
    })
  }
  if (typeof args.at === 'string') {
    rows.push({ label: 'Scheduled for', value: args.at })
  }
  if (Array.isArray(args.ideaIds)) {
    rows.push({ label: 'Ideas', value: `${args.ideaIds.length} selected` })
  }
  if (Array.isArray(args.formats) && args.formats.length > 0) {
    rows.push({ label: 'Formats', value: args.formats.join(', ') })
  }
  if (args.alsoFromPlatform === true) {
    rows.push({ label: 'Also delete live', value: 'Yes (social platform)' })
  }
  if (rows.length === 0) {
    rows.push({ label: 'Action', value: TOOL_LABELS[toolName] ?? toolName })
  }
  return rows
}

function CriticalApprovalCard({
  part,
  toolName,
  onRespond
}: {
  part: AgentToolUIPart
  toolName: string
  onRespond: (approvalId: string, approved: boolean, reason?: string) => void
}) {
  const label = TOOL_LABELS[toolName] ?? toolName
  const summaryRows = summarizeApprovalArgs(toolName, part.input)

  if (part.state === 'approval-requested') {
    const approvalId = part.approval.id
    return (
      <div className="border-warning/50 bg-warning/5 mt-2 rounded-xl border p-3 text-xs">
        <div className="flex items-center gap-2 font-semibold">
          <ShieldAlert className="text-warning h-4 w-4 shrink-0" />
          <span>Confirmation Required: {label}</span>
        </div>
        <dl className="mt-2 space-y-1">
          {summaryRows.map(row => (
            <div key={row.label} className="flex justify-between gap-2">
              <dt className="text-muted">{row.label}</dt>
              <dd className="text-foreground font-mono">{row.value}</dd>
            </div>
          ))}
        </dl>
        <p className="text-muted mt-2">
          Expires after 15 minutes. No irreversible action runs until you
          confirm.
        </p>
        <div className="mt-3 flex items-center gap-2">
          <Button
            size="sm"
            variant="primary"
            onClick={() => onRespond(approvalId, true)}
          >
            <Check className="h-3.5 w-3.5" />
            Confirm
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => onRespond(approvalId, false, 'Declined by user')}
          >
            Cancel
          </Button>
        </div>
      </div>
    )
  }

  if (part.state === 'approval-responded') {
    return (
      <div className="border-border bg-surface-subtle mt-2 flex items-center gap-2 rounded-xl border px-3 py-2 text-xs">
        <Loader2 className="text-brand h-3.5 w-3.5 animate-spin" />
        <span>
          {part.approval.approved
            ? `Executing confirmed ${label}...`
            : `Recording cancellation for ${label}...`}
        </span>
      </div>
    )
  }

  if (part.state === 'output-denied') {
    return (
      <div className="border-border bg-surface-subtle text-muted mt-2 flex items-center gap-2 rounded-xl border px-3 py-2 text-xs">
        <XCircle className="h-3.5 w-3.5" />
        <span>Cancelled: {label}</span>
      </div>
    )
  }

  return null
}

export function CopilotToolPart({
  part,
  accountId,
  onRespondApproval,
  onDataMutated
}: {
  part: AgentToolUIPart
  accountId: string
  onRespondApproval: (
    approvalId: string,
    approved: boolean,
    reason?: string
  ) => void
  onDataMutated?: () => void
}) {
  const toolName = getToolName(part)
  const label = TOOL_LABELS[toolName] ?? toolName

  if (
    part.state === 'approval-requested' ||
    part.state === 'approval-responded' ||
    part.state === 'output-denied'
  ) {
    return (
      <CriticalApprovalCard
        part={part}
        toolName={toolName}
        onRespond={onRespondApproval}
      />
    )
  }

  if (part.state === 'input-streaming' || part.state === 'input-available') {
    return (
      <div className="text-muted mt-1.5 flex items-center gap-1.5 text-xs">
        <Loader2 className="h-3 w-3 animate-spin" />
        <span>
          {CRITICAL_TOOL_NAMES.has(toolName)
            ? `Preparing ${label}...`
            : `${label}...`}
        </span>
      </div>
    )
  }

  if (part.state === 'output-error') {
    return (
      <div className="border-danger/40 bg-danger/5 text-danger mt-2 flex items-center gap-2 rounded-lg border px-2.5 py-2 text-xs">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
        <span>{part.errorText}</span>
      </div>
    )
  }

  const output = (part.output ?? {}) as Record<string, unknown>
  if (output.ok === false) {
    return (
      <div className="border-danger/40 bg-danger/5 text-danger mt-2 flex items-center gap-2 rounded-lg border px-2.5 py-2 text-xs">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
        <span>{String(output.error ?? `${label} failed`)}</span>
      </div>
    )
  }

  if (toolName === 'startIdeationRun' || toolName === 'getRunStatus') {
    return (
      <RunProgressCard
        accountId={accountId}
        initialOutput={output}
        onCompleted={onDataMutated}
      />
    )
  }

  if (toolName === 'listIdeas') {
    return (
      <IdeaShortlistCard
        output={output as Parameters<typeof IdeaShortlistCard>[0]['output']}
      />
    )
  }

  if (toolName === 'startDrafting') {
    return (
      <DraftingProgressCard
        accountId={accountId}
        output={output}
        onCompleted={onDataMutated}
      />
    )
  }

  if (
    toolName === 'getPostDetail' ||
    toolName === 'regeneratePost' ||
    toolName === 'addPlatformVersion' ||
    toolName === 'updatePostText'
  ) {
    return <PostPreviewCard output={output} />
  }

  return (
    <div className="text-muted mt-1.5 flex items-center gap-1.5 text-xs">
      {toolName === 'loadSkill' ? (
        <Sparkles className="text-brand h-3 w-3" />
      ) : (
        <Wrench className="h-3 w-3" />
      )}
      <span>{label}</span>
    </div>
  )
}
