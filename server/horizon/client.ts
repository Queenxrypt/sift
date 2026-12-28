export const HORIZON_URL = 'https://horizon.stellar.org'

export type HorizonErrorKind = 'not_found' | 'rate_limited' | 'timeout' | 'network' | 'upstream'

export class HorizonError extends Error {
  readonly kind: HorizonErrorKind
  readonly url: string
  readonly retries: number

  constructor(kind: HorizonErrorKind, message: string, url: string, retries: number) {
    super(message)
    this.name = 'HorizonError'
    this.kind = kind
    this.url = url
    this.retries = retries
  }
}

export interface HorizonResponse<T> {
  body: T
  url: string
  retries: number
  retrievedAt: string
  latestLedger: number | null
}

export interface HorizonOptions {
  fetch?: typeof fetch
  timeoutMs?: number
  attempts?: number
  backoffMs?: number
  /** Replaced in tests, so that long waits take no time. */
  now?: () => number
  sleep?: (ms: number) => Promise<unknown>
}

export type HorizonGet = <T>(
  path: string,
  params?: Record<string, string>,
) => Promise<HorizonResponse<T>>

/** The longest one request waits for rate limits, in total, before giving up. */
const MAX_LIMIT_WAIT_MS = 120_000

/** Reads Retry-After, which is a number of seconds or a date. Zero if unusable. */
function retryAfterMs(value: string | null, now: number): number {
  if (value === null) return 0
  const text = value.trim()
  if (/^\d+$/.test(text)) return Number(text) * 1000
  // Only a real date has letters. Date.parse would also accept "-5".
  const at = /^[A-Za-z]{3}/.test(text) ? Date.parse(text) : NaN
  return Number.isNaN(at) ? 0 : Math.max(0, at - now)
}

/** GET client with a per-attempt timeout, limited retries, and one shared rate-limit wait. */
export function createHorizonClient(options: HorizonOptions = {}): HorizonGet {
  const { timeoutMs = 15_000, attempts = 3, backoffMs = 500 } = options
  const doFetch = options.fetch ?? fetch
  const now = options.now ?? Date.now
  const sleep = options.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)))
  /** Horizon limits the caller, not one request, so every request waits for this. */
  let blockedUntil = 0

  return async <T>(path: string, params: Record<string, string> = {}) => {
    const target = new URL(path, HORIZON_URL)
    target.search = new URLSearchParams(params).toString()
    const url = target.href
    let limitWait = 0

    async function waitForLimit(retries: number) {
      for (let left = blockedUntil - now(); left > 0; left = blockedUntil - now()) {
        if (limitWait + left > MAX_LIMIT_WAIT_MS) {
          const message = `Horizon’s rate limit was reached, and it asked for a wait of ${Math.ceil(left / 1000)} seconds.`
          throw new HorizonError('rate_limited', message, url, retries)
        }
        limitWait += left
        await sleep(left)
      }
    }

    for (let retries = 0; ; retries++) {
      await waitForLimit(retries)
      let error: HorizonError
      let limited = false
      try {
        // The signal also covers reading the body, not only the headers.
        const response = await doFetch(url, {
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(timeoutMs),
        })
        if (response.ok) {
          const ledger = Number(response.headers.get('latest-ledger'))
          return {
            body: (await response.json()) as T,
            url,
            retries,
            retrievedAt: new Date().toISOString(),
            latestLedger: Number.isInteger(ledger) && ledger > 0 ? ledger : null,
          }
        }
        if (response.status === 429 || response.status === 503) {
          const wait = retryAfterMs(response.headers.get('retry-after'), now())
          limited = wait > 0
          blockedUntil = Math.max(blockedUntil, now() + wait)
        }
        await response.body?.cancel()
        if (response.status === 404) {
          throw new HorizonError('not_found', 'Horizon has no such record.', url, retries)
        }
        if (response.status === 429) {
          error = new HorizonError('rate_limited', 'Horizon rate limit reached.', url, retries)
        } else {
          error = new HorizonError('upstream', `Horizon returned HTTP ${response.status}.`, url, retries)
          if (response.status < 500) throw error
        }
      } catch (cause) {
        if (cause instanceof HorizonError) throw cause
        if (cause instanceof SyntaxError) {
          error = new HorizonError('upstream', 'Horizon returned an unreadable response.', url, retries)
        } else if (cause instanceof Error && cause.name === 'TimeoutError') {
          error = new HorizonError('timeout', `Horizon did not respond within ${timeoutMs / 1000}s.`, url, retries)
        } else {
          error = new HorizonError('network', 'Could not connect to Horizon.', url, retries)
        }
      }
      if (retries + 1 >= attempts) throw error
      if (!limited) await sleep(backoffMs * 2 ** retries)
    }
  }
}
