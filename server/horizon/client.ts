import type { Waiting } from '../../shared/jobs.ts'
import { createBudget } from './budget.ts'

export const HORIZON_URL = 'https://horizon.stellar.org'

export type HorizonErrorKind = 'not_found' | 'rate_limited' | 'timeout' | 'network' | 'upstream'

export class HorizonError extends Error {
  readonly kind: HorizonErrorKind
  readonly url: string
  readonly retries: number
  /** True when asking again later cannot help. */
  readonly permanent: boolean
  /** How long Horizon asked SIFT to wait, when that is why the request failed. */
  readonly waitMs: number

  constructor(kind: HorizonErrorKind, message: string, url: string, retries: number, { permanent = false, waitMs = 0 } = {}) {
    super(message)
    this.name = 'HorizonError'
    this.kind = kind
    this.url = url
    this.retries = retries
    this.permanent = permanent
    this.waitMs = waitMs
  }
}

/** Thrown when the caller no longer wants the answer. It is not a Horizon failure. */
export class CancelledError extends Error {
  constructor() {
    super('The request was cancelled.')
    this.name = 'CancelledError'
  }
}

export interface HorizonResponse<T> {
  body: T
  url: string
  retries: number
  retrievedAt: string
  latestLedger: number | null
  /** Characters in the reply, which is close to its size in bytes. */
  size?: number
}

export interface HorizonOptions {
  fetch?: typeof fetch
  timeoutMs?: number
  /** The longest one request may take over all attempts. Rate-limit waits are extra. */
  deadlineMs?: number
  attempts?: number
  backoffMs?: number
  /** First pause after a rate limit that states no wait. It doubles each time. */
  limitBackoffMs?: number
  /** Receives one line for each problem, and a summary each minute. */
  log?: (line: string) => void
  /** Replaced in tests, so that long waits take no time. */
  now?: () => number
  sleep?: (ms: number, signal?: AbortSignal) => Promise<unknown>
}

export interface RequestOptions {
  signal?: AbortSignal
  /** Goes ahead of scans, and may use the reserved requests. */
  lookup?: boolean
  /** Gives up if limits would hold the request back for longer than this. */
  maxWaitMs?: number
}

export type HorizonGet = <T>(
  path: string,
  params?: Record<string, string>,
  options?: RequestOptions,
) => Promise<HorizonResponse<T>>

export interface HorizonStatus {
  requestsThisHour: number
  requestsPerHour: number
  waiting: Waiting | null
}

export type HorizonClient = HorizonGet & { status: () => HorizonStatus }

/** The longest one request waits for rate limits, in total, before giving up. */
const MAX_LIMIT_WAIT_MS = 120_000
/** A person is waiting for a lookup, so it says what is wrong much sooner. */
export const LOOKUP: RequestOptions = { lookup: true, maxWaitMs: 20_000 }
const SLOW_MS = 10_000

/** Reads Retry-After, which is a number of seconds or a date. Zero if unusable. */
function retryAfterMs(value: string | null, now: number): number {
  if (value === null) return 0
  const text = value.trim()
  if (/^\d+$/.test(text)) return Number(text) * 1000
  // Only a real date has letters. Date.parse would also accept "-5".
  const at = /^[A-Za-z]{3}/.test(text) ? Date.parse(text) : NaN
  return Number.isNaN(at) ? 0 : Math.max(0, at - now)
}

/** Stops waiting, and clears its timer, as soon as the signal aborts. */
export const pause = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    const cancel = () => {
      clearTimeout(timer)
      reject(signal!.reason)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', cancel)
      resolve()
    }, ms)
    signal?.addEventListener('abort', cancel, { once: true })
  })

