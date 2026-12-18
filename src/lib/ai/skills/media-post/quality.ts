import { FORMATS, isCasualStyle } from '@/lib/formats'
import {
  captionOf,
  postTextOf,
  type MediaPostDraft
} from '~/lib/media-upload/drafts'
import { runLinter, wholeTermPattern } from '~/lib/lint/run-linter'
import {
  countListLines,
  countSequenceOpenings,
  findFeatureSheetPhrases,
  findInterfaceNarration,
  findLongLists,
  findMediaNarration,
  findPromisedResults,
  findPromotionalPhrases,
  findRepeatedWording,
  findRestatedSentences,
  findRetoldCaptions,
  findUnsupportedCapabilities,
  headingsOf,
  itemTextOf,
  listRunsOf,
  longestSharedRun,
  withoutHeadings
} from '~/lib/lint/writing-checks'
import {
  CTA_STEP_PATTERN,
  DEFAULT_REPETITION_LIMITS,
  FEATURE_SHEET_LIMITS,
  REPETITION_STOPWORDS,
  writingSettingsForVoice,
  type WritingCheck
} from '~/lib/lint/writing-rules'
import { recentCtasOf, styleFor, type GenerationContext } from '../../context'
import { goalActionsOf } from '@/lib/goal-ctas'
import { buildFormatLintOptions } from '../../pipeline/post-lint'
import { forFormat } from '../../channel-context'
import { varietyLintOptions } from '../../variety'
import {
  collectFigureSources,
  collectLinkSources
} from '../post-drafting/guard'
import { featureGroups, groupsToCover } from './features'
import { ROOMY_TARGET_CHARS, SHOWCASE_LIST_LINES, styleOf } from './prompt'
import type { MediaAnalysis, MediaFeature } from './schema'

/**
 * The checks a post written from uploaded media must pass before the page
 * shows it; a post that fails any is rewritten once (see index.ts). Pure:
 * no model, no database.
 *
 * They are the drafting linter's (invented figures, products, stories and
 * links, banned and cliché words, sweeping claims, the fold, hashtags,
 * emoji), with the media standing in for the evidence, plus what goes wrong
 * when a post is written from a video: retelling it step by step or caption
 * by caption, narrating it ("This video shows…"), advert language, leaning
 * on the same words, naming a demo's sample data, hashtags left in the text,
 * ending without a call to action, and, where the platform has room, leaving
 * out what the video demonstrates or being too short to carry it. And what
 * makes a post from a product video read like its manual or its transcript:
 * bullets with no heading over them, a section of many, a bullet that only
 * names a feature, every control named in a row, a list announced ("Here's
 * what it does"), the screen described ("click the Marketing tab"), the main
 * message said twice; capabilities the video never shows, and results it
 * promises ("will double your sales"). A LinkedIn post about a product
 * groups what it demonstrates under headings, in bullets or in "Feature:
 * what it does" lines (2026-12-11). Held to the post the author approved as
 * the benchmark, a post also may not quote the screen's labels, tag
 * everything but what it is about, or close on a question and a step at
 * once; links the media shows are its evidence.
 */

export interface MediaCheckContext {
  ctx: GenerationContext
  kind: 'image' | 'video'
  analysis: MediaAnalysis
  notes: string
  /**
   * Features the model listed that no frame it named shows (verifiedAnalysis):
   * a post naming one is claiming what the media does not show.
   */
  unverified?: readonly MediaFeature[]
  /**
   * What is said in the video, when it was transcribed for this writing
   * (not kept with the post: Regenerate has analysis.spoken instead).
   */
  transcript?: string
  /**
   * The hook of the saved post being rewritten: it is in the history, and is
   * not an earlier post to open differently from.
   */
  ownHook?: string
  /**
   * Generate from versions: the post's own earlier texts the new version is
   * written from, edits included. Their figures and links are the author's,
   * as the notes' are.
   */
  ownTexts?: readonly string[]
}

/** A transcript this long is speech a post could read back; shorter is a line or two. */
const TRANSCRIPT_SPEECH_WORDS = 30
/** Words in a row from the speech that mean the post reads it back. */
const TRANSCRIPT_COPIED_WORDS = 6
/** Words in a row from the speech that make the hook the video's own line. */
const TRANSCRIPT_HOOK_COPIED_WORDS = 5
/** Words in a row from a video's captions that make the hook its title card. */
const CAPTION_HOOK_COPIED_WORDS = 5

/** What the analysis says was said: ideas and takeaways, as evidence for a post. */
const spokenTextOf = (analysis: MediaAnalysis) =>
  [
    analysis.spoken?.intent ?? '',
    ...(analysis.spoken?.ideas ?? []),
    ...(analysis.spoken?.takeaways ?? [])
  ].filter(Boolean)

/**
 * The linter's warnings that send a post back. Its errors always do; its
 * other warnings (citations, a post near its limit) are not about writing
 * from media.
 */
const FIX_WARNINGS = new Set([
  'hook_fold',
  'link_placement',
  'banned_words',
  'hashtag_count',
  'emoji_policy',
  'cta_required',
  'generic_cta',
  'excessive_caps',
  'contrast_overuse',
  'dash_overuse',
  'vague_attribution',
  'sweeping_claim',
  'unverified_experience',
  'meta_statement',
  'filler_phrase',
  'repeated_cta'
])

