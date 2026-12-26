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
}

export type HorizonGet = <T>(
  path: string,
  params?: Record<string, string>,
) => Promise<HorizonResponse<T>>

const MAX_WAIT_MS = 5_000
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** GET client with a per-attempt timeout and limited retries with backoff. */
export function createHorizonClient(options: HorizonOptions = {}): HorizonGet {
  const { timeoutMs = 15_000, attempts = 3, backoffMs = 500 } = options
  const doFetch = options.fetch ?? fetch

  return async <T>(path: string, params: Record<string, string> = {}) => {
    const target = new URL(path, HORIZON_URL)
    target.search = new URLSearchParams(params).toString()
    const url = target.href

    for (let retries = 0; ; retries++) {
      let error: HorizonError
      let waitMs = backoffMs * 2 ** retries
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
        await response.body?.cancel()
        if (response.status === 404) {
          throw new HorizonError('not_found', 'Horizon has no such record.', url, retries)
        }
        if (response.status === 429) {
          error = new HorizonError('rate_limited', 'Horizon rate limit reached.', url, retries)
          const retryAfter = Number(response.headers.get('retry-after'))
          if (retryAfter > 0) waitMs = retryAfter * 1000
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
      await sleep(Math.min(waitMs, MAX_WAIT_MS))
    }
  }
}
