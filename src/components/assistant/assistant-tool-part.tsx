'use client'

import { listWebsites } from '@/app/(app)/identity/knowledge/website-actions'
import { Button } from '@/components/button'
import { WEBSITE_KNOWLEDGE_PATH } from '@/lib/knowledge-path'
import { getToolName, type DynamicToolUIPart, type ToolUIPart } from 'ai'
import {
  AlertCircle,
  Check,
  FileText,
  Globe,
  Loader2,
  RefreshCw,
  Search,
  Settings2,
  Trash2,
  type LucideIcon
} from 'lucide-react'
import Link from 'next/link'
import { useEffect, useState, type ReactNode } from 'react'

type Part = ToolUIPart | DynamicToolUIPart

/** The chat's tools that change the knowledge base: the page behind the chat is refreshed after them. */
export const WRITING_TOOLS = new Set([
  'addKnowledgeSource',
  'refreshKnowledgeSource',
  'updateKnowledgeSource',
  'excludeKnowledgePage',
  'removeKnowledgeSource'
])

type Hit = { title?: string; url?: string | null }

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
const text = (value: unknown) => (typeof value === 'string' ? value : '')

/** The error a tool returned to the model ("not found", a bad address), if any. */
function toolError(part: Part): string | null {
  if (part.state === 'output-error') return part.errorText
  if (part.state !== 'output-available') return null
  return text(record(part.output).error) || null
}

/** Whether a finished tool call changed something (it ran and returned no error). */
export function changedKnowledge(part: Part): boolean {
  return (
    WRITING_TOOLS.has(getToolName(part)) &&
    part.state === 'output-available' &&
    !toolError(part)
  )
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
  }
}

/** One tool call in an answer: a line saying what was looked up or changed, and the approval for a removal. */
export function AssistantToolPart({
  part,
  canRespond,
  onRespond
}: {
  part: Part
  /** Only the newest answer's approval can still be given. */
  canRespond: boolean
  onRespond: (approvalId: string, approved: boolean) => void
}) {
  const name = getToolName(part)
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
    <Line icon={verb.icon} tone={WRITING_TOOLS.has(name) ? 'done' : undefined}>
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

function Line({
  icon: Icon,
  spin,
  tone,
  children
}: {
  icon: LucideIcon
  spin?: boolean
  tone?: 'done' | 'error'
  children: ReactNode
}) {
  return (
    <p
      className={
        tone === 'error'
          ? 'flex items-start gap-1.5 text-xs text-rose-700 dark:text-rose-300'
          : tone === 'done'
            ? 'text-foreground flex items-start gap-1.5 text-xs'
            : 'text-muted flex items-start gap-1.5 text-xs'
      }
    >
      <Icon
        aria-hidden
        className={`mt-px h-3.5 w-3.5 shrink-0 ${spin ? 'animate-spin' : ''}`}
      />
      <span className="min-w-0">{children}</span>
    </p>
  )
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
