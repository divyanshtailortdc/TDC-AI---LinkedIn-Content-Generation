/**
 * Complete F1–F20 LinkedIn Hook Formula taxonomy, deterministic classifier,
 * goal-based selector, and diversity metrics.
 *
 * Grounded in `.claude/references/hook-formulas.md`. Pure TypeScript with no
 * server/DB imports so analytics, ideation, drafting, lint, and tests share it.
 */

export const HOOK_FORMULA_IDS = [
  'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10',
  'F11', 'F12', 'F13', 'F14', 'F15', 'F16', 'F17', 'F18', 'F19', 'F20'
] as const

export type HookFormulaId = (typeof HOOK_FORMULA_IDS)[number]
export type HookEngagementGoal = 'comments' | 'reposts' | 'likes' | 'saves'

export interface HookFormulaSpec {
  id: HookFormulaId
  name: string
  category: 'thought_leadership' | 'short_emotional' | 'structural'
  primaryGoal: HookEngagementGoal
  secondaryGoals: HookEngagementGoal[]
  skeleton: string
  whyItWorks: string
  topicTypes: string[]
  reachNote2026: string
  /** True only when the formula itself is structurally a question opener. */
  isQuestionOpener: boolean
  /** Avoid putting in default rotation (e.g. comment-gate risk or spammy feel). */
  restrictedInDefaultRotation: boolean
  /** Deterministic detection cues scored against the post opener & body. */
  cuePatterns: RegExp[]
}

