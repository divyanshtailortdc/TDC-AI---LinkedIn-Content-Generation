import type { StyleMix } from '@/lib/formats'
import { CASUAL_ANGLES, PERSPECTIVE_ANGLES } from './schema'

/**
 * A run's candidate ideas written in parts at once rather than in one call.
 *
 * One call writing nine ideas took 45-100 s, nearly all of it output: the
 * model writes about a thousand tokens per idea, one after another. Three
 * calls writing three each finish in about the time of one. Each part gets
 * its slice of the goals, in order, and lenses no other part may use, so
 * the parts cannot repeat each other's lens; repeats of subject are dropped
 * by meaning afterwards (semantic-repeats), as within one call.
 */

/** Fewest ideas worth a part of their own. */
const MIN_PER_PART = 3

export interface IdeationGroup {
  /** 0 for the first part. */
  index: number
  /** How many parts the run is written in. */
  parts: number
  /** Ideas across every part. */
  total: number
  /** Ideas this part writes. */
  count: number
  /** One goal label per idea of this part, in order. */
  assignedGoals: string[]
  /** The lenses or formats this part may use. */
  angles: string[]
}

/** The lenses or formats a run's ideas choose from, by its style mix. */
export function anglesFor(style: StyleMix): string[] {
  if (style === 'casual') return [...CASUAL_ANGLES]
  if (style === 'mixed') return [...PERSPECTIVE_ANGLES, ...CASUAL_ANGLES]
  return [...PERSPECTIVE_ANGLES]
}

/**
 * The parts a run's candidates are written in: up to `maxParts`, none with
 * fewer than three ideas. One part (the single call, unchanged) when
 * `maxParts` is 1 or the run is too small to split.
 *
 * Lenses are dealt round-robin from a list rotated by `seed`, so which part
 * gets which lens varies from run to run, and with mixed styles each part
 * gets both analytical lenses and casual formats. A part asked for more
 * ideas than it has lenses (a run past twelve ideas) is given the whole
 * list, as one call is.
 */
export function planIdeationGroups(input: {
  candidateCount: number
  assignedGoals: string[]
  style: StyleMix
  maxParts: number
  /** Varies the lens deal; the run id's hash, say. */
  seed?: number
}): IdeationGroup[] {
  const { candidateCount, assignedGoals } = input
  const all = anglesFor(input.style)
  const parts = Math.max(
    1,
    Math.min(Math.floor(input.maxParts), Math.floor(candidateCount / MIN_PER_PART))
  )
  if (parts === 1) {
    return [
      {
        index: 0,
        parts: 1,
        total: candidateCount,
        count: candidateCount,
        assignedGoals,
        angles: all
      }
    ]
  }

  const shift = Math.abs(Math.trunc(input.seed ?? 0)) % all.length
  const rotated = [...all.slice(shift), ...all.slice(0, shift)]
  const groups: IdeationGroup[] = []
  let start = 0
  for (let index = 0; index < parts; index++) {
    // The larger parts first: 9 ideas in 2 parts are 5 and 4.
    const count =
      Math.floor(candidateCount / parts) + (index < candidateCount % parts ? 1 : 0)
    const dealt = rotated.filter((_, i) => i % parts === index)
    groups.push({
      index,
      parts,
      total: candidateCount,
      count,
      assignedGoals: assignedGoals.slice(start, start + count),
      angles: dealt.length >= count ? dealt : all
    })
    start += count
  }
  return groups
}

/** A stable number from a string (a run id), for planIdeationGroups' seed. */
export function seedFrom(text: string): number {
  let hash = 0
  for (let i = 0; i < text.length; i++) {
    hash = (hash * 31 + text.charCodeAt(i)) | 0
  }
  return Math.abs(hash)
}
