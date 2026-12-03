'use client'

import { Button } from '@/components/button'
import { FIELD_CLASS } from '@/components/ui/field'
import {
  checkReferenceLink,
  checkSourceSite,
  REFERENCE_LINKS_MAX,
  SOURCE_SITES_MAX
} from '@/lib/blogs/author-sources'
import { normalizeUrlForCompare } from '@/lib/urls'
import { cn } from '@/lib/cn'
import { Globe, Link2, Plus, X } from 'lucide-react'
import { useState } from 'react'

/**
 * The author's sources for a blog, entered one at a time: reference links
 * (pages to read and cite) or websites research searches first. Enter or
 * Add takes what was typed; several pasted at once (one per line, or spaced)
 * are each taken. Each entry is checked with the server's rules as it is
 * added, and a problem is said under the field.
 */
export function SourceListInput({
  id,
  kind,
  value,
  onChange,
  disabled = false,
  describedBy
}: {
  id: string
  kind: 'link' | 'site'
  value: string[]
  onChange: (next: string[]) => void
  disabled?: boolean
  /** The id of the note that explains the field. */
  describedBy?: string
}) {
  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string | null>(null)
  const max = kind === 'link' ? REFERENCE_LINKS_MAX : SOURCE_SITES_MAX
  const full = value.length >= max
  const errorId = `${id}-error`

  const add = (raw: string) => {
    // A link can hold a comma; a website cannot.
    const entries = raw.split(kind === 'link' ? /\s+/ : /[\s,]+/).filter(Boolean)
    if (entries.length === 0) return
    const next = [...value]
    const keys = new Set(next.map(normalizeUrlForCompare))
    let problem: string | null = null
    const rejected: string[] = []
    for (const entry of entries) {
      if (next.length >= max) {
        problem ??= `You can add up to ${max} ${kind === 'link' ? 'links' : 'websites'}.`
        rejected.push(entry)
        continue
      }
      const checked = kind === 'link' ? checkReferenceLink(entry) : checkSourceSite(entry)
      if (!checked.ok) {
        problem ??= checked.error
        rejected.push(entry)
        continue
      }
      const kept = 'url' in checked ? checked.url : checked.site
      const key = normalizeUrlForCompare(kept)
      if (keys.has(key)) continue
      keys.add(key)
      next.push(kept)
    }
    setError(problem)
    setDraft(rejected.join(' '))
    if (next.length !== value.length) onChange(next)
  }

  const Icon = kind === 'link' ? Link2 : Globe
  return (
    <div className="space-y-2">
      {value.length > 0 &&
        (kind === 'link' ? (
          <ul className="space-y-1.5">
            {value.map(link => (
              <li
                key={link}
                className="border-border bg-surface-hover/60 flex items-start gap-2 rounded-lg border px-2.5 py-1.5"
              >
                <Link2 aria-hidden className="text-muted mt-0.5 h-3.5 w-3.5 shrink-0" />
                <a
                  href={link}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-foreground hover:text-brand-strong min-w-0 flex-1 text-xs leading-5 [overflow-wrap:anywhere] underline-offset-2 hover:underline"
                >
                  <span className="font-medium">{hostOf(link)}</span>
                  <span className="text-muted">{restOf(link)}</span>
                </a>
                <button
                  type="button"
                  aria-label={`Remove ${link}`}
                  disabled={disabled}
                  onClick={() => onChange(value.filter(l => l !== link))}
                  className="text-muted hover:text-foreground mt-0.5 shrink-0 cursor-pointer rounded-sm"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {value.map(site => (
              <span
                key={site}
                className="border-border bg-surface-hover text-foreground inline-flex max-w-full items-center gap-1 rounded-md border px-2 py-0.5 text-xs leading-5"
              >
                <Globe aria-hidden className="text-muted h-3 w-3 shrink-0" />
                <span className="min-w-0 [overflow-wrap:anywhere]">{site}</span>
                <button
                  type="button"
                  aria-label={`Remove ${site}`}
                  disabled={disabled}
                  onClick={() => onChange(value.filter(s => s !== site))}
                  className="text-muted hover:text-foreground shrink-0 cursor-pointer rounded-sm"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
        ))}
      <div className="flex gap-2">
        <label className="relative min-w-0 flex-1">
          <Icon
            aria-hidden
            className="text-muted pointer-events-none absolute top-1/2 left-2.5 h-4 w-4 -translate-y-1/2"
          />
          <input
            id={id}
            type="text"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            value={draft}
            disabled={disabled || full}
            aria-invalid={error ? true : undefined}
            aria-describedby={[describedBy, error ? errorId : null].filter(Boolean).join(' ') || undefined}
            onChange={event => {
              setDraft(event.target.value)
              if (error) setError(null)
            }}
            onKeyDown={event => {
              if (event.key === 'Enter') {
                event.preventDefault()
                add(draft)
              }
            }}
            onPaste={event => {
              const text = event.clipboardData.getData('text')
              if (/\s/.test(text.trim())) {
                event.preventDefault()
                add(`${draft} ${text}`)
              }
            }}
            placeholder={
              full
                ? `${max} added`
                : kind === 'link'
                  ? 'https://example.com/report'
                  : 'e.g. statista.com'
            }
            className={cn(FIELD_CLASS, 'h-9 py-0 pl-8')}
          />
        </label>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="h-9"
          disabled={disabled || full || !draft.trim()}
          onClick={() => add(draft)}
        >
          <Plus aria-hidden className="h-4 w-4" />
          Add
        </Button>
      </div>
      {error && (
        <p id={errorId} role="alert" className="text-xs text-rose-700 dark:text-rose-400">
          {error}
        </p>
      )}
    </div>
  )
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

/** A link's path and query, shown after its host. */
function restOf(url: string): string {
  try {
    const parsed = new URL(url)
    const rest = `${parsed.pathname}${parsed.search}`
    return rest === '/' ? '' : rest
  } catch {
    return ''
  }
}
