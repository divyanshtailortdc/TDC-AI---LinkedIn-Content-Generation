import type { Goal, Idea } from '@/db/schema'
import { goalLabel } from '../../context-blocks'
import { rateSource } from '@/lib/research/source-credibility'
import { extractNumbers, mentionsFigure } from '../ideation/guard'
import type { FileIdeaOutput, FileIdeasOutput } from './schema'

/**
 * Checks the model's ideas from attached files before they are saved: every
 * field trimmed and cut to a sane length, the goal one of the author's, and
 * a fact kept only when the file states it.
 *
 * - A PDF with text: the quote must be in it (letters and digits compared,
 *   so spacing and punctuation do not matter), and its page is the page it
 *   was found on.
 * - An image, or a PDF that is pictures of pages (a scan): there is no text
 *   to check against. Its facts are kept, marked unchecked, and the pick
 *   card says so before the user picks.
 * - A figure in a fact's words must be in its quote (or the file); a figure
 *   anywhere in the idea must be in its facts, the files or the author's
 *   details. An idea with a figure from nowhere is dropped: drafting would
 *   take it as a source.
 * - An idea with no fact left is dropped.
 *
 * Pure.
 */

export interface GuardFile {
  /** F1, F2…, as the prompt named it. */
  label: string
  name: string
  kind: 'pdf' | 'image'
  /** Each PDF page's text; null for an image, or a PDF that could not be read. */
  pages: string[] | null
}

type Evidence = NonNullable<Idea['supportingEvidence']>

export type FileIdea = {
  title: string
  thesis: string
  angle: string
  perspectiveAngle: string
  hookConcept: string
  coreArgument: string
  audienceTakeaway: string
  whyNow: string
  goalId: string | null
  carousel: boolean
  visualIdea: string
  supportingEvidence: Evidence
}

export interface CleanedFileIdeas {
  ideas: FileIdea[]
  /** Ideas left out: no fact the files state, or a figure from nowhere. */
  dropped: number
}

const clean = (value: unknown, max: number) => {
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text
}

/** Letters and digits only, lower case: a quote matches across punctuation and spacing. */
const letters = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '')

/** At most this many facts per idea. */
const MAX_FACTS = 6
/** Shortest quote kept from a PDF's text: shorter ones match by chance. */
const MIN_PDF_QUOTE = 8
/** From an image: a label and a value ("May 3400") can be short. */
const MIN_IMAGE_QUOTE = 3
/** Less text than this, and a PDF is taken as a scan: nothing to check against. */
const MIN_PDF_TEXT = 40

/** The numbers written in a text, without thousands separators ("4,800" → "4800"). */
function bareNumbers(text: string): Set<string> {
  return new Set(
    (text.match(/\d+(?:[.,]\d+)*/g) ?? []).map(n => n.replace(/,/g, ''))
  )
}

/**
 * Whether `text` gives a figure: as the linter matches it, or the same
 * number in another unit's spelling ("£4,800" for "4,800 GBP").
 */
function givesFigure(text: string, figure: string): boolean {
  if (mentionsFigure(text, figure)) return true
  const digits = figure.replace(/[^\d.,]/g, '').replace(/,/g, '').replace(/\.$/, '')
  return digits.length > 0 && bareNumbers(text).has(digits)
}

const unknownFigures = (text: string, sources: string) =>
  extractNumbers(text).filter(figure => !givesFigure(sources, figure))

interface ReadFile extends GuardFile {
  own: boolean
  /** Someone else's file: its title and publisher, as the model read them. */
  title: string
  /** Each page's text as letters, when there is text to check quotes against. */
  checkable: string[] | null
  text: string
}

function readFiles(files: GuardFile[], output: FileIdeasOutput): ReadFile[] {
  const said = new Map(
    (Array.isArray(output.files) ? output.files : []).map(f => [
      clean(f?.file, 10).toUpperCase(),
      f
    ])
  )
  return files.map(file => {
    const about = said.get(file.label)
    const text = file.pages?.join('\n') ?? ''
    return {
      ...file,
      own: about?.own !== false,
      title: about?.own === false ? clean(about.title, 200) : '',
      checkable:
        file.kind === 'pdf' && letters(text).length >= MIN_PDF_TEXT
          ? file.pages!.map(letters)
          : null,
      text
    }
  })
}

/** Where a quote is in a PDF: the page the model named if it is there, else the first page it is on. */
function pageOf(pages: string[], key: string, named: number | null): number | null {
  if (named && pages[named - 1]?.includes(key)) return named
  const index = pages.findIndex(page => page.includes(key))
  if (index >= 0) return index + 1
  // Across a page break.
  return pages.join('').includes(key) ? 0 : null
}

