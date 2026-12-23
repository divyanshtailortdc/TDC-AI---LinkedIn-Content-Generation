'use client'

import { listWebsites } from '@/app/(app)/identity/knowledge/website-actions'
import { Button } from '@/components/button'
import { StatusChip } from '@/components/ui/status-chip'
import { cn } from '@/lib/cn'
import {
  ASSISTANT_SKILL_TITLES,
  changesPageData,
  isAssistantSkillId,
  isChangingTool,
  isSkillRefusal,
  toolSpec,
  type AssistantToolName
} from '@/lib/assistant/tool-registry'
import { WEBSITE_KNOWLEDGE_PATH } from '@/lib/knowledge-path'
import { getToolName } from 'ai'
import {
  AlertCircle,
  ArrowUpRight,
  Check,
  CheckCheck,
  FileSearch,
  FileText,
  Globe,
  Hourglass,
  Lightbulb,
  ListChecks,
  Loader2,
  PenLine,
  Play,
  RefreshCw,
  Search,
  Send,
  Settings2,
  Sparkles,
  Target,
  Trash2,
  type LucideIcon
} from 'lucide-react'
import Link from 'next/link'
import { useEffect, useState } from 'react'
import {
  PostsApprovalCard,
  PublishPostsCard,
  RewriteApprovalCard
} from './approval-cards'
import { DraftProgressCard } from './draft-progress-card'
import { NoIdeasCard, PickIdeasCard } from './pick-ideas-card'
import { RevisionProgressCard } from './revision-progress-card'
import { RunSetupCard } from './run-setup-card'
import {
  Callout,
  Card,
  LINK_CLASS,
  Line,
  LineDetails,
  record,
  strings,
  text,
  toolError,
  type Part,
  type ToolCardProps
} from './tool-line'
import { isWebsiteChangeTool, WebsiteApprovalCard } from './website-cards'

type Hit = { title?: string; url?: string | null }

/** Whether a finished tool call changed something the page may show. */
export function changedData(part: Part): boolean {
  return (
    changesPageData(getToolName(part)) &&
    part.state === 'output-available' &&
    !toolError(part)
  )
}

/** Each tool's icon; its words are in the tool registry. */
const ICONS: Record<AssistantToolName, LucideIcon> = {
  searchKnowledge: Search,
  getKnowledgeDocument: FileText,
  listKnowledgeSources: Globe,
  addKnowledgeSource: Globe,
  refreshKnowledgeSource: RefreshCw,
  updateKnowledgeSource: Settings2,
  excludeKnowledgePage: FileText,
  removeKnowledgeSource: Trash2,
  loadSkill: ListChecks,
  listGoals: Target,
  listSkills: Sparkles,
  listIdeas: Lightbulb,
  listPosts: FileText,
  getPost: FileText,
  startIdeaRun: Play,
  ideasFromFile: FileSearch,
  pickIdeas: Lightbulb,
  writePosts: PenLine,
  waitForPosts: Hourglass,
  revisePost: PenLine,
  waitForRevisions: Hourglass,
  approvePosts: CheckCheck,
  publishPosts: Send
}

/**
 * One tool call in an answer: a line saying what was looked up or done, or
 * a card that asks the user (pick ideas, approve a post, publish it, remove
 * a website) or follows background work (the run, the writing).
 */