/** Longer than this, or more words than MADE_UP_HASHTAG_WORDS, a tag is made up for the post. */
const MADE_UP_HASHTAG_CHARS = 24
const MADE_UP_HASHTAG_WORDS = 3

/** Hashtags that tell a feed nothing about the post or who it is for. */
const GENERIC_HASHTAGS = new Set([
  'video',
  'videos',
  'post',
  'linkedin',
  'business',
  'success',
  'motivation',
  'inspiration',
  'innovation',
  'trending',
  'viral',
  'new',
  'update',
  'tech',
  'technology'
])

/** Notes long enough to be a script pasted in; shorter ones are facts to use. */
const NOTES_SCRIPT_WORDS = 30
/** Words in a row from such notes that mean the post reads them out. */
const NOTES_COPIED_WORDS = 12

/**
 * Shorter than this, a post from media that demonstrates several groups of
 * features is too short to carry them: the main message alone, or names
 * without what they do. About a hook, the message and the question, and a
 * short paragraph per group, up to this share of the platform's aim. Per
 * group, not per feature: a floor per feature pushed posts into a line per
 * control.
 */
const SHORT_BASE_CHARS = 250
const SHORT_CHARS_PER_GROUP = 120
const SHORT_SHARE = 0.6

/** The fewest characters a roomy post needs to carry this many groups. */
export const shortFloorOf = (targetChars: number, groups: number) =>
  Math.min(
    Math.round(targetChars * SHORT_SHARE),
    SHORT_BASE_CHARS + SHORT_CHARS_PER_GROUP * groups
  )

/** A hashtag written into the text: # and a word with a letter, not a link's #anchor. */
const TAG_IN_TEXT = /(?<![\p{L}\p{N}_&/])#(?=[\p{N}_]*\p{L})[\p{L}\p{N}\p{M}_]+/gu

/** The kinds of media whose features a post is held to. */
const DEMONSTRATING = new Set(['product', 'explainer'])

