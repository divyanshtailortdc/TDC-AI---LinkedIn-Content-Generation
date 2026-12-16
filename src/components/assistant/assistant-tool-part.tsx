'use client'

import { listWebsites } from '@/app/(app)/identity/knowledge/website-actions'
import { Button } from '@/components/button'
import { CHANGING_TOOLS, isSkillRefusal } from '@/lib/assistant/tool-names'
import { WEBSITE_KNOWLEDGE_PATH } from '@/lib/knowledge-path'
import { getToolName } from 'ai'
import {
  AlertCircle,
  Check,
  FileText,
  Globe,
  Lightbulb,
  ListChecks,
  Loader2,
  PenLine,
  Play,
  RefreshCw,
  Search,
  Settings2,
  Sparkles,
  Target,
  Trash2,
  type LucideIcon
} from 'lucide-react'
import Link from 'next/link'
import { useEffect, useState } from 'react'
import { PostApprovalCard, PublishApprovalCard } from './approval-cards'
import { DraftProgressCard } from './draft-progress-card'
import { PickIdeasCard } from './pick-ideas-card'
import {
  Line,
  record,
  strings,
  text,
  toolError,
  type Part,
  type ToolCardProps
} from './tool-line'

type Hit = { title?: string; url?: string | null }

/** Whether a finished tool call changed something (it ran and returned no error). */
export function changedData(part: Part): boolean {
  return (
    CHANGING_TOOLS.has(getToolName(part)) &&
    part.state === 'output-available' &&
    !toolError(part)
  )
}

const SKILL_TITLES: Record<string, string> = {
  'create-posts': 'Create posts',
  'publish-posts': 'Publish posts',
  'manage-websites': 'Manage websites'
}

const VERBS: Record<
  string,
  { icon: LucideIcon; running: string; done: string }
