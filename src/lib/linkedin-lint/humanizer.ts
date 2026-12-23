import { classifyLinkedInHook } from '@/lib/linkedin-hooks/formulas'

/**
 * Deterministic LinkedIn Anti-AI Humanizer linter (Phase 4).
 * Zero model calls — runs purely in TypeScript and is strictly LinkedIn-only.
 *
 * Grounded in `.claude/skills/linkedin-humanizer/references/audit-ai-tells.md`.
 * Target quality: 0 severe issues and at most 5 mild issues.
 */

export type HumanizerSeverity = 'severe' | 'mild'

export type HumanizerCategory =
  | 'ai_vocab_density'
  | 'negative_parallelism'
  | 'hollow_triad'
  | 'announced_sincerity'
  | 'opening_quality'
  | 'closing_quality'
  | 'repetitive_structure'
  | 'unnatural_transition'
  | 'em_dash_density'
  | 'generic_motivation'
  | 'over_correction'
  | 'authenticity'
  | 'placeholder_forbidden'

export interface HumanizerIssue {
  code: string
  category: HumanizerCategory
  severity: HumanizerSeverity
  message: string
  match?: string
  paragraphIndex?: number
}

export interface HumanizerResult {
  severe: HumanizerIssue[]
  mild: HumanizerIssue[]
  all: HumanizerIssue[]
  passesTarget: boolean
  /** Deterministic 0–100 human-likeness score. */
  score: number
  paragraphDensity: Array<{ paragraphIndex: number; hits: number; terms: string[] }>
  needsHumanReview: string[]
  hookClassification: ReturnType<typeof classifyLinkedInHook>
  stats: {
    words: number
    paragraphs: number
    emDashes: number
    negativeParallelisms: number
    triads: number
    hasConcreteSpecific: boolean
  }
}

export interface HumanizerOptions {
  /** True when the author supplied a personal story/opinion for this post. */
  hasSuppliedPersonalStory?: boolean
  /** Allowed numeric/stat strings present in supplied sources. */
  suppliedFigures?: string[]
  /** Allow opening with a question without flagging mild opening warning. */
  allowQuestionOpener?: boolean
  /** Allow external links in the body without flagging. */
  allowBodyLink?: boolean
}

const MAX_MILD_ALLOWED = 5

const VOCAB_VERBS =
  /\b(?:leverag|utiliz|facilitat|streamlin|delv|navigat|unlock|harness|foster|cultivat|elevat|empower)(?:e|es|ed|ing|s)?\b/gi
const VOCAB_2026 =
  /\b(?:significant(?:ly)?|crucial(?:ly)?|notably|particularly|comprehensive|insights?|robust|landscape|nuanced|multifaceted|holistic|seamless|ecosystem)\b/gi
const ADVERB_FILLER =
  /\b(?:fundamentally|essentially|ultimately|arguably|certainly|definitely|undoubtedly)\b/gi
const ING_OPENER = /^[\s>*\-]*[A-Z][a-z]+ing\b[^.\n]{0,60},/
const NOMINALISATION =
  /\bthe \w+(?:tion|sion|ment|ance|ence|ization|isation) of\b/gi
