import Link from 'next/link'
import { Fragment, type ReactNode } from 'react'

/**
 * The little Markdown Robin writes: paragraphs, bulleted and numbered lists,
 * **bold**, `code`, [links](https://…) and links to the app's own pages
 * ([the post](/posts/…)). Rendered as React elements, never as HTML, and
 * only http(s) links and paths on this site become links, so text from the
 * model (which may quote a web page) cannot inject markup or scripts.
 */
export function ChatMarkdown({ text }: { text: string }) {
  return (
    <div className="text-foreground space-y-2.5 leading-relaxed break-words">
      {toBlocks(text).map((block, i) =>
        block.kind === 'p' ? (
          <p key={i}>
            {block.lines.map((line, j) => (
              <Fragment key={j}>
                {j > 0 && <br />}
                {inline(line)}
              </Fragment>
            ))}
          </p>
        ) : block.kind === 'ul' ? (
          <ul key={i} className="marker:text-muted list-disc space-y-1 pl-5">
            {block.lines.map((line, j) => (
              <li key={j}>{inline(line)}</li>
            ))}
          </ul>
        ) : (
          <ol key={i} className="marker:text-muted list-decimal space-y-1 pl-5">
            {block.lines.map((line, j) => (
              <li key={j}>{inline(line)}</li>
            ))}
          </ol>
        )
      )}
    </div>
  )
}

type Block = { kind: 'p' | 'ul' | 'ol'; lines: string[] }

const BULLET = /^\s*[-*•]\s+/
const NUMBERED = /^\s*\d+[.)]\s+/

/** Groups lines into paragraphs and lists; a blank line or a change of kind starts a new block. */
export function toBlocks(text: string): Block[] {
  const blocks: Block[] = []
  for (const raw of text.split('\n')) {
    const line = raw.replace(/^#{1,6}\s+/, '').trimEnd()
    if (!line.trim()) {
      blocks.push({ kind: 'p', lines: [] })
      continue
    }
    const kind = BULLET.test(line) ? 'ul' : NUMBERED.test(line) ? 'ol' : 'p'
    const content =
      kind === 'ul'
        ? line.replace(BULLET, '')
        : kind === 'ol'
          ? line.replace(NUMBERED, '')
          : line.trim()
    const last = blocks.at(-1)
    if (last && last.kind === kind && last.lines.length > 0)
      last.lines.push(content)
    else if (last && last.kind === 'p' && last.lines.length === 0)
      blocks[blocks.length - 1] = { kind, lines: [content] }
    else blocks.push({ kind, lines: [content] })
  }
  return blocks.filter(b => b.lines.length > 0)
}

const INLINE =
  /\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\((https?:\/\/[^\s)]+|\/(?![/\\])[^\s)]*)\)|(https?:\/\/[^\s)<]+[^\s)<.,;:!?'"])/g

/** Bold, code and links in one line; everything else is plain text. */
function inline(line: string): ReactNode[] {
  const out: ReactNode[] = []
  let at = 0
  for (const match of line.matchAll(INLINE)) {
    const index = match.index ?? 0
    if (index > at) out.push(line.slice(at, index))
    const [whole, bold, code, label, href, bare] = match
    const key = `${index}`
    if (bold)
      out.push(
        <strong key={key} className="font-semibold">
          {bold}
        </strong>
      )
    else if (code)
      out.push(
        <code
          key={key}
          className="border-border bg-surface-hover rounded border px-1 py-px font-mono text-[0.85em]"
        >
          {code}
        </code>
      )
    else if (href?.startsWith('/'))
      // A page of this app: opens in place, like any other link in it.
      out.push(
        <Link
          key={key}
          href={href}
          className="text-brand-strong decoration-brand/40 hover:decoration-brand font-medium underline underline-offset-2 transition-colors"
        >
          {label}
        </Link>
      )
    else
      out.push(
        <a
          key={key}
          href={href ?? bare}
          target="_blank"
          rel="noopener noreferrer nofollow"
          className="text-brand-strong decoration-brand/40 hover:decoration-brand font-medium underline underline-offset-2 transition-colors"
        >
          {label ?? bare}
        </a>
      )
    at = index + whole.length
  }
  if (at < line.length) out.push(line.slice(at))
  return out
}
