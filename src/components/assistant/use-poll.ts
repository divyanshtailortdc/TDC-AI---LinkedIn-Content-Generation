'use client'

import { useEffect, useRef, useState } from 'react'

/** How often a card asks the server how background work is going. */
export const POLL_MS = 4000

/**
 * For work the user is watching to its end, a post written or rewritten in a
 * minute or two: its card moves on about two seconds sooner on average.
 */
export const FAST_POLL_MS = 1500

/** A server action's answer: what it found, or why it refused. */
type Polled = { success: boolean; error?: string }
type Found<R extends Polled> = Extract<R, { success: true }>

const found = <R extends Polled>(res: R): res is Found<R> => res.success

/**
 * Asks the server every `everyMs` (POLL_MS unless given) while `active`,
 * until `done` says the work is over or the server refuses. `key` names what
 * is followed: a new key starts again. The value is the last answer; the
 * problem, a refusal.
 */
export function usePoll<R extends Polled>(options: {
  active: boolean
  key: string
  load: () => Promise<R>
  done: (value: Found<R>) => boolean
  everyMs?: number
}): { value: Found<R> | undefined; problem: string | undefined } {
  const [value, setValue] = useState<Found<R>>()
  const [problem, setProblem] = useState<string>()
  const finished = value !== undefined && options.done(value)
  const everyMs = options.everyMs ?? POLL_MS
  // The latest callbacks, without restarting the loop on every render.
  const load = useRef(options.load)
  const done = useRef(options.done)
  useEffect(() => {
    load.current = options.load
    done.current = options.done
  })

  useEffect(() => {
    if (!options.active || finished) return
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const check = async () => {
      const res = await load.current().catch(() => null)
      if (!live) return
      if (res && !found(res)) {
        setProblem(res.error ?? 'Something went wrong. Please try again.')
        return
      }
      if (res) {
        setValue(res)
        if (done.current(res)) return
      }
      timer = setTimeout(check, everyMs)
    }
    void check()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [options.active, options.key, finished, everyMs])

  return { value, problem }
}
