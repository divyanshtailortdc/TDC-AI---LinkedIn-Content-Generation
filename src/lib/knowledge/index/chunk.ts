import { createHash } from 'node:crypto'
import { chunkText } from '../../ai/chunking'
import type { ChunkKind } from '../types'

/**
 * Splits a page's markdown into chunks that each stay about one thing
 * (docs/KNOWLEDGE_BASE_RAG.md §6.1): first by H1–H3 headings into sections,
 * then within a section by blocks (paragraphs, lists, tables) up to about
 * 300 tokens. Tables and lists are never cut mid-row or mid-item; a question
 * heading with its answer is one 'faq' chunk; sections too small to stand
 * alone join the next one. Each chunk records its heading path
 * ("Pricing › Enterprise"), which goes into the embedding input and counts
 * more than body text in keyword search.
 *
 * Plain text without headings (pasted documents) is one section, split by
 * paragraphs and sentences.
 */

export interface PageChunk {
  kind: Exclude<ChunkKind, 'summary'>
  /** Headings above the chunk, outermost first, joined with " › "; null at the top. */
  headingPath: string | null
  content: string
  tokenCount: number
}

export interface ChunkPageOptions {
  /** The page's title: an H1 repeating it is left out of heading paths. */
  title?: string
  targetTokens?: number
  maxTokens?: number
  /** Sections smaller than this join the next one. */
  minTokens?: number
  /** Carried from one chunk to the next when a long section is split. */
  overlapTokens?: number
  maxChunks?: number
}

export const HEADING_SEPARATOR = ' › '

/** A cheap token estimate: about four characters a token for English prose. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4)
}

/** What is embedded for a chunk: the page title and heading path give it context. */
export function embeddingInput(
  title: string,
  chunk: { headingPath: string | null; content: string }
): string {
  const where = [title.trim(), chunk.headingPath]
    .filter(Boolean)
    .join(HEADING_SEPARATOR)
  return where ? `${where}\n\n${chunk.content}` : chunk.content
}

/** sha256 of the embedding input: a chunk with the same input keeps its vector. */
export function chunkHash(input: string): string {
  return createHash('sha256').update(input).digest('hex')
}

type BlockType = 'paragraph' | 'list' | 'table'
interface Block {
  type: BlockType
  text: string
}
interface Section {
  path: string[]
  blocks: Block[]
}
interface Piece {
  kind: PageChunk['kind']
  path: string[]
  content: string
}

const HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/
const LIST_ITEM = /^\s*(?:[-*+]|\d{1,3}[.)])\s+/
const TABLE_ROW = /^\s*\|/
const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/

const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase()

/** An H1 that says the page's title, with or without the site's name ("Pricing" for "Pricing | Acme"). */
function isTitleHeading(heading: string, title: string): boolean {
  if (!title.trim()) return false
  const h = norm(heading)
  return (
    h === norm(title) ||
    title.split(/\s+[|–—·-]\s+/).some(part => norm(part) === h)
  )
}

function parseSections(markdown: string, title: string): Section[] {
  const sections: Section[] = [{ path: [], blocks: [] }]
  const stack: string[] = []
  let lines: string[] = []
  let lineType: BlockType | null = null

  const flush = () => {
    const text = lines.join('\n').trim()
    if (text && lineType) {
      sections[sections.length - 1]!.blocks.push({ type: lineType, text })
    }
    lines = []
    lineType = null
  }

  for (const raw of markdown.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.replace(/\s+$/, '')
    const heading = HEADING.exec(line)
    if (heading && heading[1]!.length <= 3) {
      flush()
      const level = heading[1]!.length
      const text = heading[2]!.replace(/\*\*|__/g, '').trim()
      stack.length = level - 1
      // A level skipped (H1 then H3) leaves no empty step in the path.
      stack[level - 1] = level === 1 && isTitleHeading(text, title) ? '' : text
      sections.push({ path: stack.filter(Boolean), blocks: [] })
      continue
    }
    if (!line.trim()) {
      flush()
      continue
    }
    // Deeper headings are bold text lines inside the section.
    const text = heading ? `**${heading[2]!.trim()}**` : line
    const type: BlockType = TABLE_ROW.test(text)
      ? 'table'
      : LIST_ITEM.test(text)
        ? 'list'
        : lineType === 'list' && /^\s{2,}\S/.test(raw)
          ? 'list' // an item's continuation line
          : 'paragraph'
    if (lineType && type !== lineType) flush()
    lineType = type
    lines.push(text)
  }
  flush()
  return sections.filter(s => s.blocks.length > 0)
}

/** Groups lines into parts of at most `maxTokens`, each starting with `header`. */
function packLines(
  items: string[],
  maxTokens: number,
  header: string[] = []
): string[] {
  const parts: string[] = []
  let current: string[] = []
  const headerTokens = estimateTokens(header.join('\n'))
  let tokens = headerTokens
  for (const item of items) {
    const t = estimateTokens(item) + 1
    if (current.length > 0 && tokens + t > maxTokens) {
      parts.push([...header, ...current].join('\n'))
      current = []
      tokens = headerTokens
    }
    current.push(item)
    tokens += t
  }
  if (current.length > 0) parts.push([...header, ...current].join('\n'))
  return parts
}

function listItems(text: string): string[] {
  const items: string[] = []
  for (const line of text.split('\n')) {
    if (LIST_ITEM.test(line) || items.length === 0) items.push(line)
    else items[items.length - 1] += `\n${line}`
  }
  return items
}