function cleanFacts(idea: FileIdeaOutput, files: ReadFile[]): Evidence {
  const facts: Evidence = []
  const seen = new Set<string>()
  for (const fact of Array.isArray(idea.facts) ? idea.facts : []) {
    const label = clean(fact?.file, 10).toUpperCase()
    const file =
      files.find(f => f.label === label) ?? (files.length === 1 ? files[0] : undefined)
    if (!file) continue
    const claim = clean(fact?.claim, 400)
    const quote = clean(fact?.quote, 500)
    const key = letters(quote)
    if (!claim || seen.has(key)) continue
    const minQuote = file.checkable ? MIN_PDF_QUOTE : MIN_IMAGE_QUOTE
    if (key.length < minQuote) continue

    let page: number | null = null
    if (file.checkable) {
      const found = pageOf(file.checkable, key, fact?.page ?? null)
      if (found === null) continue
      page = found || null
    } else if (file.kind === 'pdf' && typeof fact?.page === 'number' && fact.page > 0) {
      page = fact.page
    }
    // The fact's figures must be the ones its quote (or the file) gives.
    if (unknownFigures(claim, `${quote}\n${file.text}`).length > 0) continue

    seen.add(key)
    const checked = file.checkable !== null
    facts.push({
      claim,
      quote,
      factType: 'sourced',
      sourceTitle: file.own ? file.name : file.title || file.name,
      confidence: checked ? 0.9 : 0.6,
      ...(file.own ? { credibility: rateSource({ origin: 'own' }) } : {}),
      file: {
        name: file.name,
        ...(page ? { page } : {}),
        own: file.own,
        checked
      }
    })
    if (facts.length >= MAX_FACTS) break
  }
  return facts
}

export function cleanFileIdeas(
  output: FileIdeasOutput,
  options: {
    files: GuardFile[]
    /** The goals the prompt listed, in its order (G1 first). */
    goals: Pick<Goal, 'id'>[]
    /** Most ideas to keep. */
    count: number
    carouselPossible: boolean
    /** The author's details, goals and reader as the prompt gave them: their figures are theirs. */
    authorText: string
  }
): CleanedFileIdeas {
  const files = readFiles(options.files, output)
  const fileText = files.map(f => (f.checkable ? f.text : '')).join('\n')
  const ideas: FileIdea[] = []
  let dropped = 0

  for (const raw of Array.isArray(output.ideas) ? output.ideas : []) {
    if (ideas.length >= options.count) break
    const title = clean(raw?.title, 200)
    const hookConcept = clean(raw?.hookConcept, 600)
    const thesis = clean(raw?.thesis, 1000)
    if (!title && !hookConcept && !thesis) continue
    const supportingEvidence = cleanFacts(raw, files)
    if (supportingEvidence.length === 0) {
      dropped++
      continue
    }

    const idea: FileIdea = {
      title: title || clean(hookConcept || thesis, 120),
      thesis,
      angle: clean(raw.angle, 600),
      perspectiveAngle: clean(raw.perspectiveAngle, 100) || 'practitioner_lesson',
      hookConcept: hookConcept || title,
      coreArgument: clean(raw.coreArgument, 1500),
      audienceTakeaway: clean(raw.audienceTakeaway, 600),
      whyNow: clean(raw.whyNow, 600),
      goalId: goalIdOf(raw.goal, options.goals),
      carousel: options.carouselPossible && raw.postType === 'carousel',
      visualIdea: clean(raw.visualIdea, 600),
      supportingEvidence
    }

    // Drafting takes the idea's own words as a source too: a figure in them
    // must come from its facts, the files or the author.
    const sources = [
      ...supportingEvidence.flatMap(e => [e.claim, e.quote ?? '']),
      fileText,
      options.authorText
    ].join('\n')
    const words = [
      idea.title,
      idea.thesis,
      idea.angle,
      idea.hookConcept,
      idea.coreArgument,
      idea.audienceTakeaway,
      idea.whyNow,
      idea.visualIdea
    ].join('\n')
    if (unknownFigures(words, sources).length > 0) {
      dropped++
      continue
    }
    ideas.push(idea)
  }
  return { ideas, dropped }
}

function goalIdOf(goal: unknown, goals: Pick<Goal, 'id'>[]): string | null {
  const label = clean(goal, 10).toUpperCase()
  const index = goals.findIndex((_, i) => goalLabel(i) === label)
  return index >= 0 ? goals[index]!.id : null
}
