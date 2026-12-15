import { phraseWords } from '~/lib/diversity/phrases'
import type { PatternRule } from './patterns'
import {
  CATEGORY_SURFACES,
  EMPTY_EVIDENCE,
  type LearningSignalKind,
  type LearningSurface,
  type PreferenceCategory,
  type PreferenceData,
  type PreferenceEvidence,
  type PreferenceOrigin,
  type PreferenceStatus
} from './types'

/**
 * How feedback becomes preferences, decided in code so the model never has
 * the last word: what the model proposes (./distill) and what the patterns
 * count (./patterns) are merged into the stored preferences here. Pure.
 *
 * The rules:
 * - a preference is followed (active) once feedback on two different pieces
 *   supports it, or once the author said it as a general rule in words
 *   ("never…", "always…", "stop…");
 * - with less, it waits as a candidate; one from the author's own words is
 *   shown softly meanwhile (./render), one from a single edit is not shown;
 * - feedback the model judged to be about one piece only is never learned;
 * - what the author turned off is never proposed again, and what they wrote
 *   or edited themselves is never rewritten or retired by learning;
 * - a learned preference that later feedback goes against as often as it was
 *   supported is retired; one not seen for long goes stale.
 */

export interface StoredPreference {
  id: string
  key: string | null
  category: PreferenceCategory
  rule: string
  origin: PreferenceOrigin
  status: PreferenceStatus
  surfaces: LearningSurface[]
  platforms: string[]
  data: PreferenceData
  evidence: PreferenceEvidence
  support: number
  contradictions: number
  fromWords: boolean
  userEdited: boolean
  lastEvidenceAt: Date | null
  createdAt: Date
}

/** A signal as merging reads it. */
export interface MergeSignal {
  id: string
  kind: LearningSignalKind
  subjectId: string | null
  note: string | null
  before?: string | null
  after?: string | null
}

/** What the model proposed (./distill), with its labels resolved to ids. */
export interface Proposal {
  /** The existing preference it confirms or refines, if any. */
  existingId: string | null
  category: PreferenceCategory
  rule: string
  signalIds: string[]
  /** The author stated it as a general rule. */
  explicit: boolean
  surfaces: LearningSurface[]
  platforms: string[]
  contradicts: string[]
}

export interface MergeResult {
  /** Rows to insert (no id) or update (with id). */
  upserts: Array<Omit<StoredPreference, 'id' | 'createdAt'> & { id?: string }>
  deleteIds: string[]
}