/** A block too big for one chunk, cut where it can be cut. */
function splitBlock(block: Block, o: Required<ChunkPageOptions>): string[] {
  if (block.type === 'table') {
    const rows = block.text.split('\n')
    const header =
      rows.length > 1 && TABLE_RULE.test(rows[1]!)
        ? rows.slice(0, 2)
        : rows.slice(0, 1)
    return packLines(rows.slice(header.length), o.maxTokens, header)
  }
  if (block.type === 'list')
    return packLines(listItems(block.text), o.maxTokens)
  return chunkText(block.text, {
    maxWords: Math.round(o.targetTokens * 0.75),
    overlapWords: Math.round(o.overlapTokens * 0.75),
    maxChunks: o.maxChunks
  })
}

/** The last sentences of a paragraph, up to about `tokens`: the overlap. */
function tail(text: string, tokens: number): string {
  const sentences = text
    .replace(/\s+/g, ' ')
    .trim()
    .split(/(?<=[.?!])\s+/)
  const kept: string[] = []
  let used = 0
  for (const sentence of sentences.reverse()) {
    const t = estimateTokens(sentence)
    if (used + t > tokens) break
    kept.unshift(sentence)
    used += t
  }
  return kept.join(' ')
}

function sectionPieces(
  section: Section,
  o: Required<ChunkPageOptions>
): Piece[] {
  const whole = section.blocks.map(b => b.text).join('\n\n')
  const lastHeading = section.path[section.path.length - 1] ?? ''
  if (lastHeading.endsWith('?') && estimateTokens(whole) <= o.maxTokens) {
    return [{ kind: 'faq', path: section.path, content: whole }]
  }
  if (
    section.blocks.length === 1 &&
    section.blocks[0]!.type === 'table' &&
    estimateTokens(whole) <= o.maxTokens
  ) {
    return [{ kind: 'table', path: section.path, content: whole }]
  }

  const pieces: Piece[] = []
  let current: Block[] = []
  let tokens = 0
  let carry = ''
  const flush = () => {
    if (current.length === 0) return
    const text = current.map(b => b.text).join('\n\n')
    pieces.push({
      kind: 'section',
      path: section.path,
      content: carry ? `${carry}\n\n${text}` : text
    })
    const last = current[current.length - 1]!
    carry = last.type === 'paragraph' ? tail(last.text, o.overlapTokens) : ''
    // The overlap would only repeat a whole short paragraph.
    if (carry === last.text.replace(/\s+/g, ' ').trim()) carry = ''
    current = []
    tokens = 0
  }

  for (const block of section.blocks) {
    const t = estimateTokens(block.text)
    if (t > o.maxTokens) {
      flush()
      carry = ''
      for (const part of splitBlock(block, o)) {
        pieces.push({
          kind: block.type === 'table' ? 'table' : 'section',
          path: section.path,
          content: part
        })
      }
      continue
    }
    if (
      current.length > 0 &&
      (tokens >= o.targetTokens || tokens + t > o.maxTokens)
    ) {
      flush()
    }
    current.push(block)
    tokens += t
  }
  flush()
  return pieces
}

function commonPrefix(a: string[], b: string[]): string[] {
  const out: string[] = []
  for (let i = 0; i < Math.min(a.length, b.length) && a[i] === b[i]; i++)
    out.push(a[i]!)
  return out
}

/** A piece's text with the headings that a merge drops from its path written in. */
function withHeadings(piece: Piece, keptDepth: number): string {
  const dropped = piece.path.slice(keptDepth)
  return dropped.length > 0
    ? `${dropped.map(h => `**${h}**`).join('\n')}\n${piece.content}`
    : piece.content
}

function merge(a: Piece, b: Piece): Piece {
  const path = commonPrefix(a.path, b.path)
  return {
    kind: 'section',
    path,
    content: `${withHeadings(a, path.length)}\n\n${withHeadings(b, path.length)}`
  }
}

/** Small sections join the next one (or the last joins the one before). */
function mergeSmall(pieces: Piece[], o: Required<ChunkPageOptions>): Piece[] {
  const out: Piece[] = []
  let pending: Piece | null = null
  const fits = (a: Piece, b: Piece) =>
    estimateTokens(a.content) + estimateTokens(b.content) + 8 <= o.maxTokens
  for (const piece of pieces) {
    if (pending) {
      if (piece.kind === 'section' && fits(pending, piece)) {
        const merged = merge(pending, piece)
        pending = estimateTokens(merged.content) < o.minTokens ? merged : null
        if (!pending) out.push(merged)
        continue
      }
      out.push(pending)
      pending = null
    }
    if (
      piece.kind === 'section' &&
      estimateTokens(piece.content) < o.minTokens
    ) {
      pending = piece
    } else {
      out.push(piece)
    }
  }
  if (pending) {
    const previous = out[out.length - 1]
    if (previous && previous.kind === 'section' && fits(previous, pending)) {
      out[out.length - 1] = merge(previous, pending)
    } else {
      out.push(pending)
    }
  }
  return out
}

export function chunkPage(
  markdown: string,
  options: ChunkPageOptions = {}
): PageChunk[] {
  const o: Required<ChunkPageOptions> = {
    title: options.title ?? '',
    targetTokens: options.targetTokens ?? 300,
    maxTokens: options.maxTokens ?? 450,
    minTokens: options.minTokens ?? 60,
    overlapTokens: options.overlapTokens ?? 40,
    maxChunks: options.maxChunks ?? 120
  }
  const pieces = mergeSmall(
    parseSections(markdown, o.title).flatMap(section =>
      sectionPieces(section, o)
    ),
    o
  )
  return pieces
    .filter(p => p.content.trim())
    .slice(0, o.maxChunks)
    .map(p => ({
      kind: p.kind,
      headingPath: p.path.length > 0 ? p.path.join(HEADING_SEPARATOR) : null,
      content: p.content.trim(),
      tokenCount: estimateTokens(p.content)
    }))
}