/** GET client with a deadline, limited retries, and one shared budget and rate-limit wait. */
export function createHorizonClient(options: HorizonOptions = {}): HorizonClient {
  const { timeoutMs = 15_000, deadlineMs = 45_000, attempts = 3, backoffMs = 500, limitBackoffMs = 30_000, log } = options
  const doFetch = options.fetch ?? fetch
  const now = options.now ?? Date.now
  const sleep = options.sleep ?? pause
  const budget = createBudget({ now, sleep: options.sleep })
  /** Horizon limits the caller, not one request, so every request waits for this. */
  let blockedUntil = 0
  /** Rate limits in a row that stated no wait. */
  let strikes = 0
  let retrying = 0
  /** When each request now being answered was sent. */
  const active = new Set<{ at: number }>()
  const minute = { from: now(), requests: 0, retries: 0 }

  function summarise() {
    if (!log || now() - minute.from < 60_000) return
    log(`horizon: ${minute.requests} requests and ${minute.retries} retries since the last summary, ${budget.used} of ${budget.perHour} this hour`)
    Object.assign(minute, { from: now(), requests: 0, retries: 0 })
  }

  /** Holds every request back. Replies to requests sent before the wait began count once. */
  function block(sentAt: number, stated: number) {
    if (stated > 0) blockedUntil = Math.max(blockedUntil, now() + stated)
    else if (sentAt >= blockedUntil) blockedUntil = now() + limitBackoffMs * 2 ** Math.min(strikes++, 2)
    log?.(`horizon: rate limited, waiting ${Math.ceil((blockedUntil - now()) / 1000)}s (${stated > 0 ? 'as asked' : 'no wait was stated'})`)
  }

  function status(): HorizonStatus {
    const time = now()
    const seconds = (ms: number) => Math.ceil(ms / 1000)
    let waiting: Waiting | null = null
    const budgetDelay = budget.scansWaiting > 0 ? budget.delay(false) : 0
    if (blockedUntil > time) waiting = { reason: 'rate_limited', seconds: seconds(blockedUntil - time) }
    else if (budgetDelay > 2000) waiting = { reason: 'budget', seconds: seconds(budgetDelay) }
    else if (retrying > 0) waiting = { reason: 'retrying', seconds: null }
    else if ([...active].some(({ at }) => time - at > SLOW_MS)) waiting = { reason: 'slow', seconds: null }
    return { requestsThisHour: budget.used, requestsPerHour: budget.perHour, waiting }
  }

  async function get<T>(path: string, params: Record<string, string> = {}, request: RequestOptions = {}): Promise<HorizonResponse<T>> {
    const { signal, lookup = false, maxWaitMs = MAX_LIMIT_WAIT_MS } = request
    const target = new URL(path, HORIZON_URL)
    target.search = new URLSearchParams(params).toString()
    const url = target.href
    let limitWait = 0
    /** Time left for attempts and the delays between them. */
    let left = deadlineMs

    async function waitForLimit(retries: number) {
      for (let wait = blockedUntil - now(); wait > 0; wait = blockedUntil - now()) {
        if (limitWait + wait > maxWaitMs) {
          const message = `Horizon’s rate limit was reached, and it needs a wait of ${Math.ceil(wait / 1000)} seconds.`
          throw new HorizonError('rate_limited', message, url, retries, { waitMs: wait })
        }
        limitWait += wait
        await sleep(wait, signal)
      }
    }

    async function waitForBudget(retries: number) {
      // A scan waits as long as it takes, and its page says so. A person would not.
      const wait = budget.delay(lookup)
      if (lookup && wait > maxWaitMs) {
        const message = `SIFT has used its Horizon requests for this hour. More are available in about ${Math.ceil(wait / 60_000)} minutes.`
        throw new HorizonError('rate_limited', message, url, retries)
      }
      await budget.take(lookup, signal)
    }

    async function attempt(retries: number): Promise<HorizonResponse<T> | { error: HorizonError; limited: boolean }> {
      const sending = { at: now() }
      active.add(sending)
      minute.requests++
      try {
        // The signal also covers reading the body, not only the headers.
        const timeout = AbortSignal.timeout(Math.min(timeoutMs, left))
        const response = await doFetch(url, {
          headers: { Accept: 'application/json' },
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        })
        if (response.ok) {
          const ledger = Number(response.headers.get('latest-ledger'))
          const text = await response.text()
          const body = JSON.parse(text) as T
          strikes = 0
          return {
            body,
            url,
            retries,
            retrievedAt: new Date().toISOString(),
            latestLedger: Number.isInteger(ledger) && ledger > 0 ? ledger : null,
            size: text.length,
          }
        }
        const wait = response.status === 429 || response.status === 503 ? retryAfterMs(response.headers.get('retry-after'), now()) : 0
        const limited = response.status === 429 || wait > 0
        if (limited) block(sending.at, wait)
        await response.body?.cancel()
        if (response.status === 404) {
          throw new HorizonError('not_found', 'Horizon has no such record.', url, retries)
        }
        if (response.status === 429) {
          return { error: new HorizonError('rate_limited', 'Horizon rate limit reached.', url, retries), limited }
        }
        const permanent = response.status < 500
        const error = new HorizonError('upstream', `Horizon returned HTTP ${response.status}.`, url, retries, { permanent })
        if (permanent) throw error
        return { error, limited }
      } catch (cause) {
        if (cause instanceof HorizonError) throw cause
        if (signal?.aborted) throw new CancelledError()
        const error =
          cause instanceof SyntaxError
            ? new HorizonError('upstream', 'Horizon returned an unreadable response.', url, retries)
            : cause instanceof Error && cause.name === 'TimeoutError'
              ? new HorizonError('timeout', `Horizon did not respond within ${timeoutMs / 1000}s.`, url, retries)
              : new HorizonError('network', 'Could not connect to Horizon.', url, retries)
        return { error, limited: false }
      } finally {
        active.delete(sending)
        const took = now() - sending.at
        left -= took
        if (took > SLOW_MS) log?.(`horizon: slow, ${(took / 1000).toFixed(1)}s, ${url}`)
        summarise()
      }
    }

    let failedBefore = false
    try {
      for (let retries = 0; ; retries++) {
        await waitForLimit(retries)
        await waitForBudget(retries)
        // Another request may have met a rate limit while this one waited.
        await waitForLimit(retries)
        const result = await attempt(retries)
        if (!('error' in result)) return result
        const delay = result.limited ? 0 : backoffMs * 2 ** retries
        log?.(`horizon: ${result.error.kind}, attempt ${retries + 1} of ${attempts}, ${url}`)
        if (retries + 1 >= attempts || left <= delay) throw result.error
        minute.retries++
        if (!failedBefore) retrying++
        failedBefore = true
        left -= delay
        if (delay > 0) await sleep(delay, signal)
      }
    } catch (cause) {
      if (!(cause instanceof HorizonError) && signal?.aborted) throw new CancelledError()
      throw cause
    } finally {
      if (failedBefore) retrying--
    }
  }

  return Object.assign(get, { status })
}
