/**
 * Prompt-cache markers, kept free of env and the gateway client so they can
 * be unit tested. `src/lib/ai.ts` re-exports EPHEMERAL_CACHE.
 *
 * A cache breakpoint makes everything before it (tools, system, messages) a
 * prefix the next request can read at a fraction of the input price: on
 * Sonnet 5.5 a cache read costs 0.05x input and a 5-minute write 1.25x, so a
 * prefix sent twice within five minutes already costs less than uncached.
 * The minimum cacheable prefix on Sonnet 5.5 and Haiku 5.5 is 512 tokens;
 * shorter ones are sent without error and simply not cached.
 */

/**
 * Marks a message part as a cacheable prefix. The per-account system block is
 * identical across every draft in a run, so caching it makes each post after
 * the first read that prefix at a fraction of the price.
 */
export const EPHEMERAL_CACHE = {
  anthropic: { cacheControl: { type: 'ephemeral' } }
} as const

/**
 * Instructions cut, word for word, where their part shared by more calls
 * ends: the text before `marker` and the text from it on, as two blocks for
 * runSkill, which marks each as a cache breakpoint. The model reads the same
 * words in the same order; the first block's cache entry also serves calls
 * that differ only after it (drafts of ideas with different goals). Without
 * the marker, the text is one block as before.
 */
export function splitForCache(text: string, marker: string): string[] {
  const at = text.indexOf(marker)
  return at > 0 ? [text.slice(0, at), text.slice(at)] : [text]
}

/** Runs `work` now, or once the calls before it have had their head start. */
export type Stagger = <T>(work: () => Promise<T>) => Promise<T>

/**
 * For calls made at once over one cached prefix (the groups of an ideation
 * run): the first starts at once, the rest wait `headStartMs`, or until the
 * first has settled if that is sooner. A cache entry becomes readable only
 * once the request writing it is under way, so calls sent together would
 * each pay to write the same prefix and none would read it. The wait is a
 * few seconds against calls that take tens of seconds.
 */
export function staggerAfterFirst(headStartMs: number): Stagger {
  let headStart: Promise<void> | null = null
  return async <T>(work: () => Promise<T>): Promise<T> => {
    if (!headStart) {
      const first = work()
      let timer: ReturnType<typeof setTimeout> | undefined
      headStart = Promise.race([
        new Promise<void>(resolve => {
          timer = setTimeout(resolve, headStartMs)
        }),
        first.then(
          () => undefined,
          () => undefined
        )
      ]).finally(() => clearTimeout(timer))
      return first
    }
    await headStart
    return work()
  }
}

type WithProviderOptions = {
  providerOptions?: Record<string, Record<string, unknown> | undefined>
}

/**
 * The conversation with one cache breakpoint, on its newest message, and
 * none on the older ones. For an agent loop: each step re-sends the whole
 * conversation, so marking the newest message lets the next step read
 * everything up to it from the cache. The marker moves forward step by step
 * (the API looks back for the previous entry), and clearing the older ones
 * keeps the request within the API's four breakpoints. Markers are not part
 * of the cached content, so moving them never invalidates a prefix.
 */
export function withRollingCacheBreakpoint<M extends WithProviderOptions>(
  messages: readonly M[]
): M[] {
  return messages.map((message, index) => {
    const anthropic = message.providerOptions?.anthropic
    if (index < messages.length - 1) {
      if (!anthropic || !('cacheControl' in anthropic)) return message
      const { cacheControl: _dropped, ...rest } = anthropic
      return {
        ...message,
        providerOptions: { ...message.providerOptions, anthropic: rest }
      }
    }
    return {
      ...message,
      providerOptions: {
        ...message.providerOptions,
        anthropic: { ...anthropic, ...EPHEMERAL_CACHE.anthropic }
      }
    }
  })
}

/** The value with every object's keys in sorted order, at every depth. */
function withSortedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withSortedKeys)
  if (value === null || typeof value !== 'object') return value
  const proto: unknown = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) return value
  const object = value as Record<string, unknown>
  return Object.fromEntries(
    Object.keys(object)
      .sort()
      .map(key => [key, withSortedKeys(object[key])])
  )
}

const JSON_OUTPUTS: readonly unknown[] = ['json', 'error-json']

function withStablePart<P>(part: P): P {
  if (part === null || typeof part !== 'object') return part
  const p = part as { type?: unknown; input?: unknown; output?: unknown }
  if (p.type === 'tool-call') return { ...part, input: withSortedKeys(p.input) }
  if (p.type !== 'tool-result' || p.output === null || typeof p.output !== 'object')
    return part
  const output = p.output as { type?: unknown; value?: unknown }
  return JSON_OUTPUTS.includes(output.type)
    ? { ...part, output: { ...output, value: withSortedKeys(output.value) } }
    : part
}

/**
 * The conversation with the keys of every tool call's input and tool
 * result's value in one order. A chat is saved as jsonb, which stores an
 * object's keys in an order of its own (shortest first), not the order they
 * were written in, so a saved turn came back with its tool calls and results
 * worded differently
 * from when it was sent, and the next turn could not read that part of the
 * conversation from the cache: it was written again, from the first tool
 * call on. Sorted both times, the turn reads the same either way.
 */
export function withStableToolJson<M extends { content: unknown }>(
  messages: readonly M[]
): M[] {
  return messages.map(message =>
    Array.isArray(message.content)
      ? { ...message, content: message.content.map(withStablePart) }
      : message
  )
}
