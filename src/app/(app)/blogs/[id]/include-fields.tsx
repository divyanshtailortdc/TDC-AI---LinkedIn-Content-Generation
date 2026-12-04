'use client'

import type { BlogInclude } from '@/lib/blogs/render'

const plural = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`

/**
 * Whether a shared link or a PDF shows the FAQ and the Sources (the
 * References list) after the article. A part the blog does not have yet is
 * either turned off here (`missing: 'disable'`, for a PDF made now) or left
 * to choose with a note (`'note'`, for a link that follows later saves).
 */
export function IncludeFields({
  legend,
  value,
  counts,
  missing,
  disabled = false,
  onChange
}: {
  legend: string
  value: BlogInclude
  /** How many FAQ answers and References the blog has. */
  counts: { faq: number; sources: number }
  missing: 'disable' | 'note'
  disabled?: boolean
  onChange: (next: BlogInclude) => void
}) {
  const parts = [
    {
      key: 'faq' as const,
      label: 'FAQ',
      detail:
        counts.faq > 0
          ? `The frequently asked questions after the article (${plural(counts.faq, 'question', 'questions')}).`
          : missing === 'note'
            ? 'The saved blog has no FAQ yet; this applies once it has one.'
            : 'This blog has no FAQ.'
    },
    {
      key: 'sources' as const,
      label: 'Sources',
      detail:
        counts.sources > 0
          ? `The References list (${plural(counts.sources, 'page', 'pages')} it cites). Links in the text stay either way.`
          : missing === 'note'
            ? 'The saved blog lists no sources yet; this applies once it does.'
            : 'This blog lists no sources.'
    }
  ]

  return (
    <fieldset className="space-y-2.5" disabled={disabled}>
      <legend className="text-foreground mb-2 text-sm font-medium">
        {legend}
      </legend>
      {parts.map(part => {
        const none = counts[part.key] === 0 && missing === 'disable'
        return (
          <label
            key={part.key}
            className={`flex items-start gap-2.5 text-sm ${none ? 'opacity-60' : ''}`}
          >
            <input
              type="checkbox"
              checked={value[part.key] && !none}
              disabled={none}
              onChange={event =>
                onChange({ ...value, [part.key]: event.target.checked })
              }
              className="mt-0.5 accent-[var(--brand)]"
            />
            <span>
              <span className="text-foreground font-medium">{part.label}</span>
              <span className="text-muted block text-xs">{part.detail}</span>
            </span>
          </label>
        )
      })}
    </fieldset>
  )
}