const LINKEDIN_2026_LAYER =
  /\b(?:quietly|built different|load-bearing|doing the heavy lifting|let that sink in|that'?s the real story)\b/gi
const DECAYING_2024 =
  /\b(?:delve|delving|tapestry|realm|intricate|journey|paradigm)\b/gi

/** The seven negative-parallelism patterns. */
const NEGATIVE_PARALLELISM_PATTERNS: Array<{ code: string; regex: RegExp; label: string }> = [
  {
    code: 'np_not_just_its',
    regex: /\bnot just [^,.\n]{1,50},\s*(?:it'?s|they'?re)\s+[^.\n]{1,50}/gi,
    label: '"Not just X, it\'s Y"'
  },
  {
    code: 'np_isnt_about_its_about',
    regex: /\b(?:isn'?t|is not|wasn'?t|was not)\s+about\s+[^,.\n]{1,50}[,.;]\s*(?:it'?s|it is|it was)\s+about\s+[^.\n]{1,50}/gi,
    label: '"Isn\'t about X, it\'s about Y"'
  },
  {
    code: 'np_its_not_its',
    regex: /\bit'?s\s+not\s+[^,.\n]{1,45}[.,]\s*it'?s\s+[^.\n]{1,45}/gi,
    label: '"It\'s not X, it\'s Y"'
  },
  {
    code: 'np_not_x_but_y',
    regex: /\bnot\s+[a-z][a-z\s]{2,35},\s+but\s+[a-z][a-z\s]{2,40}/gi,
    label: '"Not X, but Y"'
  },
  {
    code: 'np_less_about_more_about',
    regex: /\bless\s+(?:about\s+)?[^,.\n]{1,40},\s*more\s+(?:about\s+)?[^.\n]{1,40}/gi,
    label: '"Less X, more Y"'
  },
  {
    code: 'np_stop_start',
    regex: /\bstop\s+[^,.\n]{2,40}[.,]\s*start\s+[^.\n]{2,40}/gi,
    label: '"Stop X, start Y"'
  },
  {
    code: 'np_forget_think',
    regex: /\b(?:forget|skip|ditch)\s+[^,.\n]{2,40}[.,]\s*(?:think|focus on|try|embrace)\s+[^.\n]{2,40}/gi,
    label: '"Forget X, focus on Y"'
  }
]

const ANNOUNCED_SINCERITY =
  /(?:^|\n)\s*[\s>*\-]*(?:let me be (?:honest|real|direct|clear)|i'?ll be (?:honest|real|direct)|honestly\?|honest (?:caveat|version|answer)|the honest (?:version|answer|truth) is|to be (?:direct|honest|transparent)|real talk|full transparency|can i be (?:honest|vulnerable)|not gonna lie|ngl|unpopular opinion:|confession:)/gi

const REVEAL_BRIDGE =
  /(?:^|\n)\s*(?:the (?:result|outcome|answer|lesson|catch|kicker|truth)\?|here'?s (?:what|how|why|the thing)\b|plot twist:)/gi

const UNNATURAL_TRANSITION =
  /\b(?:at the end of the day|when it comes to|in today'?s fast-paced world|in the age of ai|game[- ]changer|deep dive|needle[- ]moving|move the needle|paradigm shift|the hard truth is|the uncomfortable reality is)\b/gi

const GENERIC_MOTIVATION =
  /\b(?:believe in yourself|never give up|success is (?:a journey|not a destination)|trust the process|keep pushing|dream big|hustle harder|your network is your net worth|growth happens outside your comfort zone)\b/gi

const OPENING_TELLS: Array<{ code: string; regex: RegExp; msg: string; severity: HumanizerSeverity }> = [
  { code: 'open_in_todays', regex: /^["'“]?\s*in today'?s\b/i, msg: 'Opening starts with cliché "In today\'s…".', severity: 'mild' },
  { code: 'open_most_people', regex: /^["'“]?\s*most people don'?t realize\b/i, msg: 'Opening uses cliché "Most people don\'t realize…".', severity: 'mild' },
  { code: 'open_heres_hard_truth', regex: /^["'“]?\s*here'?s (?:a hard truth|what|how)\b/i, msg: 'Opening uses templated "Here\'s what/how/a hard truth" lead-in.', severity: 'mild' },
  { code: 'open_excited_announce', regex: /^["'“]?\s*i'?m (?:thrilled|excited|honored|humbled) to (?:announce|share)\b/i, msg: 'Press-release / humble-brag opener suppresses authenticity.', severity: 'severe' },
  { code: 'open_all_caps', regex: /^[A-Z0-9\s.,!?'":;-]{14,}$/, msg: 'All-caps opening line reads as clickbait.', severity: 'mild' }
]

const CLOSING_TELLS: Array<{ code: string; regex: RegExp; msg: string; severity: HumanizerSeverity }> = [
  { code: 'close_what_do_you_think', regex: /\bwhat (?:do you think|are your thoughts)\?/i, msg: 'Generic closing question ("What do you think?"). Tie the question to the post thesis.', severity: 'mild' },
  { code: 'close_thoughts', regex: /(?:^|\s)(?:thoughts\?|agree or disagree\?)\s*$/i, msg: 'Generic one-line closing prompt.', severity: 'mild' },
  { code: 'close_let_me_know', regex: /\blet me know in the comments\b/i, msg: 'Generic "let me know in the comments" CTA.', severity: 'mild' },
  { code: 'close_engagement_bait', regex: /\b(?:comment ["']?[a-z]{2,12}["']? (?:if|below|to get)|drop a \S+ if|tag someone who needs this)\b/i, msg: 'Engagement-bait / comment-gate CTA risks LinkedIn reach suppression.', severity: 'severe' }
]

/** Common abstract/adjective hollow triad pattern (e.g. "faster, cheaper, better"). */
const HOLLOW_TRIAD =
  /\b([a-z]{3,14}(?:er|ly|ive|al|ic|ed|ing)?),\s+([a-z]{3,14}(?:er|ly|ive|al|ic|ed|ing)?),?\s+(?:and\s+)?([a-z]{3,14}(?:er|ly|ive|al|ic|ed|ing)?)\b/gi

const STACCATO_STACK = /(?:^|\n)(?:[A-Z][a-z]+\.\s+){2,}[A-Z][a-z]+\.(?:\s|$)/gm
const ONE_WORD_PARA = /^[A-Z][a-z]{2,}\.$/
const PSEUDO_SOCRATIC = /\b(?:why|how)\?\s+(?:because|simple)\b/gi
const MY_TAKE_PLACEHOLDER = /\[\s*MY\s+TAKE[^\]]*\]/gi
const PERSONAL_EXPERIENCE_CLAIM =
  /\b(?:when i was|years ago i|last (?:week|month) (?:a|my) (?:client|customer|boss|team)|i lost \$?\d|my client told me)\b/i
const CONCRETE_SPECIFIC = /\b\d+(?:\.\d+)?%?\b|\b20\d{2}\b|[$€£₹]\s*\d|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/i
const BODY_URL = /https?:\/\/\S+/i

function splitParagraphs(text: string): string[] {
  return text
    .split(/\n{2,}/)
    .map(p => p.trim())
    .filter(Boolean)
}

function countSentenceWords(text: string): number[] {
  return text
    .split(/(?<=[.!?])\s+/)
    .map(s => s.split(/\s+/).filter(Boolean).length)
    .filter(n => n > 0)
}

function paragraphVocabHits(para: string): { hits: number; terms: string[] } {
  const found: string[] = []
  const collect = (regex: RegExp) => {
    const matches = para.match(regex)
    if (matches) found.push(...matches.map(m => m.trim().toLowerCase()))
  }
  collect(VOCAB_VERBS)
  collect(VOCAB_2026)
  collect(ADVERB_FILLER)
  collect(NOMINALISATION)
  collect(LINKEDIN_2026_LAYER)
  collect(DECAYING_2024)
  if (ING_OPENER.test(para)) found.push('ing-opener')
  return { hits: found.length, terms: Array.from(new Set(found)) }
}

/**
 * Runs the full deterministic LinkedIn humanizer audit on a draft.
 */
export function runLinkedInHumanizerLint(
  text: string,
  options: HumanizerOptions = {}
): HumanizerResult {
  const trimmed = text.trim()
  const issues: HumanizerIssue[] = []
  const needsHumanReview: string[] = []
  const paragraphs = splitParagraphs(trimmed)
  const words = trimmed.split(/\s+/).filter(Boolean).length
  const hookClassification = classifyLinkedInHook(trimmed)

  const add = (issue: HumanizerIssue) => {
    issues.push(issue)
  }

  // 1. Forbidden [MY TAKE] placeholders (severe!)
  const placeholderMatches = trimmed.match(MY_TAKE_PLACEHOLDER)
  if (placeholderMatches) {
    add({
      code: 'forbidden_my_take_placeholder',
      category: 'placeholder_forbidden',
      severity: 'severe',
      message: 'Remove [MY TAKE] placeholders; supply real context or flag for human review.',
      match: placeholderMatches[0]
    })
    needsHumanReview.push('Draft contained an unresolved [MY TAKE] placeholder.')
  }

  // 2. AI-tell vocabulary density per paragraph
  const paragraphDensity: HumanizerResult['paragraphDensity'] = []
  paragraphs.forEach((para, idx) => {
    const { hits, terms } = paragraphVocabHits(para)
    paragraphDensity.push({ paragraphIndex: idx, hits, terms })
    if (hits >= 3) {
      add({
        code: 'vocab_density_severe',
        category: 'ai_vocab_density',
        severity: 'severe',
        message: `Paragraph ${idx + 1} has ${hits} AI-vocabulary markers (${terms.slice(0, 4).join(', ')}). Rewrite plainly.`,
        paragraphIndex: idx
      })
    } else if (hits === 2) {
      add({
        code: 'vocab_density_mild',
        category: 'ai_vocab_density',
        severity: 'mild',
        message: `Paragraph ${idx + 1} has 2 AI-vocabulary markers (${terms.join(', ')}). Replace the weaker one.`,
        paragraphIndex: idx
      })
    }
  })

  // 3. Seven negative-parallelism patterns
  let negativeParallelisms = 0
  for (const np of NEGATIVE_PARALLELISM_PATTERNS) {
    const matches = trimmed.match(np.regex)
    if (matches) {
      negativeParallelisms += matches.length
      add({
        code: np.code,
        category: 'negative_parallelism',
        severity: negativeParallelisms >= 2 ? 'severe' : 'mild',
        message: `Negative-parallelism pattern ${np.label} detected — state the point directly.`,
        match: matches[0].slice(0, 80)
      })
    }
  }

  // 4. Hollow lists of three (ignore triads containing digits/dates)
  const triadMatches = (trimmed.match(HOLLOW_TRIAD) ?? []).filter(
    m => !/\d/.test(m)
  )
  const triads = triadMatches.length
  if (triads >= 3) {
    add({
      code: 'hollow_triad_excess',
      category: 'hollow_triad',
      severity: 'severe',
      message: `Found ${triads} adjective/abstract lists of three. Keep at most one concrete triad.`,
      match: triadMatches[0]
    })
  } else if (triads === 2) {
    add({
      code: 'hollow_triad_repeated',
      category: 'hollow_triad',
      severity: 'mild',
      message: 'Two lists of three detected — trim one to keep rhythm natural.',
      match: triadMatches[1]
    })
  }

  // 5. Announced-sincerity phrases
  const sincerityMatches = trimmed.match(ANNOUNCED_SINCERITY)
  if (sincerityMatches) {
    add({
      code: 'announced_sincerity',
      category: 'announced_sincerity',
      severity: sincerityMatches.length >= 2 ? 'severe' : 'mild',
      message: 'Remove announced sincerity ("let me be honest", "real talk", etc.) and state the fact plainly.',
      match: sincerityMatches[0].trim()
    })
  }

  // 6. Opening quality checks
  const firstLine = hookClassification.firstLine
  if (firstLine) {
    for (const rule of OPENING_TELLS) {
      if (rule.regex.test(firstLine)) {
        add({
          code: rule.code,
          category: 'opening_quality',
          severity: rule.severity,
          message: rule.msg,
          match: firstLine.slice(0, 80)
        })
      }
    }
    if (hookClassification.opensWithQuestion && !options.allowQuestionOpener) {
      add({
        code: 'open_question',
        category: 'opening_quality',
        severity: 'mild',
        message: 'Opening with a question underperforms on LinkedIn; consider moving the question to the close.',
        match: firstLine.slice(0, 80)
      })
    }
  }

  // 7. Closing quality checks
  const lastChunk = paragraphs[paragraphs.length - 1] ?? ''
  for (const rule of CLOSING_TELLS) {
    if (rule.regex.test(lastChunk)) {
      add({
        code: rule.code,
        category: 'closing_quality',
        severity: rule.severity,
        message: rule.msg,
        match: lastChunk.slice(0, 80)
      })
    }
  }

  // 8. Unnatural transitions & reveal bridges
  const revealMatches = trimmed.match(REVEAL_BRIDGE)
  if (revealMatches) {
    add({
      code: 'reveal_bridge',
      category: 'unnatural_transition',
      severity: 'mild',
      message: 'Replace reveal bridge ("The result?", "Plot twist:", "Here\'s what") with a plain sentence.',
      match: revealMatches[0].trim()
    })
  }
  const transitionMatches = trimmed.match(UNNATURAL_TRANSITION)
  if (transitionMatches) {
    add({
      code: 'unnatural_transition',
      category: 'unnatural_transition',
      severity: transitionMatches.length >= 2 ? 'severe' : 'mild',
      message: `Cliché transition phrase detected ("${transitionMatches[0]}").`,
      match: transitionMatches[0]
    })
  }
  const pseudoMatches = trimmed.match(PSEUDO_SOCRATIC)
  if (pseudoMatches) {
    add({
      code: 'pseudo_socratic',
      category: 'unnatural_transition',
      severity: 'mild',
      message: 'Avoid pseudo-Socratic "Why? Because…" filler.',
      match: pseudoMatches[0]
    })
  }

  // 9. Repetitive structure detection
  const staccatoMatches = trimmed.match(STACCATO_STACK)
  if (staccatoMatches) {
    add({
      code: 'staccato_stack',
      category: 'repetitive_structure',
      severity: 'mild',
      message: 'Staccato fragment stack ("Short. Punchy. Done.") sounds templated.',
      match: staccatoMatches[0].trim()
    })
  }
  const oneWordParas = paragraphs.filter(p => ONE_WORD_PARA.test(p))
  if (oneWordParas.length >= 2) {
    add({
      code: 'one_word_paragraphs',
      category: 'repetitive_structure',
      severity: 'mild',
      message: `Found ${oneWordParas.length} one-word paragraphs; keep standalone punch words rare.`,
      match: oneWordParas[0]
    })
  }
  if (paragraphs.length >= 4) {
    const lineCounts = paragraphs.map(p => p.split('\n').length)
    if (new Set(lineCounts).size === 1 && lineCounts[0]! >= 3) {
      add({
        code: 'uniform_paragraphs',
        category: 'repetitive_structure',
        severity: 'mild',
        message: 'Every paragraph has the same line count — vary rhythm naturally.'
      })
    }
  }
  const sentLens = countSentenceWords(trimmed)
  if (sentLens.length >= 6) {
    const avg = sentLens.reduce((a, b) => a + b, 0) / sentLens.length
    const variance =
      sentLens.reduce((sum, n) => sum + (n - avg) ** 2, 0) / sentLens.length
    if (Math.sqrt(variance) < 2.2) {
      add({
        code: 'flat_sentence_length',
        category: 'repetitive_structure',
        severity: 'mild',
        message: 'Sentences are nearly identical in length; vary pace where the idea turns.'
      })
    }
    // Mechanical short/long seesaw
    let alternations = 0
    for (let i = 2; i < sentLens.length; i++) {
      const a = sentLens[i - 2]! < 9
      const b = sentLens[i - 1]! < 9
      const c = sentLens[i]! < 9
      if (a !== b && b !== c) alternations++
    }
    if (alternations >= 4) {
      add({
        code: 'mechanical_seesaw',
        category: 'repetitive_structure',
        severity: 'mild',
        message: 'Mechanical short/long sentence alternation feels overly edited.'
      })
    }
  }

  // 10. Em-dash density (1–2 natural em dashes allowed; excess flagged)
  const emDashes = (trimmed.match(/\u2014/g) ?? []).length
  const maxAllowedEmDashes = Math.max(2, Math.ceil(words / 100))
  if (emDashes > maxAllowedEmDashes) {
    add({
      code: 'em_dash_excess',
      category: 'em_dash_density',
      severity: emDashes >= maxAllowedEmDashes + 2 ? 'severe' : 'mild',
      message: `${emDashes} em dashes in ${words} words (aim for ≤${maxAllowedEmDashes}). Replace excess with commas or colons.`
    })
  }

  // 11. Generic motivational language
  const motMatches = trimmed.match(GENERIC_MOTIVATION)
  if (motMatches) {
    add({
      code: 'generic_motivation',
      category: 'generic_motivation',
      severity: 'mild',
      message: `Generic motivational phrasing ("${motMatches[0]}") dilutes authority.`,
      match: motMatches[0]
    })
  }

  // 12. External link penalty check (unless explicitly allowed)
  if (!options.allowBodyLink && BODY_URL.test(trimmed)) {
    add({
      code: 'body_external_link',
      category: 'opening_quality',
      severity: 'mild',
      message: 'External link inside LinkedIn post body may suppress reach; consider placing it in the first comment.'
    })
  }

  // 13. Over-correction protection (flat/scrubbed, zero specifics)
  const hasConcreteSpecific = CONCRETE_SPECIFIC.test(trimmed)
  if (words >= 80 && !hasConcreteSpecific) {
    add({
      code: 'missing_concrete_specifics',
      category: 'over_correction',
      severity: 'mild',
      message: 'Post has no dates, figures, or concrete anchors — over-scrubbed prose can read flat.'
    })
  }

  // 14. Authenticity guard — flag potential fabricated personal experience
  if (
    options.hasSuppliedPersonalStory === false &&
    PERSONAL_EXPERIENCE_CLAIM.test(trimmed)
  ) {
    add({
      code: 'unverified_personal_story',
      category: 'authenticity',
      severity: 'severe',
      message: 'Personal anecdote detected without a supplied personal story — verify or remove before approval.'
    })
    needsHumanReview.push('Confirm or supply the personal anecdote referenced in this draft.')
  }

  // Check unverified numeric stats when suppliedFigures list is explicitly provided
  if (options.suppliedFigures) {
    const allowedSet = new Set(options.suppliedFigures.map(f => f.toLowerCase()))
    const foundStats = trimmed.match(/\b\d+(?:\.\d+)?%|\$\d[\d,.]*/g) ?? []
    const unbacked = foundStats.filter(s => !allowedSet.has(s.toLowerCase()))
    if (unbacked.length > 0) {
      add({
        code: 'unverified_statistic',
        category: 'authenticity',
        severity: 'severe',
        message: `Statistic(s) not found in supplied evidence: ${Array.from(new Set(unbacked)).join(', ')}.`,
        match: unbacked[0]
      })
      needsHumanReview.push(`Verify statistic(s): ${Array.from(new Set(unbacked)).join(', ')}.`)
    }
  }

  const severe = issues.filter(i => i.severity === 'severe')
  const mild = issues.filter(i => i.severity === 'mild')
  const score = Math.max(0, Math.min(100, 100 - severe.length * 20 - mild.length * 5))

  return {
    severe,
    mild,
    all: issues,
    passesTarget: severe.length === 0 && mild.length <= MAX_MILD_ALLOWED,
    score,
    paragraphDensity,
    needsHumanReview: Array.from(new Set(needsHumanReview)),
    hookClassification,
    stats: {
      words,
      paragraphs: paragraphs.length,
      emDashes,
      negativeParallelisms,
      triads,
      hasConcreteSpecific
    }
  }
}