const lowerWords = (text: string) =>
  text
    .toLowerCase()
    .replace(/[’']/g, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)

/**
 * Whether a post's words name a term: a short term as written (or plural),
 * a longer one by its stem, so "banner" finds "banners" and "customise"
 * finds "customisation" and "customize".
 */
function namesTerm(postWords: ReadonlySet<string>, term: string): boolean {
  const parts = lowerWords(term)
  if (parts.length === 0) return false
  return parts.every(part => {
    if (part.length <= 4) return postWords.has(part) || postWords.has(`${part}s`)
    const stem = part.slice(0, Math.max(5, part.length - 2))
    for (const word of postWords) if (word.startsWith(stem)) return true
    return false
  })
}

/** The words a post naming the feature would use: its terms, or failing those its name's. */
function termsOf(feature: MediaFeature): string[] {
  const terms = feature.terms.map(t => t.trim()).filter(Boolean)
  return terms.length > 0
    ? terms
    : lowerWords(feature.name).filter(
        w => w.length >= 4 && !REPETITION_STOPWORDS.has(w)
      )
}

const names = (postWords: ReadonlySet<string>, feature: MediaFeature) =>
  termsOf(feature).some(term => namesTerm(postWords, term))

/**
 * What a post with room leaves out of what the media demonstrates: the lead
 * and supporting features it does not name, strongest group first. Minor
 * ones (a single control, something glimpsed) are never required: naming
 * every control is what made posts read like a manual. Pure.
 */
export function missingFeatures(
  prose: string,
  features: readonly MediaFeature[]
): MediaFeature[] {
  const postWords = new Set(lowerWords(prose))
  return groupsToCover(features).flatMap(group =>
    group.features.filter(f => f.priority !== 'minor' && !names(postWords, f))
  )
}

/** On-screen text long enough to be a caption or title card, not a button or a label. */
const CAPTION_WORDS = 4

/**
 * Whether one of the media's captions names the feature: the video gave it a
 * card of its own, so it is part of what the video says, never minor.
 */
function captioned(feature: MediaFeature, visibleText: readonly string[]): boolean {
  return visibleText.some(text => {
    const words = lowerWords(text)
    return (
      words.length >= CAPTION_WORDS &&
      termsOf(feature).some(term => namesTerm(new Set(words), term))
    )
  })
}

/**
 * The analysis held to the frames the model was shown: each feature keeps
 * only real frame numbers (1 to `frameCount`), and one that no frame shows
 * and the notes do not name is taken out, since it is a guess at what a
 * product like it has. What was taken out is returned too, so a post that
 * names it anyway is caught (mediaPostProblems). A minor feature that one of
 * the media's captions names becomes a supporting one: the model ranked the
 * Track360 video's "Check it on mobile before you publish." card as minor,
 * and the posts dropped it.
 */
export function verifiedAnalysis(
  analysis: MediaAnalysis,
  frameCount: number,
  notes: string
): { analysis: MediaAnalysis; unverified: MediaFeature[] } {
  const noteWords = new Set(lowerWords(notes))
  const kept: MediaFeature[] = []
  const unverified: MediaFeature[] = []
  for (const feature of analysis.message.features) {
    const frames = Array.from(
      new Set(
        feature.frames.filter(
          n => Number.isInteger(n) && n >= 1 && n <= frameCount
        )
      )
    ).sort((a, b) => a - b)
    if (frames.length > 0 || (noteWords.size > 0 && names(noteWords, feature))) {
      // A feature a caption names was given a card of its own: never minor.
      const priority =
        feature.priority === 'minor' && captioned(feature, analysis.visibleText)
          ? 'supporting'
          : feature.priority
      kept.push({ ...feature, frames, priority })
    } else {
      unverified.push(feature)
    }
  }
  return {
    analysis: { ...analysis, message: { ...analysis.message, features: kept } },
    unverified
  }
}

/** What the media is known to show, and the notes say: a capability must be in it. */
function capabilityEvidenceOf(check: MediaCheckContext): string {
  const { analysis } = check
  return [
    analysis.summary,
    ...analysis.details,
    ...analysis.visibleText,
    ...analysis.message.features.flatMap(f => [f.name, f.shown]),
    analysis.transcript ?? '',
    ...(analysis.visualInsights?.scenes.flatMap(s => [
      s.setting,
      ...s.subjects,
      ...s.actions,
      ...s.visualText
    ]) ?? []),
    ...(analysis.visualInsights?.visualTakeaways ?? []),
    ...(analysis.strategy?.keyBenefits ?? []),
    ...(analysis.knowledge ?? []).map(k => `${k.title} ${k.excerpt}`),
    ...spokenTextOf(analysis),
    check.transcript ?? '',
    check.notes
  ]
    .filter(Boolean)
    .join('\n')
}

/**
 * Unverified features (see verifiedAnalysis) a post names, by the terms that
 * nothing the media is known to show uses.
 */
function namedUnverified(
  prose: string,
  unverified: readonly MediaFeature[],
  evidence: string
): MediaFeature[] {
  const postWords = new Set(lowerWords(prose))
  const evidenceWords = new Set(lowerWords(evidence))
  return unverified.filter(feature =>
    termsOf(feature).some(
      term => namesTerm(postWords, term) && !namesTerm(evidenceWords, term)
    )
  )
}

/** Hashtags written into a post's text, as written, each once. */
export function hashtagsInText(text: string): string[] {
  return Array.from(new Set(text.match(TAG_IN_TEXT) ?? []))
}

/** A web address as on screen, with or without "https://" ("track360.example.com"). */
const ADDRESS_IN_TEXT =
  /(?:https?:\/\/)?(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?:\/[^\s"'“”<>]*)?/gi

/**
 * Web addresses the media shows or says (an address bar, an end card, the
 * voice-over): a post may give them, like a link from the author's details.
 * A product video often shows its own site; the benchmark post the author
 * approved (2026-12-11) closed on it.
 */
export function mediaLinksOf(analysis: MediaAnalysis): string[] {
  const text = [...analysis.visibleText, analysis.transcript ?? ''].join('\n')
  return Array.from(
    new Set(
      (text.match(ADDRESS_IN_TEXT) ?? [])
        .map(found => found.replace(/[.,;:!?…)\]}'"’”]+$/, ''))
        .filter(found => /[a-z]/i.test(found.split('.').pop() ?? ''))
        .map(found => (/^https?:\/\//i.test(found) ? found : `https://${found}`))
    )
  )
}

/** Everything a figure in the post may come from: the media, the notes, the author. */
function figureSourcesOf(check: MediaCheckContext): string {
  return [
    collectFigureSources(check.ctx, {
      title: '',
      thesis: '',
      hookConcept: '',
      coreArgument: '',
      whyNow: '',
      supportingEvidence: []
    }),
    check.notes,
    check.analysis.transcript ?? '',
    ...check.analysis.visibleText,
    ...check.analysis.details,
    ...spokenTextOf(check.analysis),
    // What research found on its topic, credited in the post.
    ...(check.analysis.research ?? []).map(r => r.quote),
    // Verified facts from the account's own Knowledge Base.
    ...(check.analysis.knowledge ?? []).map(k => k.excerpt),
    check.transcript ?? ''
  ]
    .filter(Boolean)
    .join('\n')
}

const quoted = (found: readonly string[]) =>
  found.map(v => `"${v}"`).join(', ')

/** Percentages and prices as written, spaces aside ("15%", "$49"): a demo's sample offer. */
const figuresIn = (text: string) =>
  (text.match(/[$€£₹]\s?\d+(?:[.,]\d+)?|\d+(?:[.,]\d+)?\s?%/g) ?? []).map(f =>
    f.replace(/\s+/g, '')
  )

/**
 * The name in a subject ("Track360" in "Track360, a branded tracking
 * page"): words with a capital or a digit. The rest of it is ordinary
 * wording, which a post should not lean on either.
 */
const nameWordsOf = (subject: string) =>
  subject.split(/[^\p{L}\p{N}]+/u).filter(w => /[\p{Lu}\p{N}]/u.test(w))

/**
 * The names in the author's current goal: words capitalised inside a
 * sentence, and acronyms or CamelCase words anywhere ("TDC", "Signal", "AI"
 * in "Visit the site to see how TDC Signal tracks AI visibility"). A
 * sentence's first word counts only as an acronym or CamelCase.
 */
function goalNamesOf(ctx: GenerationContext): string[] {
  const goal = ctx.primaryGoal
  if (!goal) return []
  const text = [goal.title, goal.keyMessage, ...goalActionsOf(goal)]
    .filter(Boolean)
    .join('.\n')
  const names = new Set<string>()
  for (const sentence of text.split(/(?<=[.!?:;])\s+|\n+/)) {
    sentence
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean)
      .forEach((word, i) => {
        const coined = /^\p{Lu}[\p{Lu}\p{N}]+$|\p{Ll}\p{Lu}/u.test(word)
        if (word.length >= 2 && (coined || (i > 0 && /^\p{Lu}/u.test(word))))
          names.add(word)
      })
  }
  return Array.from(names)
}

/**
 * Names from the author's goal that a post brings in when the media is not
 * about them: an identity promoting one product (its goal) posted a video
 * of another, and the call to action sold the first (2026-12-11). A name
 * the media, what is said, the notes or the author's name carry is fine.
 */
function goalNamesLeaked(
  prose: string,
  check: MediaCheckContext,
  evidence: string
): string[] {
  const { ctx, analysis } = check
  // A goal the author picked for this media is what its posts serve.
  if (ctx.goalChosen) return []
  const known = [
    evidence,
    analysis.message.subject,
    ctx.account.name,
    ctx.account.company ?? ''
  ].join('\n')
  return goalNamesOf(ctx).filter(
    name =>
      new RegExp(`(?<![\\p{L}\\p{N}])${name}(?![\\p{L}\\p{N}])`, 'u').test(prose) &&
      !wholeTermPattern(name).test(known)
  )
}

/**
 * A sentence that opens on what most of a kind do ("Most tracking pages
 * just answer the question and stop."): how a category works in general,
 * which no video shows. The tool's hook from the Track360 recommendations
 * video opened that way (2026-12-11).
 */
const MOST_OF_A_KIND = /(?:^|[.!?…]\s+|\n\s*)(Most\s+(?!of\b)(?:[\p{L}'’-]+\s+){0,2}?[\p{L}'’-]+s)\b/gu

/** "Most tracking pages", "Most online stores": generalisations a post opens a sentence on. */
export function generalisationsIn(prose: string): string[] {
  return Array.from(
    new Set(Array.from(prose.matchAll(MOST_OF_A_KIND), m => m[1]!))
  )
}

/** Longest quoted on-screen text, in words, taken for a label on the screen. */
const SCREEN_LABEL_WORDS = 8

const normalized = (text: string) => lowerWords(text).join(' ')

/** Text in quotation marks, single or double, as written inside them. */
function quotedSpans(text: string): string[] {
  const spans: string[] = []
  const pattern =
    /“([^”\n]{2,80})”|"([^"\n]{2,80})"|‘([^’\n]{2,80})’|(?<![\p{L}\p{N}])'([^'\n]{2,80})'(?![\p{L}\p{N}])/gu
  for (const m of text.matchAll(pattern)) {
    const span = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? '').trim()
    if (span) spans.push(span)
  }
  return spans
}

/**
 * On-screen labels a post quotes ("a 'You might also like' grid"): the
 * screen as the manual describes it, not what it does for the reader. The
 * tool's post from the Track360 recommendations video named its feature by
 * the grid's title (2026-12-11).
 */
export function quotedScreenText(
  prose: string,
  visibleText: readonly string[]
): string[] {
  const visible = visibleText.map(normalized).filter(Boolean)
  return quotedSpans(prose).filter(span => {
    const said = normalized(span)
    const n = said.split(' ').length
    if (!said || n > SCREEN_LABEL_WORDS) return false
    return visible.some(
      v => v === said || (n >= 2 && ` ${v} `.includes(` ${said} `))
    )
  })
}

/**
 * Whether a post's hashtags name what it is about: a word of the subject
 * ("Track360", "recommendations" in "AI product recommendations in
 * Track360") in one of them. A name is matched whole, other words by their
 * stem. The tool's post about recommendations tagged #ShipmentTracking,
 * the product's category (2026-12-11).
 */
export function hashtagsNameSubject(
  hashtags: readonly string[],
  subject: string
): boolean {
  const tags = hashtags.map(t => t.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''))
  const parts = subject.split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  const keys = parts.flatMap(word => {
    const lower = word.toLowerCase()
    if (/\p{N}|\p{Ll}\p{Lu}|^\p{Lu}{2,}$/u.test(word))
      return lower.length >= 3 ? [lower] : []
    if (lower.length < 4 || REPETITION_STOPWORDS.has(lower)) return []
    return [lower.slice(0, Math.max(4, lower.length - 3))]
  })
  if (keys.length === 0) return true
  return tags.some(tag => keys.some(key => tag.includes(key)))
}

/**
 * A call to action that asks two things: a question and a step ("…which
 * product would it be? Explore the platform on the Track360 website."). The
 * question and the step, as written; null for one ask.
 */
export function twoAsksIn(cta: string): { question: string; step: string } | null {
  const sentences = cta
    .split(/(?<=[.?!])\s+|\n+/)
    .map(s => s.trim())
    .filter(Boolean)
  const question = sentences.find(s => s.endsWith('?'))
  const step = sentences.find(s => !s.endsWith('?') && CTA_STEP_PATTERN.test(s))
  return question && step ? { question, step } : null
}

/**
 * How a demo's sample name may turn up in a post: whole, and for a name of
 * three words or more its last two ("hiking boots" of "Summit Hiking
 * Boots"), as a post used a demo's sample product for its example
 * (2026-12-14). Not for names with figures alone ("$49.00").
 */
export function sampleNamesOf(sample: string): string[] {
  const parts = sample.split(/\s+/).filter(Boolean)
  // A product's name is written in title case; a sample sentence is not.
  const named = parts.every(w => /^[\p{Lu}\p{N}]/u.test(w))
  if (parts.length < 3 || !named) return [sample]
  const tail = parts.slice(-2)
  const wordy = tail.every(
    w => /^\p{L}{4,}$/u.test(w) && !REPETITION_STOPWORDS.has(w.toLowerCase())
  )
  return wordy ? [sample, tail.join(' ')] : [sample]
}

/**
 * What is wrong with a post written from media, each as an instruction the
 * rewrite can follow. Empty when it passes.
 */
export function mediaPostProblems(
  draft: MediaPostDraft,
  check: MediaCheckContext
): string[] {
  const { ctx, kind, analysis, notes } = check
  const spec = FORMATS[draft.formatId]
  const isShort = spec.structure === 'script'
  // What the author wrote is theirs: their posts, and the notes they gave.
  // Posts they approved as the bar (often another tool's) set a standard,
  // not an exemption: their wording is not the author's habit.
  const settings = writingSettingsForVoice(
    ctx.voice,
    ctx.samplePosts.filter(s => s.exampleSource !== 'ai-import')
  )
  const authorText = [settings.authorText, notes].filter(Boolean).join('\n')
  const skipped = new Set<WritingCheck>(settings.skip)
  const stored = postTextOf(draft)
  const base = buildFormatLintOptions(ctx, draft.formatId, null, {
    hook: stored.hook,
    body: stored.body,
    cta: stored.cta,
    hashtags: stored.hashtags,
    firstComment: stored.firstComment,
    payload: stored.payload
  })

  const findings = runLinter({
    ...base,
    // A Short's caption is checked as prose; it is no script to time.
    hook: draft.hook,
    body: draft.body,
    cta: draft.cta.trim() || null,
    video: null,
    // The limits the prompt gave, which the page holds the post to.
    maxChars: spec.limits.maxChars,
    hookMaxChars: spec.limits.foldChars,
    // The media is the evidence: its figures are visible or in the notes.
    figureSources: figureSourcesOf(check),
    ownTexts: check.ownTexts,
    linkSources: [
      ...collectLinkSources(ctx, { supportingEvidence: [] }, [notes, ...(check.ownTexts ?? [])]),
      ...mediaLinksOf(analysis)
    ],
    minCitations: 0,
    recentCtas: recentCtasOf(ctx),
    // The platform's recent openings, and wording the author has taught us to avoid.
    ...varietyLintOptions(forFormat(ctx, draft.formatId), spec.platform, {
      own: check.ownHook
    }),
    mediaFormat: kind,
    writing: { ...settings, authorText: authorText || null }
  })
  const problems = findings
    .filter(
      f => !f.passed && (f.severity === 'error' || FIX_WARNINGS.has(f.rule))
    )
    .map(f => f.message)

  const prose = [draft.hook, draft.body, draft.cta]
    .map(part => part.trim())
    .filter(Boolean)
    .join('\n\n')
  const authorLower = authorText.toLowerCase()
  const notAuthors = (found: string[]) =>
    found.filter(f => !authorLower.includes(f.toLowerCase()))
  const casual = isCasualStyle(styleFor(ctx, spec.platform))
  const thing = kind === 'video' ? 'video' : 'image'

  if (!skipped.has('promotional_language')) {
    const hype = notAuthors(findPromotionalPhrases(prose))
    if (hype.length > 0) {
      problems.push(
        `${quoted(hype)} reads as an advert. Say plainly what the ${thing} shows it doing for the reader.`
      )
    }
    const exclamations = (prose.match(/!/g) ?? []).length
    if (!casual && exclamations > 1) {
      problems.push(
        `${exclamations} exclamation marks read as an advert. Keep one at most.`
      )
    }
  }

  const message = analysis.message
  const demonstrating = DEMONSTRATING.has(message.kind)
  if (!skipped.has('media_narration')) {
    const narration = notAuthors(findMediaNarration(prose))
    if (narration.length > 0) {
      problems.push(
        `${quoted(narration)} narrates the ${thing}. Readers see it beside the post: talk to them about their business, and say what the ${thing} shows in terms of what it does for them.`
      )
    }
    // The screen, not the product: only where the media demonstrates one,
    // since "the Advisory Panel" at an event is no control.
    const screen = demonstrating
      ? notAuthors(findInterfaceNarration(prose)).filter(
          found => !wholeTermPattern(found).test(notes)
        )
      : []
    if (screen.length > 0) {
      problems.push(
        `${quoted(screen.slice(0, 3))} ${screen.length === 1 ? 'describes' : 'describe'} the screen, not the reader's business. Name what the reader can do and why it matters to them; leave clicks, tabs, buttons and toggles to the ${thing}.`
      )
    }
    const labels = demonstrating
      ? quotedScreenText(prose, analysis.visibleText).filter(
          label => !wholeTermPattern(label).test(notes)
        )
      : []
    if (labels.length > 0) {
      problems.push(
        `${quoted(labels.slice(0, 3))} ${labels.length === 1 ? 'quotes a label' : 'quote labels'} from the screen. Name the capability as a buyer would search for it${message.subject.trim() ? ` (${message.subject.trim()})` : ''}, not by what the screen calls it, and say what it does for them.`
      )
    }
  }

  if (!skipped.has('sweeping_claim')) {
    const general = notAuthors(generalisationsIn(prose))
    if (general.length > 0) {
      problems.push(
        `${quoted(general)} speaks for every business of a kind, which the ${thing} cannot show. Say what the problem costs the reader's own business ("a customer who only sees a status has nothing else to do there"), not what most do.`
      )
    }
  }

  if (!skipped.has('promised_result')) {
    const promised = notAuthors(findPromisedResults(prose))
    if (promised.length > 0) {
      problems.push(
        `${quoted(promised)} promises a result the ${thing} cannot show. Say what it makes possible for the business ("every tracking visit becomes a chance to sell again"), not what it guarantees.`
      )
    }
  }

  // What the media demonstrates, where the platform has room for it: the
  // lead demonstrations, and each group of the rest, not every feature.
  const roomy = spec.limits.targetChars >= ROOMY_TARGET_CHARS && !isShort
  const groups = groupsToCover(message.features)
  const style = styleOf(analysis)
  // A product showcase lists its features a line each (SHOWCASE_RULES).
  const showcase = style === 'showcase' && !isShort
  // An insight post makes its own point, not the video's tour.
  if (
    roomy &&
    style !== 'insight' &&
    demonstrating &&
    groups.length > 0
  ) {
    const missing = missingFeatures(prose, message.features)
    if (missing.length > 0) {
      problems.push(
        `It leaves out what the ${thing} demonstrates: ${missing
          .map(
            f =>
              `${f.name}, ${f.priority === 'lead' ? 'a lead demonstration' : `for "${f.group.trim() || f.name}"`} (${f.benefit.trim().replace(/[.!]+$/, '')})`
          )
          .join('; ')}. Give a lead demonstration a sentence on what it lets the reader do and why that matters to them; a supporting one a clause inside the paragraph it belongs with. Keep what the post already covers, and do not list controls.`
      )
    } else if (groups.length >= 2) {
      const length = prose.length
      const floor = shortFloorOf(spec.limits.targetChars, groups.length)
      if (length < floor) {
        problems.push(
          `At ${length} characters it is too short for what the ${thing} demonstrates. Say why the lead demonstrations matter to the reader, not only what they are (${floor} characters or more, about ${spec.limits.targetChars} at most); never pad.`
        )
      }
    }
  }

  // Never more than the media shows: features the model listed that no
  // frame shows, and capabilities products like it often have.
  const evidence = capabilityEvidenceOf(check)
  const guessed = namedUnverified(prose, check.unverified ?? [], evidence)
  if (guessed.length > 0) {
    problems.push(
      `It names ${quoted(guessed.map(f => f.name))}, which none of the ${thing}'s frames shows. Leave ${guessed.length === 1 ? 'it' : 'them'} out: the post says only what the ${thing} demonstrates.`
    )
  }
  const claimed = findUnsupportedCapabilities(prose, evidence)
  if (claimed.length > 0) {
    problems.push(
      `It claims ${quoted(claimed)}, which neither the ${thing} nor the author's notes show. Leave ${claimed.length === 1 ? 'it' : 'them'} out, and say only what the ${thing} demonstrates.`
    )
  }
  const leaked = goalNamesLeaked(prose, check, evidence)
  if (leaked.length > 0) {
    problems.push(
      `It brings in ${quoted(leaked)} from the author's current goal, which this ${thing} is not about. Leave the goal, its product and its action out: the post and its call to action are about what the ${thing} shows.`
    )
  }

  // A post, not the product's manual: bullets grouped under headings that
  // name an outcome, a few to a section, each saying what a feature does.
  if (!skipped.has('feature_sheet')) {
    const limits = FEATURE_SHEET_LIMITS
    const runs = listRunsOf(draft.body)
    const listLines = countListLines(draft.body)
    const loose = runs.find(run => !run.heading && run.items.length > limits.listLines)
    if (loose) {
      problems.push(
        `It is a list of ${loose.items.length} points, one under another, with nothing leading into it, which reads like a feature sheet. Lead into it with one line that names what the reader can do ("With <capability>, you can:"), keep it to ${limits.itemsPerSection} lines, each the feature and what it means for their business.`
      )
    }
    if (showcase) {
      if (listLines > SHOWCASE_LIST_LINES) {
        problems.push(
          `It lists ${listLines} feature lines. Keep at most ${SHOWCASE_LIST_LINES}, one per group of what the ${thing} demonstrates, folding supporting features into the line they belong with.`
        )
      }
    } else if (style === 'story' && listLines > limits.listLines && !loose) {
      problems.push(
        `It is a list of ${listLines} points, one under another, which reads like a feature sheet. Tell it in short paragraphs, one per thing the ${thing} changes for the reader, or keep at most ${limits.listLines} lines, each an outcome in a sentence.`
      )
    }
    const crowded = runs.find(run => run.heading && run.items.length > limits.itemsPerSection)
    if (crowded) {
      problems.push(
        `"${crowded.heading}" has ${crowded.items.length} lines under it. Keep a section to ${limits.itemsPerSection} at most: merge what serves the same outcome into one line, and leave minor features out.`
      )
    }
    const bare = runs
      .flatMap(run => run.items)
      .filter(item => {
        const n = itemTextOf(item)
          .split(/\s+/)
          .filter(w => /[\p{L}\p{N}]/u.test(w)).length
        return n < limits.itemWords
      })
    if (bare.length > 0) {
      problems.push(
        `${quoted(bare.slice(0, 3))} ${bare.length === 1 ? 'names' : 'name'} a feature without what it does. Make each line a sentence: the feature, and what it means for the reader's business.`
      )
    }
    const sections = headingsOf(draft.body)
    if (sections.length > limits.sections) {
      problems.push(
        `It has ${sections.length} headed sections, which reads like a manual's contents. Group what the ${thing} demonstrates into two to four outcomes for the reader, and keep one section for the business impact.`
      )
    }
    const lists = findLongLists(prose)
    if (lists.length > 0) {
      const [first] = lists
      problems.push(
        `"${first!.text}" names ${first!.items} things in one sentence, as a manual would. Say what they do for the reader together, with one or two examples they will recognise in the ${thing}; leave the rest to the ${thing}.`
      )
    }
    const announced = notAuthors(findFeatureSheetPhrases(prose))
    if (announced.length > 0) {
      problems.push(
        `${quoted(announced)} announces a feature list. Lead into what the ${thing} shows through what it changes for the reader.`
      )
    }
  }

  if (!skipped.has('repeated_message')) {
    // The closing question may come back to the point; the body says it once.
    // Headings name the outcome their section then explains: not a restatement.
    const restated = findRestatedSentences(
      [draft.hook, withoutHeadings(draft.body)]
        .map(part => part.trim())
        .filter(Boolean)
        .join('\n\n'),
      {
        ignore: [
          ctx.account.name,
          ctx.account.company ?? '',
          ...nameWordsOf(analysis.message.subject),
          ...ctx.offerings.map(o => o.name)
        ]
      }
    )
    if (restated.length > 0) {
      const [pair] = restated
      problems.push(
        `"${pair!.again}" says again what "${pair!.first}" already said. Say the main message once, and give every paragraph something new.`
      )
    }
  }

  if (!skipped.has('retold_sequence')) {
    const limits = DEFAULT_REPETITION_LIMITS
    if (countSequenceOpenings(draft.body) > limits.sequenceOpenings) {
      problems.push(
        `It walks through the ${thing} step by step ("First…", "Then…", "Next…"). The ${thing} already shows the steps: say what they add up to for the reader, and point to the one or two moments worth watching for.`
      )
    }
    const retold = findRetoldCaptions(prose, analysis.visibleText)
    if (retold.length > limits.retoldCaptions) {
      problems.push(
        `It repeats ${retold.length} of the ${thing}'s captions word for word (${quoted(retold.slice(0, 3))}). Say what they add up to, in your own words.`
      )
    }
    // A video's own opening (its title card or a caption) is not the post's.
    const captionHook =
      kind === 'video'
        ? longestSharedRun(draft.hook, analysis.visibleText)
        : { length: 0, text: '' }
    if (captionHook.length >= CAPTION_HOOK_COPIED_WORDS) {
      problems.push(
        `The hook "${captionHook.text}" is the video's own caption. Open with your own take on what it means for the reader, not the video's words.`
      )
    }
    const noteWords = notes.trim().split(/\s+/).filter(Boolean).length
    if (noteWords >= NOTES_SCRIPT_WORDS) {
      const copied = longestSharedRun(prose, [notes])
      if (copied.length >= NOTES_COPIED_WORDS) {
        problems.push(
          `"${copied.text}" is the notes read out word for word. Use the notes as facts, in your own words.`
        )
      }
    }
    // A post is not the video's transcript: keep only its facts and figures.
    const checkSpeech = check.transcript?.trim() ?? ''
    const storedSpeech = analysis.transcript?.trim() ?? ''
    const transcript = checkSpeech || storedSpeech
    if (transcript) {
      const speechWords = transcript.split(/\s+/).length
      const hookCopied =
        speechWords >= TRANSCRIPT_SPEECH_WORDS
          ? longestSharedRun(draft.hook, [transcript])
          : { length: 0, text: '' }
      const copied = longestSharedRun(prose, [transcript])
      if (hookCopied.length >= TRANSCRIPT_HOOK_COPIED_WORDS) {
        problems.push(
          `The hook "${hookCopied.text}" is the video's own words. Open with your own take on what matters to the reader, not a line from the video.`
        )
      } else if (
        checkSpeech &&
        speechWords >= TRANSCRIPT_SPEECH_WORDS &&
        copied.length >= TRANSCRIPT_COPIED_WORDS
      ) {
        problems.push(
          `"${copied.text}" is what is said in the video, word for word. Say the idea in your own words, from your own angle; keep only its facts and figures.`
        )
      } else if (copied.length >= NOTES_COPIED_WORDS) {
        problems.push(
          `"${copied.text}" is the ${thing}'s voice-over read out word for word. Use what it says as evidence, and say what it means for the reader in your own words.`
        )
      }
    }
  }

  if (!skipped.has('repeated_wording')) {
    const repeated = findRepeatedWording(prose, {
      ignore: [
        ctx.account.name,
        ctx.account.company ?? '',
        ...nameWordsOf(analysis.message.subject),
        ...ctx.offerings.map(o => o.name)
      ],
      // What the post is about ("product recommendations") comes back.
      lenient: [analysis.message.subject]
    })
    const parts = [
      ...repeated.words
        .slice(0, 3)
        .map(w => `"${w.word}" ${w.count} times`),
      ...repeated.phrases.slice(0, 2).map(p => `"${p}" more than once`),
      ...repeated.openings
        .slice(0, 2)
        .map(o => `several sentences opening with "${o}"`)
    ]
    if (parts.length > 0) {
      problems.push(
        `It repeats itself: ${parts.join('; ')}. Vary the wording, or cut the repeats.`
      )
    }
  }

  // A demo's sample store, test order or sample offer is not the reader's
  // business: nor is its "15% off", said as if the product gave it.
  const lowerNotes = notes.toLowerCase()
  const sampleData = analysis.message.scaffolding
    .map(s => s.trim())
    .filter(s => s.length >= 2 && !lowerNotes.includes(s.toLowerCase()))
  const proseFigures = new Set(figuresIn(prose))
  const scaffolding = [
    ...sampleData
      .flatMap(sampleNamesOf)
      .filter(s => s.length >= 3 && wholeTermPattern(s).test(prose)),
    ...sampleData
      .flatMap(figuresIn)
      .filter(f => proseFigures.has(f) && !lowerNotes.includes(f))
  ].filter((s, i, all) => all.indexOf(s) === i)
  if (scaffolding.length > 0) {
    problems.push(
      `It names the demo's sample data (${quoted(scaffolding.slice(0, 3))}). Readers care about their own business, not the demo's: leave it out.`
    )
  }

  const asks = twoAsksIn(draft.cta)
  if (asks) {
    problems.push(
      `The call to action asks for two things ("${asks.question}" and "${asks.step}"). Keep one next step: the step when the media shows the author's own product, the question otherwise.`
    )
  }

  if (draft.formatId === 'linkedin.post') {
    if (!draft.cta.trim()) {
      problems.push(
        'It has no call to action. Close, in cta, with one next step that follows from the post: the action the call-to-action rules name, or a question the reader can answer from their own work.'
      )
    } else if (!showcase && !draft.cta.includes('?')) {
      problems.push(
        'It does not end on a question. Close, in cta, with one question the reader can answer from their own work, following from the post.'
      )
    }
    // A product the media demonstrates, grouped for a reader who skims: the
    // outcomes under headings, or the features as bullets, not paragraphs
    // that follow the video from one screen to the next.
    const structured =
      headingsOf(draft.body).length >= 2 ||
      listRunsOf(draft.body).reduce((n, run) => n + run.items.length, 0) >= 2
    if (
      demonstrating &&
      style === 'showcase' &&
      groups.length >= 2 &&
      !structured &&
      !skipped.has('feature_sheet')
    ) {
      problems.push(
        `It tells what the ${thing} demonstrates in running paragraphs. Lay it out for a reader who skims: one line leading in ("With <capability>, you can:"), then three to five lines that each open on a feature's name and a colon and say what it does and what that means for their business.`
      )
    }
  }

  // Tags the author writes into their own sentences are their style.
  const inText = hashtagsInText(prose).filter(
    tag => !wholeTermPattern(tag).test(authorText)
  )
  if (inText.length > 0) {
    problems.push(
      `${quoted(inText.slice(0, 4))} ${inText.length === 1 ? 'is' : 'are'} written into the text. Hashtags go only in the hashtags field, one per item, and the post adds them on a line of their own at the end: say it in words in the sentence.`
    )
  }

  const generic = draft.hashtags.filter(tag =>
    GENERIC_HASHTAGS.has(tag.toLowerCase())
  )
  if (!casual && generic.length > 0) {
    problems.push(
      `${quoted(generic.map(t => `#${t}`))} ${generic.length === 1 ? 'is' : 'are'} too general to reach anyone. Use hashtags for the post's subject, industry or readers.`
    )
  }
  if (
    demonstrating &&
    draft.hashtags.length > 0 &&
    message.subject.trim() &&
    !hashtagsNameSubject(draft.hashtags, message.subject)
  ) {
    problems.push(
      `None of the hashtags (${draft.hashtags.map(t => `#${t}`).join(' ')}) names what the post is about (${message.subject.trim()}). Lead with the capability or the product as people search for it, then the industry.`
    )
  }

  // A long compound made up for this post is followed by no one.
  const inUse = new Set(
    (check.analysis.hashtagsInUse ?? []).map(h => h.tag.toLowerCase())
  )
  const madeUp = draft.hashtags.filter(
    tag =>
      !inUse.has(tag.toLowerCase()) &&
      (tag.length > MADE_UP_HASHTAG_CHARS ||
        (tag.match(/\p{Ll}\p{Lu}/gu) ?? []).length + 1 > MADE_UP_HASHTAG_WORDS)
  )
  if (!casual && madeUp.length > 0) {
    problems.push(
      `${quoted(madeUp.map(t => `#${t}`))} ${madeUp.length === 1 ? 'is a hashtag' : 'are hashtags'} nobody follows. Use established tags people search for this topic and field${inUse.size > 0 ? ', from the hashtags in use listed with the media' : ''}.`
    )
  }

  if (isShort && !draft.title.trim()) {
    problems.push(
      'The video has no title. Give it one: what the viewer gets, in the words they would search.'
    )
  }
  if (isShort && !captionOf(draft)) {
    problems.push('There is no description to post with the video.')
  }
  return problems
}