export function AssistantToolPart(props: ToolCardProps) {
  const { part, isNewest, busy, onRespond } = props
  const canRespond = isNewest && !busy
  const name = getToolName(part)
  // Called before its skill was loaded: nothing was done, and Kavi loads the
  // skill and calls it again, so there is nothing to show.
  if (part.state === 'output-available' && isSkillRefusal(part.output))
    return null
  if (name === 'pickIdeas') return <PickIdeasCard {...props} />
  if (name === 'waitForPosts') return <DraftProgressCard {...props} />
  if (name === 'waitForRevisions') return <RevisionProgressCard {...props} />
  if (name === 'approvePosts') return <PostsApprovalCard {...props} />
  if (name === 'publishPosts') return <PublishPostsCard {...props} />
  // Asking the user, or just answered: the tool's own approval card.
  if (
    part.state === 'approval-requested' ||
    part.state === 'approval-responded' ||
    part.state === 'output-denied'
  ) {
    if (name === 'startIdeaRun' || name === 'ideasFromFile')
      return <RunSetupCard {...props} />
    if (name === 'revisePost') return <RewriteApprovalCard {...props} />
    if (isWebsiteChangeTool(name)) return <WebsiteApprovalCard {...props} />
  }

  const label = toolSpec(name)?.label ?? { running: 'Working', done: 'Done' }
  const icon = ICONS[name as AssistantToolName] ?? Check
  const input = record(part.input)
  const output = part.state === 'output-available' ? record(part.output) : {}
  const error = toolError(part)

  if (name === 'removeKnowledgeSource')
    return (
      <RemovalCard
        part={part}
        sourceId={text(input.sourceId)}
        error={error}
        canRespond={canRespond}
        onRespond={onRespond}
      />
    )

  const running =
    part.state === 'input-streaming' || part.state === 'input-available'
  if (running)
    return (
      <Line icon={Loader2} spin>
        {label.running}
        {name === 'searchKnowledge' && text(input.query)
          ? ` for “${text(input.query)}”`
          : ''}
        …
      </Line>
    )
  if (error)
    return (
      <Line icon={AlertCircle} tone="error">
        {label.running} failed: {error}
      </Line>
    )

  if (name === 'searchKnowledge') {
    const hits = Array.isArray(output.hits) ? (output.hits as Hit[]) : []
    const pages = uniquePages(hits)
    return (
      <LineDetails
        icon={Search}
        summary={
          <>
            Searched for “{text(input.query)}” ·{' '}
            {pages.length === 0
              ? 'nothing found'
              : `${pages.length} ${pages.length === 1 ? 'page' : 'pages'}`}
          </>
        }
      >
        {pages.length > 0 && (
          <ul className="space-y-1">
            {pages.map(page => (
              <li key={page.url ?? page.title} className="truncate">
                {page.url ? (
                  <a
                    href={page.url}
                    target="_blank"
                    rel="noopener noreferrer nofollow"
                    className="text-brand-strong hover:underline"
                  >
                    {page.title || page.url}
                  </a>
                ) : (
                  <span className="text-foreground">{page.title}</span>
                )}
              </li>
            ))}
          </ul>
        )}
      </LineDetails>
    )
  }

  if (name === 'listGoals') {
    const goals = Array.isArray(output.goals) ? output.goals.map(record) : []
    const active = goals.filter(g => g.active === true).length
    return (
      <LineDetails
        icon={icon}
        summary={
          <>
            {label.done}
            {goals.length > 0
              ? ` · ${active} active${goals.length > active ? `, ${goals.length - active} paused` : ''}`
              : ' · none set yet'}
          </>
        }
      >
        {goals.length > 0 && (
          <ul className="space-y-1.5">
            {goals.map(goal => (
              <li
                key={text(goal.goalId) || text(goal.title)}
                className="flex min-w-0 items-center gap-2"
              >
                <span className="text-foreground min-w-0 flex-1 truncate">
                  {text(goal.title)}
                </span>
                <StatusChip
                  tone={goal.active === true ? 'success' : 'neutral'}
                  size="xs"
                >
                  {goal.active === true ? 'Active' : 'Paused'}
                </StatusChip>
              </li>
            ))}
          </ul>
        )}
      </LineDetails>
    )
  }

  if (name === 'getKnowledgeDocument') {
    const outline = record(output.outline)
    return (
      <Line icon={icon}>
        Read {text(outline.title) ? `“${text(outline.title)}”` : 'a page'}
      </Line>
    )
  }

  if (name === 'loadSkill') {
    const skill = input.skill
    return (
      <Line icon={icon}>
        {label.done}:{' '}
        {isAssistantSkillId(skill) ? ASSISTANT_SKILL_TITLES[skill] : text(skill)}
      </Line>
    )
  }

  if (name === 'startIdeaRun')
    return (
      <Line icon={icon} tone="done">
        Started an idea run
        {strings(output.goalIds).length > 0
          ? ` for ${strings(output.goalIds).length} ${strings(output.goalIds).length === 1 ? 'goal' : 'goals'}`
          : ''}
        .{' '}
        <Link
          href={`/runs/${text(output.runId)}`}
          className={cn(LINK_CLASS, 'inline-flex items-center gap-0.5')}
        >
          Watch it
          <ArrowUpRight aria-hidden className="h-3 w-3" />
        </Link>
      </Line>
    )

  if (name === 'ideasFromFile') {
    if (text(output.noIdeas))
      return <NoIdeasCard reason={text(output.noIdeas)} knowledge={false} />
    const ideas = Array.isArray(output.ideas) ? output.ideas.map(record) : []
    const files = [...new Set(ideas.flatMap(i => strings(i.files)))]
    return (
      <Line icon={icon} tone="done">
        Found {ideas.length} {ideas.length === 1 ? 'idea' : 'ideas'}
        {files.length > 0 ? ` in ${files.join(', ')}` : ' in the file'}.{' '}
        <Link href="/ideas" className={LINK_CLASS}>
          See {ideas.length === 1 ? 'it' : 'them'} in Ideas
        </Link>
      </Line>
    )
  }

  if (name === 'writePosts') {
    const n = strings(output.writing).length
    return (
      <Line icon={icon} tone="done">
        Writing {n} {n === 1 ? 'idea' : 'ideas'} into posts
        {text(output.note) ? `. ${text(output.note)}` : ''}
      </Line>
    )
  }

  if (name === 'revisePost')
    return (
      <LineDetails
        icon={icon}
        summary={
          <>
            Rewriting{' '}
            <Link href={`/posts/${text(input.postId)}`} className={LINK_CLASS}>
              the post
            </Link>{' '}
            in the background
          </>
        }
      >
        {text(output.instruction) && (
          <p className="text-muted leading-relaxed">
            What changes: {text(output.instruction)}
          </p>
        )}
      </LineDetails>
    )

  if (name === 'excludeKnowledgePage')
    return (
      <Line icon={icon} tone="done">
        Left the page out.{' '}
        <Link href={WEBSITE_KNOWLEDGE_PATH} className={LINK_CLASS}>
          See websites
        </Link>
      </Line>
    )

  if (name === 'addKnowledgeSource')
    return (
      <Line icon={icon} tone="done">
        Added {text(output.url) || text(input.url)}. Its pages appear over the
        next few minutes.{' '}
        <Link href={WEBSITE_KNOWLEDGE_PATH} className={LINK_CLASS}>
          See websites
        </Link>
      </Line>
    )

  return (
    <Line icon={icon} tone={isChangingTool(name) ? 'done' : undefined}>
      {label.done}
    </Line>
  )
}