export const HOOK_FORMULAS: Record<HookFormulaId, HookFormulaSpec> = {
  F1: {
    id: 'F1',
    name: 'Platform Risk Anaphora',
    category: 'thought_leadership',
    primaryGoal: 'reposts',
    secondaryGoals: ['comments'],
    skeleton: '{Platform 1} can {risk}. {Platform 2} can {risk}. You do not own {asset}.',
    whyItWorks: 'Loss aversion stacked with escalating specificity before a concrete reframe.',
    topicTypes: ['platform_risk', 'category_argument', 'distribution'],
    reachNote2026: 'Use at most one repetition/contrast move per post; lead with a specific number when available.',
    isQuestionOpener: false,
    restrictedInDefaultRotation: false,
    cuePatterns: [/\b(?:can (?:restrict|shadowban|throttle|ban|cut)|you don'?t own|renting attention|rented land)\b/i]
  },
  F2: {
    id: 'F2',
    name: 'R.I.P. Category Obituary',
    category: 'thought_leadership',
    primaryGoal: 'reposts',
    secondaryGoals: ['comments'],
    skeleton: 'R.I.P. {old category/play}. Cause of death: {specific mechanism + evidence}.',
    whyItWorks: 'Status threat plus relief — reframes feeling behind as the game changing.',
    topicTypes: ['industry_shift', 'obituary', 'era_ending'],
    reachNote2026: 'Pair with dated evidence; avoid stacking a second "not X, it is Y" contrast.',
    isQuestionOpener: false,
    restrictedInDefaultRotation: false,
    cuePatterns: [/\b(?:r\.?i\.?p\.?\s|cause of death:|is dead\b|era of .+ is over)\b/i]
  },
  F3: {
    id: 'F3',
    name: 'Year-over-Year Pivot',
    category: 'thought_leadership',
    primaryGoal: 'likes',
    secondaryGoals: ['comments'],
    skeleton: 'In {last year}, {benchmark}. In {this year}, {pivot/goal}. {First concrete number}.',
    whyItWorks: 'Clean two-line contrast anchored in time and numbers.',
    topicTypes: ['recap', 'pivot', 'benchmark', 'growth'],
    reachNote2026: 'Number-first opener lifts expands; skip "Here is what changed" on line 3.',
    isQuestionOpener: false,
    restrictedInDefaultRotation: false,
    cuePatterns: [/\bin\s+20\d{2}\b[\s\S]{0,120}\bin\s+20\d{2}\b/i, /\b(?:last year|a year ago)[\s\S]{0,80}\b(?:this year|today)\b/i]
  },
  F4: {
    id: 'F4',
    name: 'Time-Anchor Confession',
    category: 'thought_leadership',
    primaryGoal: 'comments',
    secondaryGoals: ['likes'],
    skeleton: '{N} {days/months/years} ago, I stopped {behavior}. {Concrete consequence + number}.',
    whyItWorks: 'Specific dated change plus an honest cost feels earned without false vulnerability.',
    topicTypes: ['personal_lesson', 'process_change', 'failure'],
    reachNote2026: 'Never prepend "Let me be honest" or "Confession:" — state the dated moment plainly.',
    isQuestionOpener: false,
    restrictedInDefaultRotation: false,
    cuePatterns: [/^\s*\d+\s+(?:day|week|month|year)s?\s+ago,?\s+i\s+(?:stopped|quit|dropped|changed|killed|cut)\b/i, /\bi stopped .{3,45}\.\s/i]
  },
  F5: {
    id: 'F5',
    name: 'Self-Proving Meta',
    category: 'thought_leadership',
    primaryGoal: 'saves',
    secondaryGoals: ['reposts'],
    skeleton: 'This post is proof that {claim} works — {specific mechanism shown right here}.',
    whyItWorks: 'The artifact itself demonstrates the thesis instead of merely arguing it.',
    topicTypes: ['build_in_public', 'product_demo', 'framework'],
    reachNote2026: 'Only use when the post literally fulfills its own promise.',
    isQuestionOpener: false,
    restrictedInDefaultRotation: false,
    cuePatterns: [/\bthis post is (?:proof|an example|how)\b/i, /\byou'?re reading .{0,30}proof\b/i]
  },
  F6: {
    id: 'F6',
    name: 'Comment-Gate Lead Magnet',
    category: 'thought_leadership',
    primaryGoal: 'comments',
    secondaryGoals: ['saves'],
    skeleton: 'We built {concrete deliverable with number}. Reply if you want the breakdown.',
    whyItWorks: 'High utility when backed by a real deliverable; risky if phrased as engagement bait.',
    topicTypes: ['resource', 'template', 'playbook'],
    reachNote2026: 'Restricted: avoid "comment X to get Y" phrasing (LinkedIn March 2026 authenticity update).',
    isQuestionOpener: false,
    restrictedInDefaultRotation: true,
    cuePatterns: [/\bcomment\s+["']?[a-z0-9]{2,15}["']?\s+(?:below|and i'?ll|to get)\b/i, /\bdm me\s+["']?[a-z0-9]+/i]
  },
  F7: {
    id: 'F7',
    name: 'Odd-Precision Money Ledger',
    category: 'thought_leadership',
    primaryGoal: 'saves',
    secondaryGoals: ['reposts'],
    skeleton: '{Exact amount, e.g. $873.47 or 41%} spent on {specific thing}. Here is the breakdown:',
    whyItWorks: 'Odd-precision figures signal real receipts and trigger saves/screenshots.',
    topicTypes: ['case_study', 'economics', 'build_log', 'business_lesson'],
    reachNote2026: 'Strongest 2026 opener signal — real supplied figures only, never fabricated.',
    isQuestionOpener: false,
    restrictedInDefaultRotation: false,
    cuePatterns: [/[$€£₹]\s*\d[\d,]*(?:\.\d{1,2})?/, /\b\d+(?:\.\d+)?%\s+(?:of|drop|lift|cut|higher|lower|more|less)\b/i]
  },
  F8: {
    id: 'F8',
    name: 'Paid-vs-Free Reversal',
    category: 'thought_leadership',
    primaryGoal: 'saves',
    secondaryGoals: ['reposts'],
    skeleton: 'People charge {$X} for {framework/insight}. The whole process is {N} steps:',
    whyItWorks: 'Value compression gives readers an immediate save-worthy reference.',
    topicTypes: ['educational', 'practical_guide', 'playbook'],
    reachNote2026: 'Must deliver genuinely concrete steps, not generic bullet advice.',
    isQuestionOpener: false,
    restrictedInDefaultRotation: false,
    cuePatterns: [/\b(?:charge|pay|cost)s?\s+[$€£₹]?\d[\d,]*\s+for\b/i, /\bfor free\b[\s\S]{0,60}\bsteps?\b/i]
  },
  F9: {
    id: 'F9',
    name: 'Curiosity-Gap Teaser',
    category: 'thought_leadership',
    primaryGoal: 'comments',
    secondaryGoals: ['likes'],
    skeleton: '{Unexpected concrete observation}. It took {time/attempt} to see why.',
    whyItWorks: 'Creates a tight open loop that must pay off within 2 lines.',
    topicTypes: ['surprise', 'discovery', 'observation'],
    reachNote2026: 'Pay off within 2 lines; avoid cliché teasers like "what nobody tells you".',
    isQuestionOpener: false,
    restrictedInDefaultRotation: false,
    cuePatterns: [/\btook (?:me|us) \d+ (?:days|weeks|months|years) to (?:notice|see|realize)\b/i, /\bturns out\b/i]
  },
  F10: {
    id: 'F10',
    name: 'Contrarian + Historical Receipts',
    category: 'thought_leadership',
    primaryGoal: 'comments',
    secondaryGoals: ['reposts'],
    skeleton: '{Widely accepted advice} fails when {specific condition}. Look at {dated receipt}.',
    whyItWorks: 'Challenges consensus with evidence rather than outrage.',
    topicTypes: ['contrarian', 'industry_insight', 'debate'],
    reachNote2026: 'Receipts must be verified; never manufacture contrarian hot takes.',
    isQuestionOpener: false,
    restrictedInDefaultRotation: false,
    cuePatterns: [/\b(?:everyone says|common advice|most teams assume|conventional wisdom)\b/i, /\bunpopular (?:take|view)\b/i]
  },
  F11: {
    id: 'F11',
    name: 'Emotional Cold-Open',
    category: 'short_emotional',
    primaryGoal: 'likes',
    secondaryGoals: ['comments'],
    skeleton: '{In-medias-res scene with exact moment, time, or line spoken}.',
    whyItWorks: 'Drops the reader straight into a real scene with stakes.',
    topicTypes: ['personal_lesson', 'story', 'turning_point'],
    reachNote2026: 'Use ONLY when grounded in a real supplied story; never fabricate scenes.',
    isQuestionOpener: false,
    restrictedInDefaultRotation: false,
    cuePatterns: [/^["“][^"”]{10,90}["”]/, /\bat \d{1,2}:\d{2}\s*(?:am|pm)\b/i, /\bon a (?:monday|tuesday|wednesday|thursday|friday) (?:morning|afternoon|night)\b/i]
  },
  F12: {
    id: 'F12',
    name: 'Permission Slip',
    category: 'short_emotional',
    primaryGoal: 'comments',
    secondaryGoals: ['likes'],
    skeleton: 'You do not need {pressured expectation} to {real outcome}.',
    whyItWorks: 'Relieves unnecessary guilt for a specific segment of practitioners.',
    topicTypes: ['encouragement', 'audience_empathy', 'perspective'],
    reachNote2026: 'Anchor to a concrete practice or trade-off, not generic motivation.',
    isQuestionOpener: false,
    restrictedInDefaultRotation: false,
    cuePatterns: [/\byou (?:don'?t|do not) need (?:to )?\b/i, /\bit'?s (?:okay|fine) (?:to|if)\b/i]
  },
  F13: {
    id: 'F13',
    name: 'Bait-and-Switch Reversal',
    category: 'short_emotional',
    primaryGoal: 'likes',
    secondaryGoals: ['comments'],
    skeleton: '{Apparent bad news headline}. {Line 2: the surprising positive reality}.',
    whyItWorks: 'Brief tension followed by genuine relief keeps readers past the fold.',
    topicTypes: ['policy_change', 'announcement', 'update'],
    reachNote2026: 'Keep the reversal authentic and immediate; avoid clickbait exaggeration.',
    isQuestionOpener: false,
    restrictedInDefaultRotation: false,
    cuePatterns: [/\bwe (?:cut|dropped|removed|lost|killed)\b[\s\S]{0,80}\band\s+(?:it|our|results?|revenue|output)\b/i]
  },
  F14: {
    id: 'F14',
    name: 'Named Gratitude / Tribute',
    category: 'short_emotional',
    primaryGoal: 'reposts',
    secondaryGoals: ['likes'],
    skeleton: '{Specific lesson or moment} from working with {real named person/team}.',
    whyItWorks: 'Credit and specificity travel further than self-promotion.',
    topicTypes: ['team', 'customer_spotlight', 'community'],
    reachNote2026: 'Only name real people/partners present in supplied context.',
    isQuestionOpener: false,
    restrictedInDefaultRotation: false,
    cuePatterns: [/\b(?:thank you to|grateful to|shoutout to|learned from)\s+[A-Z][a-z]+/i]
  },
  F15: {
    id: 'F15',
    name: 'Explain-to-Kids Simplification',
    category: 'short_emotional',
    primaryGoal: 'saves',
    secondaryGoals: ['reposts'],
    skeleton: '{Complex term} explained in {N} plain words: {analogy}.',
    whyItWorks: 'Removes jargon barriers and earns bookmark saves.',
    topicTypes: ['educational', 'explainer', 'glossary'],
    reachNote2026: 'Concrete everyday analogies beat abstract textbook definitions.',
    isQuestionOpener: false,
    restrictedInDefaultRotation: false,
    cuePatterns: [/\bexplained (?:simply|in plain|like you'?re|in \d+ lines?)\b/i, /\bin plain english:/i]
  },
  F16: {
    id: 'F16',
    name: 'Status-Strip Humility',
    category: 'short_emotional',
    primaryGoal: 'likes',
    secondaryGoals: ['comments'],
    skeleton: '{Senior role/milestone}, and I still {humble real mistake/gap}.',
    whyItWorks: 'Trades distance for relatability when backed by a real fact.',
    topicTypes: ['leadership', 'personal_lesson', 'culture'],
    reachNote2026: 'Avoid humble-brag phrasing ("honored to announce").',
    isQuestionOpener: false,
    restrictedInDefaultRotation: false,
    cuePatterns: [/\bi still (?:get|miss|struggle|forget|mess up)\b/i, /\bafter \d+ years,? i still\b/i]
  },
  F17: {
    id: 'F17',
    name: 'Controlled A/B Anecdote',
    category: 'structural',
    primaryGoal: 'comments',
    secondaryGoals: ['saves'],
    skeleton: '{Action A} -> {outcome A}. Identical action, one variable changed -> {outcome B}.',
    whyItWorks: 'Controlled comparison reads as evidence rather than opinion.',
    topicTypes: ['experiment', 'case_study', 'problem_solution'],
    reachNote2026: 'The two cases must differ by exactly one variable; skip extra contrast slogans.',
    isQuestionOpener: false,
    restrictedInDefaultRotation: false,
    cuePatterns: [/\bsame\s+[\w\s]{2,25}\.\s*same\s+[\w\s]{2,25}\./i, /\bonly (?:variable|difference) (?:was|is)\b/i]
  },
  F18: {
    id: 'F18',
    name: 'False-Binary Dissolve',
    category: 'structural',
    primaryGoal: 'comments',
    secondaryGoals: ['reposts'],
    skeleton: 'Teams reach for {Option A} or {Option B}. Both fail for the same reason: {flaw}. Third option: {C}.',
    whyItWorks: 'Names real options practitioners try, earning credibility for the synthesis.',
    topicTypes: ['strategy', 'problem_solution', 'framework'],
    reachNote2026: 'Do not open with "A or B?" question; avoid pairing with F20 in the same post.',
    isQuestionOpener: false,
    restrictedInDefaultRotation: false,
    cuePatterns: [/\bboth fail for the same reason\b/i, /\bthird option\b/i, /\beveryone reaches for one of two\b/i]
  },
  F19: {
    id: 'F19',
    name: 'Anecdote-Meets-Evidence Bridge',
    category: 'structural',
    primaryGoal: 'saves',
    secondaryGoals: ['comments'],
    skeleton: '{Small concrete observation}. The data backs it up: -> {fact 1} -> {fact 2} -> {fact 3}.',
    whyItWorks: 'Observation earns attention; sourced evidence earns belief and saves.',
    topicTypes: ['trending_analysis', 'industry_insight', 'data'],
    reachNote2026: 'Only use real sourced figures; plain bridge beats "Here is what the data says".',
    isQuestionOpener: false,
    restrictedInDefaultRotation: false,
    cuePatterns: [/(?:^|\n)[→•-]\s+[^\n]*\d+%?[^\n]*\n[→•-]\s+[^\n]*\d+/m, /\bturns out it was measured\b/i]
  },
  F20: {
    id: 'F20',
    name: 'Diverging-Curves Close',
    category: 'structural',
    primaryGoal: 'reposts',
    secondaryGoals: ['saves'],
    skeleton: '{Approach A} compounds/shrinks over time. {Approach B} does the opposite. Month 1 vs Month 6.',
    whyItWorks: 'Two opposite trajectories anchored to a timeline create a quotable close.',
    topicTypes: ['strategy', 'business_lesson', 'compounding'],
    reachNote2026: 'Counts as the post\'s single allowed contrast; anchor with a concrete timeline.',
    isQuestionOpener: false,
    restrictedInDefaultRotation: false,
    cuePatterns: [/\bmonth (?:one|1)\b[\s\S]{0,60}\bmonth (?:six|6|twelve|12)\b/i, /\byear (?:one|1)\b[\s\S]{0,60}\byear (?:two|2|three|3)\b/i]
  }
}

export const ALL_HOOK_FORMULAS: HookFormulaSpec[] = HOOK_FORMULA_IDS.map(
  id => HOOK_FORMULAS[id]
)

export interface HookClassification {
  formulaId: HookFormulaId | 'unclassified'
  formulaName: string
  confidence: 'high' | 'medium' | 'low'
  matchedCues: string[]
  opensWithQuestion: boolean
  firstLine: string
}

/** Extracts the opening line of a LinkedIn post (trimmed, non-empty). */
export function extractOpeningLine(text: string): string {
  return (
    text
      .split(/\r?\n/)
      .map(line => line.trim())
      .find(Boolean) ?? ''
  )
}

/** True if the opening sentence ends with a question mark (not just a mid-body CTA). */
export function opensWithQuestionLine(text: string): boolean {
  const first = extractOpeningLine(text)
  if (!first) return false
  const firstSentence = first.split(/(?<=[.!?])\s+/)[0] ?? first
  return firstSentence.trim().endsWith('?')
}

/**
 * Deterministically classifies a LinkedIn post's opening & structural pattern
 * against F1–F20 detection cues. Zero model calls.
 */
export function classifyLinkedInHook(text: string): HookClassification {
  const firstLine = extractOpeningLine(text)
  const opensWithQuestion = opensWithQuestionLine(text)
  const head = text.slice(0, 650)

  let best: { spec: HookFormulaSpec; score: number; cues: string[] } | null = null

  for (const spec of ALL_HOOK_FORMULAS) {
    const matched: string[] = []
    let score = 0
    for (const pattern of spec.cuePatterns) {
      const hitInHead = head.match(pattern)
      if (hitInHead) {
        matched.push(hitInHead[0].slice(0, 60))
        score += 2
        continue
      }
      const hitInFull = text.match(pattern)
      if (hitInFull) {
        matched.push(hitInFull[0].slice(0, 60))
        score += 1
      }
    }
    if (score > 0 && (!best || score > best.score)) {
      best = { spec, score, cues: matched }
    }
  }

  if (!best) {
    return {
      formulaId: 'unclassified',
      formulaName: opensWithQuestion ? 'Question Opener' : 'Direct Statement',
      confidence: 'low',
      matchedCues: opensWithQuestion ? ['opening question'] : [],
      opensWithQuestion,
      firstLine
    }
  }

  return {
    formulaId: best.spec.id,
    formulaName: best.spec.name,
    confidence: best.score >= 3 ? 'high' : best.score === 2 ? 'medium' : 'low',
    matchedCues: best.cues,
    opensWithQuestion,
    firstLine
  }
}

const GOAL_OBJECTIVE_TO_HOOK_GOAL: Record<string, HookEngagementGoal> = {
  engagement: 'comments',
  community: 'comments',
  collabs: 'comments',
  awareness: 'reposts',
  thought_leadership: 'reposts',
  brand_awareness: 'reposts',
  grow_audience: 'reposts',
  educate: 'saves',
  authority: 'saves',
  lead_gen: 'saves',
  lead_generation: 'saves',
  promote: 'saves',
  trust: 'likes',
  culture: 'likes',
  recruiting: 'likes',
  entertain: 'likes'
}

/**
 * Selects diverse LinkedIn hook formulas suited to a goal objective while
 * avoiding recently used formulas. Question-based openings and restricted
 * comment-gate formulas are excluded from the default rotation.
 */
export function selectHookFormulasForGoal(
  goalObjective: string | null | undefined,
  recentFormulaIds: readonly string[] = [],
  options: {
    count?: number
    includeRestricted?: boolean
    allowQuestionOpeners?: boolean
  } = {}
): HookFormulaSpec[] {
  const count = Math.max(1, options.count ?? 4)
  const targetGoal: HookEngagementGoal =
    GOAL_OBJECTIVE_TO_HOOK_GOAL[(goalObjective ?? '').toLowerCase()] ?? 'comments'

  const recentCounts = new Map<string, number>()
  for (const id of recentFormulaIds) {
    recentCounts.set(id, (recentCounts.get(id) ?? 0) + 1)
  }

  const eligible = ALL_HOOK_FORMULAS.filter(spec => {
    if (!options.includeRestricted && spec.restrictedInDefaultRotation) return false
    if (!options.allowQuestionOpeners && spec.isQuestionOpener) return false
    return true
  })

  return eligible
    .slice()
    .sort((a, b) => {
      const aMatch =
        a.primaryGoal === targetGoal ? 2 : a.secondaryGoals.includes(targetGoal) ? 1 : 0
      const bMatch =
        b.primaryGoal === targetGoal ? 2 : b.secondaryGoals.includes(targetGoal) ? 1 : 0
      const aRecency = recentCounts.get(a.id) ?? 0
      const bRecency = recentCounts.get(b.id) ?? 0
      if (aRecency !== bRecency) return aRecency - bRecency
      if (aMatch !== bMatch) return bMatch - aMatch
      return a.id.localeCompare(b.id)
    })
    .slice(0, count)
}

/** Computes hook formula diversity across a batch of posts. */
export function measureHookDiversity(formulaIds: readonly string[]): {
  total: number
  unique: number
  diversityRatio: number
  repeated: Array<{ formulaId: string; count: number }>
} {
  const total = formulaIds.length
  if (total === 0) {
    return { total: 0, unique: 0, diversityRatio: 1, repeated: [] }
  }
  const counts = new Map<string, number>()
  for (const id of formulaIds) {
    counts.set(id, (counts.get(id) ?? 0) + 1)
  }
  const repeated = Array.from(counts.entries())
    .filter(([, c]) => c > 1)
    .map(([formulaId, count]) => ({ formulaId, count }))
    .sort((a, b) => b.count - a.count)

  return {
    total,
    unique: counts.size,
    diversityRatio: Number((counts.size / total).toFixed(2)),
    repeated
  }
}
