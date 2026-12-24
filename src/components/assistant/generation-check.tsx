'use client'

import {
  assistantGenerationCheck,
  type GenerationCheck
} from '@/app/(app)/assistant-actions'
import { TONES } from '@/components/ui/tone'
import { cn } from '@/lib/cn'
import { AlertCircle, AlertTriangle } from 'lucide-react'
import Link from 'next/link'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Callout, LINK_CLASS } from './tool-line'

/**
 * What a card says before it starts anything: what the user still has to
 * tick or write, and what the server finds in the way (a spending limit, a
 * run already going; src/lib/assistant/readiness.ts). Its button can always
 * be clicked: it answers with what is wrong instead of sitting greyed out.
 */

export interface CardProblem {
  message: string
  link?: { href: string; label: string }
  /** Nothing starts until it is put right; otherwise the user may go on. */
  blocks: boolean
}

/** A problem the user puts right on the card itself. */
export const fieldProblem = (message: string): CardProblem => ({
  message,
  blocks: true
})

const CHECK_FAILED = fieldProblem(
  'This could not be checked just now. Try again in a moment.'
)

/**
 * The server's checks for a card: once when it opens (`onOpen`, while
 * `active`), and with `check` when the user clicks. `problems` are the last
 * ones found.
 */
export function useGenerationCheck(
  identityId: string,
  options?: { active: boolean; onOpen: GenerationCheck }
) {
  const [problems, setProblems] = useState<CardProblem[]>([])
  const [checking, setChecking] = useState(false)
  // Only the newest check is shown: one from opening may end after a click's.
  const newest = useRef(0)

  const run = useCallback(
    async (what: GenerationCheck): Promise<CardProblem[]> => {
      const mine = ++newest.current
      const res = await assistantGenerationCheck(identityId, what).catch(
        () => null
      )
      const found = !res
        ? [CHECK_FAILED]
        : res.success
          ? res.problems
          : [fieldProblem(res.error)]
      if (mine === newest.current) setProblems(found)
      return found
    },
    [identityId]
  )

  const active = options?.active ?? false
  const opening = active ? JSON.stringify(options!.onOpen) : null
  useEffect(() => {
    if (opening) void run(JSON.parse(opening) as GenerationCheck)
  }, [opening, run])

  const check = async (what: GenerationCheck) => {
    setChecking(true)
    try {
      return await run(what)
    } finally {
      setChecking(false)
    }
  }
  return { problems, checking, check }
}

/** The problems in one box, just above the card's buttons. */
export function ProblemList({ problems }: { problems: CardProblem[] }) {
  if (problems.length === 0) return null
  const stops = problems.some(p => p.blocks)
  const Icon = stops ? AlertCircle : AlertTriangle
  return (
    <div role={stops ? 'alert' : 'status'} className="mt-3.5">
      <Callout tone={stops ? 'danger' : 'warning'} icon={Icon}>
        <ul className={cn(problems.length > 1 && 'space-y-1')}>
          {problems.map(p => (
            <li key={p.message}>
              {p.message}
              {p.link && (
                <>
                  {' '}
                  <Link href={p.link.href} className={LINK_CLASS}>
                    {p.link.label}
                  </Link>
                </>
              )}
            </li>
          ))}
        </ul>
      </Callout>
    </div>
  )
}

/** What is wrong with one part of a card, right under it. */
export function FieldError({ children }: { children: ReactNode }) {
  return (
    <p
      className={cn(
        'mt-1.5 flex items-start gap-1 text-[11px] leading-snug font-medium',
        TONES.danger.text
      )}
    >
      <AlertCircle aria-hidden className="mt-px h-3 w-3 shrink-0" />
      {children}
    </p>
  )
}