/** Feedback in words that says it holds beyond this one piece. */
export const GENERAL_CUE =
  /\b(?:always|never|stop|avoid|no more|from now on|in future|going forward|every (?:post|time|piece|blog)|any (?:post|more)|all (?:posts|my posts|our posts)|(?:don['’]t|do not|dont) (?:ever|use|write|start|open|say|add|put|mention|make)|i (?:hate|prefer|like|love|don['’]t like|do not like|want)|we (?:prefer|never|always|don['’]t|do not)|too (?:salesy|formal|casual|long|short|generic|corporate|robotic|cheesy|pushy|wordy|stiff|hypey|promotional))\b/i

/** Active once this many different pieces support it. */
export const MIN_SUPPORT = 2
/** At most this many learned preferences are followed; the weakest wait. */
export const MAX_ACTIVE_LEARNED = 15
const CANDIDATE_STALE_DAYS = 120
const ACTIVE_STALE_DAYS = 240
const MAX_EXAMPLES = 3
const MAX_RULE_CHARS = 220

/** A rule as prompts and the page show it, or null when it is unusable. */
export function cleanRule(text: string): string | null {
  const rule = text
    .replace(/\s+/g, ' ')
    .replace(/^["'“‘\-•*\s]+|["'”’\s]+$/g, '')
    .trim()
  if (rule.length < 8 || rule.length > MAX_RULE_CHARS) return null
  if (/https?:\/\/|www\./i.test(rule)) return null
  if (rule.split(' ').length > 40) return null
  return /[.!?]$/.test(rule) ? rule : `${rule}.`
}

/** How alike two rules read, 0 to 1, by their words. */
export function ruleSimilarity(a: string, b: string): number {
  const words = (t: string) => new Set(phraseWords(t).filter(w => w.length > 2))
  const x = words(a)
  const y = words(b)
  if (x.size === 0 || y.size === 0) return 0
  let shared = 0
  for (const w of x) if (y.has(w)) shared++
  return shared / (x.size + y.size - shared)
}

const SAME_RULE = 0.5

const unique = <T>(values: T[]) => [...new Set(values)]

/** Each signal without a subject counts as its own piece. */
const subjectOf = (s: MergeSignal) => s.subjectId ?? `signal:${s.id}`

function withEvidence(
  evidence: PreferenceEvidence,
  signals: MergeSignal[]
): PreferenceEvidence {
  const examples = [...evidence.examples]
  for (const s of signals) {
    if (examples.length >= MAX_EXAMPLES) break
    if (evidence.signals.includes(s.id)) continue
    const example = {
      kind: s.kind,
      ...(s.note ? { note: s.note.slice(0, 240) } : {}),
      ...(s.before ? { before: s.before.slice(0, 240) } : {}),
      ...(s.after ? { after: s.after.slice(0, 240) } : {})
    }
    if (example.note || example.before || example.after) examples.push(example)
  }
  return {
    signals: unique([...evidence.signals, ...signals.map(s => s.id)]).slice(-60),
    subjects: unique([...evidence.subjects, ...signals.map(subjectOf)]).slice(-60),
    examples
  }
}

const isLive = (p: StoredPreference) => p.status === 'active' || p.status === 'candidate'

/**
 * Merges the model's proposals and the counted patterns into the stored
 * preferences. `now` dates new evidence and decides what is stale.
 */
export function mergePreferences(input: {
  existing: StoredPreference[]
  proposals: Proposal[]
  /** null: patterns were not counted this time; leave pattern rows as they are. */
  patterns: PatternRule[] | null
  signals: MergeSignal[]
  now: Date
}): MergeResult {
  const { now } = input
  const byId = new Map(input.existing.map(p => [p.id, { ...p, evidence: p.evidence ?? EMPTY_EVIDENCE }]))
  const signalById = new Map(input.signals.map(s => [s.id, s]))
  const changed = new Set<string>()
  const inserts: Array<Omit<StoredPreference, 'id' | 'createdAt'>> = []
  const deleteIds: string[] = []
  const off = input.existing.filter(p => p.status === 'off')

  const matchOff = (category: PreferenceCategory, rule: string, key?: string | null) =>
    off.some(p => (key && p.key === key) || (p.category === category && ruleSimilarity(p.rule, rule) >= SAME_RULE))

  // ------------------------------------------------------------ proposals
  for (const proposal of input.proposals) {
    const rule = cleanRule(proposal.rule)
    const signals = proposal.signalIds.map(id => signalById.get(id)).filter((s): s is MergeSignal => !!s)
    if (!rule || signals.length === 0) continue
    if (matchOff(proposal.category, rule)) continue
    const fromWords = signals.some(s => !!s.note?.trim())
    const explicitGeneral =
      proposal.explicit && signals.some(s => !!s.note && GENERAL_CUE.test(s.note))

    let target =
      (proposal.existingId && byId.get(proposal.existingId)) ||
      [...byId.values()].find(
        p => isLive(p) && p.category === proposal.category && ruleSimilarity(p.rule, rule) >= SAME_RULE
      ) ||
      null
    if (target && !isLive(target)) target = null

    if (target) {
      const evidence = withEvidence(target.evidence, signals)
      const support = evidence.subjects.length
      const refine =
        target.origin === 'learned' && !target.userEdited && proposal.existingId === target.id && rule !== target.rule
      byId.set(target.id, {
        ...target,
        rule: refine ? rule : target.rule,
        evidence,
        support,
        fromWords: target.fromWords || fromWords,
        status:
          target.status === 'active' || target.origin === 'user' || support >= MIN_SUPPORT || explicitGeneral
            ? 'active'
            : 'candidate',
        lastEvidenceAt: now
      })
      changed.add(target.id)
    } else {
      const evidence = withEvidence(EMPTY_EVIDENCE, signals)
      const support = evidence.subjects.length
      // Two proposals in one batch saying the same thing are one preference.
      const twin = inserts.find(i => i.category === proposal.category && ruleSimilarity(i.rule, rule) >= SAME_RULE)
      if (twin) {
        twin.evidence = withEvidence(twin.evidence, signals)
        twin.support = twin.evidence.subjects.length
        twin.fromWords ||= fromWords
        if (twin.support >= MIN_SUPPORT || explicitGeneral) twin.status = 'active'
        continue
      }
      inserts.push({
        key: null,
        category: proposal.category,
        rule,
        origin: 'learned',
        status: support >= MIN_SUPPORT || explicitGeneral ? 'active' : 'candidate',
        surfaces: proposal.surfaces,
        platforms: proposal.platforms,
        data: {},
        evidence,
        support,
        contradictions: 0,
        fromWords,
        userEdited: false,
        lastEvidenceAt: now
      })
    }

    // Feedback going against what was learned.
    for (const id of proposal.contradicts) {
      const p = byId.get(id)
      if (!p || !isLive(p)) continue
      const contradictions = p.contradictions + unique(signals.map(subjectOf)).length
      const retire =
        p.origin === 'learned' && !p.userEdited && contradictions >= Math.max(MIN_SUPPORT, p.support)
      byId.set(id, { ...p, contradictions, status: retire ? 'retired' : p.status })
      changed.add(id)
    }
  }

  // ------------------------------------------------------------- patterns
  if (input.patterns) {
    const seenKeys = new Set<string>()
    for (const pattern of input.patterns) {
      seenKeys.add(pattern.key)
      const existing = [...byId.values()].find(p => p.key === pattern.key)
      if (existing?.status === 'off') continue
      if (!existing && matchOff(pattern.category, pattern.rule, pattern.key)) continue
      const evidence: PreferenceEvidence = {
        signals: pattern.signals,
        subjects: pattern.subjects,
        examples: existing?.evidence.examples ?? []
      }
      if (existing) {
        byId.set(existing.id, {
          ...existing,
          rule: existing.userEdited ? existing.rule : pattern.rule,
          category: pattern.category,
          platforms: existing.userEdited ? existing.platforms : pattern.platforms,
          data: pattern.data,
          evidence,
          support: pattern.subjects.length,
          status: 'active',
          lastEvidenceAt: now
        })
        changed.add(existing.id)
      } else {
        inserts.push({
          key: pattern.key,
          category: pattern.category,
          rule: pattern.rule,
          origin: 'pattern',
          status: 'active',
          surfaces: [],
          platforms: pattern.platforms,
          data: pattern.data,
          evidence,
          support: pattern.subjects.length,
          contradictions: 0,
          fromWords: false,
          userEdited: false,
          lastEvidenceAt: now
        })
      }
    }
    // A habit the edits no longer show is no longer followed.
    for (const p of byId.values()) {
      if (p.origin === 'pattern' && isLive(p) && !p.userEdited && p.key && !seenKeys.has(p.key)) {
        byId.set(p.id, { ...p, status: 'retired' })
        changed.add(p.id)
      }
    }
  }

  // ----------------------------------------------------- staleness, caps
  const ageDays = (p: { lastEvidenceAt: Date | null; createdAt?: Date }) => {
    const at = p.lastEvidenceAt ?? p.createdAt ?? now
    return (now.getTime() - at.getTime()) / 86_400_000
  }
  for (const p of byId.values()) {
    if (p.origin !== 'learned' || p.userEdited) continue
    if (p.status === 'candidate' && ageDays(p) > CANDIDATE_STALE_DAYS) {
      deleteIds.push(p.id)
      byId.delete(p.id)
      changed.delete(p.id)
    } else if (p.status === 'active' && ageDays(p) > ACTIVE_STALE_DAYS && p.support < 3) {
      byId.set(p.id, { ...p, status: 'retired' })
      changed.add(p.id)
    }
  }
  const activeLearned = [
    ...[...byId.values()].filter(p => p.origin === 'learned' && p.status === 'active' && !p.userEdited),
    ...inserts.filter(i => i.origin === 'learned' && i.status === 'active')
  ].sort(
    (a, b) =>
      b.support - a.support ||
      (b.lastEvidenceAt?.getTime() ?? 0) - (a.lastEvidenceAt?.getTime() ?? 0)
  )
  for (const p of activeLearned.slice(MAX_ACTIVE_LEARNED)) {
    p.status = 'candidate'
    if ('id' in p && typeof p.id === 'string') {
      byId.set(p.id, { ...(p as StoredPreference) })
      changed.add(p.id)
    }
  }

  return {
    upserts: [
      ...[...changed].map(id => byId.get(id)!).filter(Boolean),
      ...inserts
    ],
    deleteIds
  }
}

/** The surfaces a preference applies to: its own, else its category's. */
export const surfacesOf = (p: { category: PreferenceCategory; surfaces: LearningSurface[] }) =>
  p.surfaces.length > 0 ? p.surfaces : CATEGORY_SURFACES[p.category]