function uniquePages(hits: Hit[]) {
  const seen = new Set<string>()
  return hits.filter(hit => {
    const key = hit.url ?? hit.title ?? ''
    if (!key || seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/**
 * Removing a website runs only after the user approves it here. The card
 * names the website from the server's own list, not from anything the model
 * wrote, so it shows what will really be removed.
 */
function RemovalCard({
  part,
  sourceId,
  error,
  canRespond,
  onRespond
}: {
  part: Part
  sourceId: string
  error: string | null
  canRespond: boolean
  onRespond: (approvalId: string, approved: boolean) => void
}) {
  const [site, setSite] = useState<{ label: string; url: string | null }>()
  const [lookedUp, setLookedUp] = useState(false)
  const asking = part.state === 'approval-requested'

  useEffect(() => {
    if (!asking || !sourceId) return
    let live = true
    listWebsites()
      .then(result => {
        if (!live) return
        const found = result.success
          ? result.sources.find(s => s.id === sourceId)
          : undefined
        if (found) setSite({ label: found.label, url: found.url })
        setLookedUp(true)
      })
      .catch(() => live && setLookedUp(true))
    return () => {
      live = false
    }
  }, [asking, sourceId])

  const name = site ? site.label : 'this website'

  if (asking) {
    const approvalId = part.approval.id
    if (!canRespond)
      return <Line icon={Check}>Not answered: the website was kept.</Line>
    return (
      <Card
        label="Approve removing a website"
        icon={Trash2}
        tone="danger"
        title={`Remove ${site ? `“${site.label}”` : 'this website'}?`}
        subtitle={
          site?.url ? (
            <span className="block truncate">{site.url}</span>
          ) : undefined
        }
        footer={
          <>
            <Button
              type="button"
              size="sm"
              disabled={!lookedUp || !site}
              onClick={() => onRespond(approvalId, true)}
              className="bg-rose-600 text-white hover:bg-rose-700"
            >
              <Trash2 aria-hidden className="h-3.5 w-3.5" />
              Remove
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => onRespond(approvalId, false)}
            >
              Keep it
            </Button>
          </>
        }
      >
        <p className="text-muted leading-relaxed">
          Every page read from it leaves the knowledge base. You can add it
          again later.
        </p>
        {lookedUp && !site && (
          <Callout tone="danger" icon={AlertCircle} className="mt-2">
            This website is not in this identity&apos;s knowledge base.
          </Callout>
        )}
      </Card>
    )
  }
  if (part.state === 'approval-responded')
    return (
      <Line
        icon={part.approval.approved ? Loader2 : Check}
        spin={part.approval.approved}
      >
        {part.approval.approved ? 'Removing…' : 'Kept the website'}
      </Line>
    )
  if (part.state === 'output-denied')
    return <Line icon={Check}>Kept the website</Line>
  if (error)
    return (
      <Line icon={AlertCircle} tone="error">
        Removing failed: {error}
      </Line>
    )
  if (part.state === 'output-available')
    return (
      <Line icon={Trash2} tone="done">
        Removed {name === 'this website' ? 'the website' : `“${name}”`}
      </Line>
    )
  return (
    <Line icon={Loader2} spin>
      Preparing to remove a website…
    </Line>
  )
}
