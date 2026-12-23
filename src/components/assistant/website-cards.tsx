'use client'

import { ASSISTANT_NAME } from '@/lib/assistant/name'
import { assistantWebsitePreview } from '@/app/(app)/assistant-actions'
import { Button } from '@/components/button'
import { getToolName } from 'ai'
import {
  AlertCircle,
  CircleSlash,
  EyeOff,
  Globe,
  Loader2,
  Settings2,
  type LucideIcon
} from 'lucide-react'
import { useEffect, useState } from 'react'
import {
  Callout,
  Card,
  Line,
  record,
  strings,
  text,
  type ToolCardProps
} from './tool-line'

type Preview = Extract<
  Awaited<ReturnType<typeof assistantWebsitePreview>>,
  { success: true }
>

/** The website tools that ask on this card; removing one has its own. */
export const WEBSITE_CHANGE_TOOLS = [
  'addKnowledgeSource',
  'updateKnowledgeSource',
  'excludeKnowledgePage'
] as const
type WebsiteChangeTool = (typeof WEBSITE_CHANGE_TOOLS)[number]

export const isWebsiteChangeTool = (name: string): name is WebsiteChangeTool =>
  (WEBSITE_CHANGE_TOOLS as readonly string[]).includes(name)

const WORDS: Record<
  WebsiteChangeTool,
  { icon: LucideIcon; label: string; button: string; running: string; kept: string }
> = {
  addKnowledgeSource: {
    icon: Globe,
    label: 'Approve adding a website',
    button: 'Add it',
    running: 'Adding the website…',
    kept: 'The website was not added'
  },
  updateKnowledgeSource: {
    icon: Settings2,
    label: 'Approve changing how a website is read',
    button: 'Change it',
    running: 'Changing how the website is read…',
    kept: 'The website was left as it is'
  },
  excludeKnowledgePage: {
    icon: EyeOff,
    label: 'Approve leaving out a page',
    button: 'Leave it out',
    running: 'Leaving the page out…',
    kept: 'The page was kept'
  }
}

/** The changes an updateKnowledgeSource call asks for, in words. */
function settingChanges(input: Record<string, unknown>): string[] {
  const lines: string[] = []
  const only = strings(input.includePaths)
  const never = strings(input.excludePaths)
  if (Array.isArray(input.includePaths))
    lines.push(only.length ? `Read only: ${only.join(', ')}` : 'Read every section')
  if (never.length) lines.push(`Never read: ${never.join(', ')}`)
  if (typeof input.refreshDays === 'number')
    lines.push(
      input.refreshDays === 0
        ? 'Read again only when you ask'
        : `Read again every ${input.refreshDays} ${input.refreshDays === 1 ? 'day' : 'days'}`
    )
  if (typeof input.maxPages === 'number')
    lines.push(`Read at most ${input.maxPages} pages`)
  if (typeof input.paused === 'boolean')
    lines.push(input.paused ? 'Pause reading it' : 'Start reading it again')
  return lines
}

/**
 * Adding a website, changing how one is read, or leaving out a page runs
 * only after the user approves it here. What the card names comes from the
 * server (the website, the page), not from anything Kavi wrote.
 */
export function WebsiteApprovalCard({
  part,
  identityId,
  isNewest,
  busy,
  onRespond
}: ToolCardProps) {
  const name = getToolName(part)
  const tool: WebsiteChangeTool = isWebsiteChangeTool(name)
    ? name
    : 'addKnowledgeSource'
  const input = record(part.input)
  const asking = part.state === 'approval-requested'
  const canRespond = isNewest && !busy
  const words = WORDS[tool]
  const [preview, setPreview] = useState<Preview>()
  const [problem, setProblem] = useState<string>()
  const key = JSON.stringify(input)

  useEffect(() => {
    if (!asking || !isNewest) return
    const ask = JSON.parse(key) as Record<string, unknown>
    let live = true
    assistantWebsitePreview(
      identityId,
      tool === 'addKnowledgeSource'
        ? { tool, url: text(ask.url), isOwn: ask.isOwn === true }
        : tool === 'updateKnowledgeSource'
          ? { tool, sourceId: text(ask.sourceId) }
          : { tool, documentId: text(ask.documentId) }
    )
      .then(res => {
        if (!live) return
        if (res.success) setPreview(res)
        else setProblem(res.error)
      })
      .catch(() => live && setProblem('The website could not be loaded.'))
    return () => {
      live = false
    }
  }, [asking, isNewest, identityId, tool, key])

  if (part.state === 'approval-responded')
    return part.approval.approved ? (
      <Line icon={Loader2} spin>
        {words.running}
      </Line>
    ) : (
      <Line icon={CircleSlash}>{words.kept}</Line>
    )
  if (part.state === 'output-denied')
    return <Line icon={CircleSlash}>{words.kept}</Line>
  if (!asking) return null
  if (!isNewest)
    return <Line icon={CircleSlash}>Not answered: nothing was changed.</Line>
  if (problem)
    return (
      <Line icon={AlertCircle} tone="error">
        {problem}
      </Line>
    )
  if (!preview)
    return (
      <Line icon={Loader2} spin>
        Loading the website…
      </Line>
    )

  const approvalId = part.approval.id
  const changes = tool === 'updateKnowledgeSource' ? settingChanges(input) : []
  const title =
    tool === 'addKnowledgeSource'
      ? 'Add this website?'
      : tool === 'updateKnowledgeSource'
        ? `Change how “${'label' in preview ? preview.label : 'this website'}” is read?`
        : 'Leave out this page?'
  const where =
    'url' in preview && preview.url
      ? preview.url
      : 'title' in preview
        ? preview.title
        : null

  return (
    <Card
      label={words.label}
      icon={words.icon}
      title={title}
      subtitle={where ? <span className="block truncate">{where}</span> : undefined}
      footer={
        <>
          <Button
            type="button"
            size="sm"
            disabled={!canRespond || (tool === 'updateKnowledgeSource' && changes.length === 0)}
            onClick={() => onRespond(approvalId, true)}
          >
            <words.icon aria-hidden className="h-3.5 w-3.5" />
            {words.button}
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
      {tool === 'addKnowledgeSource' && (
        <>
          <p className="text-muted leading-relaxed">
            {input.isOwn === true
              ? 'As your own company website. '
              : 'As a website by someone else. '}
            {ASSISTANT_NAME} reads its pages over the next few minutes and uses them to
            answer and to write.
          </p>
          {'already' in preview && preview.already && (
            <Callout tone="warning" icon={AlertCircle} className="mt-2">
              It is already in the knowledge base as “{preview.already}”.
            </Callout>
          )}
        </>
      )}
      {tool === 'updateKnowledgeSource' &&
        (changes.length > 0 ? (
          <ul className="text-foreground list-disc space-y-0.5 pl-4">
            {changes.map(change => (
              <li key={change}>{change}</li>
            ))}
          </ul>
        ) : (
          <p className="text-muted">There is no change to make.</p>
        ))}
      {tool === 'excludeKnowledgePage' && (
        <p className="text-muted leading-relaxed">
          {'title' in preview && preview.title ? `“${preview.title}” ` : 'This page '}
          is no longer read or searched. You can put it back on the Websites
          page.
        </p>
      )}
    </Card>
  )
}
