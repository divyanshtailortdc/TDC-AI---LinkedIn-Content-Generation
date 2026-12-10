import 'server-only'

import { Resolver } from 'node:dns/promises'

/**
 * Whether an email domain can receive mail at all, from DNS: a domain with
 * no MX record and no address (`gmial.con`, `asdfgh.invalid`) or a "null MX"
 * (RFC 7505: "this domain takes no mail") cannot. Used at sign-up
 * (src/lib/auth-hooks.ts) to catch typos and made-up domains before a code
 * is sent.
 *
 * It cannot tell whether a mailbox exists (`made-up-name@gmail.com` passes):
 * only the emailed code proves that. So when DNS cannot answer (timeout,
 * server failure) the address is let through: the code still has to arrive.
 */
type MailDomainStatus = 'ok' | 'no-mail' | 'unknown'

/** Per DNS query; a lost UDP packet is retried once (LOOKUP_TRIES). */
const LOOKUP_TIMEOUT_MS = 2_000
const LOOKUP_TRIES = 2
/** The whole check gives up after this, answering 'unknown'. */
const CHECK_TIMEOUT_MS = 6_000
const CACHE_MS = 10 * 60 * 1000
const CACHE_MAX = 500

/** DNS answers meaning "no such record" (as opposed to "could not ask"). */
const NO_RECORD = new Set(['ENOTFOUND', 'ENODATA'])

const cache = new Map<string, { status: MailDomainStatus; until: number }>()

const errorCode = (error: unknown) => (error as { code?: unknown } | null)?.code

async function lookUp(domain: string): Promise<MailDomainStatus> {
  const resolver = new Resolver({
    timeout: LOOKUP_TIMEOUT_MS,
    tries: LOOKUP_TRIES
  })
  try {
    const records = await resolver.resolveMx(domain)
    // A null MX is one record with an empty exchange (".").
    const hosts = records.filter(
      record => record.exchange && record.exchange !== '.'
    )
    return hosts.length > 0 ? 'ok' : 'no-mail'
  } catch (error) {
    if (!NO_RECORD.has(String(errorCode(error)))) return 'unknown'
  }
  // No MX: mail goes to the domain's own address, if it has one
  // (RFC 5321, section 5.1).
  for (const resolve of [
    () => resolver.resolve4(domain),
    () => resolver.resolve6(domain)
  ]) {
    try {
      if ((await resolve()).length > 0) return 'ok'
    } catch (error) {
      if (!NO_RECORD.has(String(errorCode(error)))) return 'unknown'
    }
  }
  return 'no-mail'
}

/** Whether `domain` (lowercase) can receive email; cached for 10 minutes. */
export async function mailDomainStatus(
  domain: string
): Promise<MailDomainStatus> {
  const cached = cache.get(domain)
  if (cached && cached.until > Date.now()) return cached.status

  let timer: ReturnType<typeof setTimeout> | undefined
  const status = await Promise.race([
    lookUp(domain).catch((): MailDomainStatus => 'unknown'),
    new Promise<MailDomainStatus>(resolve => {
      timer = setTimeout(() => resolve('unknown'), CHECK_TIMEOUT_MS)
    })
  ])
  clearTimeout(timer)

  // An unanswered lookup is asked again next time.
  if (status === 'unknown') {
    console.warn(`Email domain check: no DNS answer for ${domain}; allowed.`)
  } else {
    if (cache.size >= CACHE_MAX) {
      const oldest = cache.keys().next().value
      if (oldest !== undefined) cache.delete(oldest)
    }
    cache.set(domain, { status, until: Date.now() + CACHE_MS })
  }
  return status
}