> = {
  searchKnowledge: { icon: Search, running: 'Searching', done: 'Searched' },
  getKnowledgeDocument: {
    icon: FileText,
    running: 'Reading a page',
    done: 'Read'
  },
  listKnowledgeSources: {
    icon: Globe,
    running: 'Checking your websites',
    done: 'Checked your websites'
  },
  addKnowledgeSource: {
    icon: Globe,
    running: 'Adding a website',
    done: 'Added'
  },
  refreshKnowledgeSource: {
    icon: RefreshCw,
    running: 'Asking for a new read',
    done: 'Queued a new read'
  },
  updateKnowledgeSource: {
    icon: Settings2,
    running: 'Changing how a website is read',
    done: 'Changed how a website is read'
  },
  excludeKnowledgePage: {
    icon: FileText,
    running: 'Leaving a page out',
    done: 'Left a page out'
  },
  removeKnowledgeSource: {
    icon: Trash2,
    running: 'Removing a website',
    done: 'Removed'
  },
  loadSkill: {
    icon: ListChecks,
    running: 'Planning the steps',
    done: 'Planned the steps'
  },
  listGoals: {
    icon: Target,
    running: 'Checking your goals',
    done: 'Checked your goals'
  },
  listSkills: {
    icon: Sparkles,
    running: 'Checking your skills',
    done: 'Checked your skills'
  },
  listIdeas: {
    icon: Lightbulb,
    running: 'Checking your ideas',
    done: 'Checked your ideas'
  },
  listPosts: {
    icon: FileText,
    running: 'Checking your posts',
    done: 'Checked your posts'
  },
  getPost: {
    icon: FileText,
    running: 'Reading the post',
    done: 'Read the post'
  },
  startIdeaRun: {
    icon: Play,
    running: 'Starting an idea run',
    done: 'Started an idea run'
  },
  writePosts: {
    icon: PenLine,
    running: 'Starting to write the posts',
    done: 'Writing the posts'
  },
  revisePost: {
    icon: PenLine,
    running: 'Rewriting the post',
    done: 'Rewrote the post'
  }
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
  // Called before its skill was loaded: nothing was done, and Robin loads the
  // skill and calls it again, so there is nothing to show.
  if (part.state === 'output-available' && isSkillRefusal(part.output))
    return null
  if (name === 'pickIdeas') return <PickIdeasCard {...props} />
  if (name === 'waitForPosts') return <DraftProgressCard {...props} />
  if (name === 'approvePost') return <PostApprovalCard {...props} />
  if (name === 'publishPost') return <PublishApprovalCard {...props} />

  const verb = VERBS[name] ?? {
    icon: Check,
    running: 'Working',
    done: 'Done'
  }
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
        {verb.running}
        {name === 'searchKnowledge' && text(input.query)
          ? ` for “${text(input.query)}”`
          : ''}
        …
      </Line>
    )
  if (error)
    return (
      <Line icon={AlertCircle} tone="error">
        {verb.running} failed: {error}
      </Line>
    )

  if (name === 'searchKnowledge') {
    const hits = Array.isArray(output.hits) ? (output.hits as Hit[]) : []
    const pages = uniquePages(hits)
    return (
      <details className="group">
        <summary className="text-muted hover:text-foreground flex cursor-pointer list-none items-center gap-1.5 text-xs [&::-webkit-details-marker]:hidden">
          <Search aria-hidden className="h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 truncate">
            Searched for “{text(input.query)}” ·{' '}
            {pages.length === 0
              ? 'nothing found'
              : `${pages.length} ${pages.length === 1 ? 'page' : 'pages'}`}
          </span>
        </summary>
        {pages.length > 0 && (
          <ul className="border-border mt-1.5 ml-1.5 space-y-1 border-l pl-3 text-xs">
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
                  <span>{page.title}</span>
                )}
              </li>
            ))}
          </ul>
        )}
      </details>
    )
  }

  if (name === 'getKnowledgeDocument') {
    const outline = record(output.outline)
    return (
      <Line icon={verb.icon}>
        Read {text(outline.title) ? `“${text(outline.title)}”` : 'a page'}
      </Line>
    )
  }

  if (name === 'loadSkill')
    return (
      <Line icon={verb.icon}>
        Planned the steps:{' '}
        {SKILL_TITLES[text(input.skill)] ?? text(input.skill)}
      </Line>
    )

  if (name === 'startIdeaRun')
    return (
      <Line icon={verb.icon} tone="done">
        Started an idea run.{' '}
        <Link
          href={`/runs/${text(output.runId)}`}
          className="text-brand-strong underline underline-offset-2"
        >
          Watch it
        </Link>
      </Line>
    )

  if (name === 'writePosts') {
    const n = strings(output.writing).length
    return (
      <Line icon={verb.icon} tone="done">
        Writing {n} {n === 1 ? 'idea' : 'ideas'} into posts
        {text(output.note) ? `. ${text(output.note)}` : ''}
      </Line>
    )
  }

  if (name === 'revisePost') {
    const left = strings(output.problems).length
    return (
      <Line icon={verb.icon} tone="done">
        Rewrote{' '}
        <Link
          href={`/posts/${text(input.postId)}`}
          className="text-brand-strong underline underline-offset-2"
        >
          the post
        </Link>
        {left === 0
          ? ': it passes the checks'
          : `: the checks still find ${left} ${left === 1 ? 'problem' : 'problems'}`}
      </Line>
    )
  }

  if (name === 'addKnowledgeSource')
    return (
      <Line icon={verb.icon} tone="done">
        Added {text(output.url) || text(input.url)}. Its pages appear over the
        next few minutes.{' '}
        <Link
          href={WEBSITE_KNOWLEDGE_PATH}
          className="text-brand-strong underline underline-offset-2"
        >
          See websites
        </Link>
      </Line>
    )

  return (
    <Line icon={verb.icon} tone={CHANGING_TOOLS.has(name) ? 'done' : undefined}>
      {verb.done}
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
    return (
      <div
        role="group"
        aria-label="Approve removing a website"
        className="border-border bg-background rounded-xl border p-3 text-xs"
      >
        <p className="text-foreground font-medium">
          Remove {site ? `“${site.label}”` : 'this website'}?
        </p>
        {site?.url && <p className="text-muted mt-0.5 truncate">{site.url}</p>}
        <p className="text-muted mt-1">
          Every page read from it leaves the knowledge base. You can add it
          again later.
        </p>
        {lookedUp && !site && (
          <p className="mt-1 text-rose-700 dark:text-rose-300">
            This website is not in this identity&apos;s knowledge base.
          </p>
        )}
        {canRespond ? (
          <div className="mt-2.5 flex gap-2">
            <Button
              type="button"
              size="sm"
              disabled={!lookedUp || !site}
              onClick={() => onRespond(approvalId, true)}
              className="bg-rose-600 text-white hover:bg-rose-700"
            >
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
          </div>
        ) : (
          <p className="text-muted mt-1.5">
            Not answered: the website was kept.
          </p>
        )}
      </div>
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
