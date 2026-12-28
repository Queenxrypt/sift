import { REQUESTS_PER_HOUR, REQUESTS_PER_SECOND, RESERVED_FOR_LOOKUPS } from '../../shared/jobs.ts'

const HOUR_MS = 3_600_000

export interface BudgetOptions {
  perSecond?: number
  perHour?: number
  reserved?: number
  now?: () => number
  sleep?: (ms: number) => Promise<unknown>
}

interface Waiter {
  lookup: boolean
  resolve: () => void
}

/**
 * Counts every request to Horizon over a rolling hour, for the whole server.
 * Lookups go first, and may use a reserve that scans cannot touch.
 */
export function createBudget(options: BudgetOptions = {}) {
  const { perSecond = REQUESTS_PER_SECOND, perHour = REQUESTS_PER_HOUR, reserved = RESERVED_FOR_LOOKUPS } = options
  const now = options.now ?? Date.now
  const sleep = options.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)))
  /** When each request of the last hour was sent, oldest first. */
  let sent: number[] = []
  const waiting: Waiter[] = []
  let pumping = false

  function used() {
    const since = now() - HOUR_MS
    const first = sent.findIndex((at) => at > since)
    if (first !== 0) sent = first === -1 ? [] : sent.slice(first)
    return sent.length
  }

  /** Milliseconds until a request of this kind could be sent. */
  function delay(lookup: boolean): number {
    const count = used()
    const allowed = lookup ? perHour : perHour - reserved
    const hour = count >= allowed ? sent[count - allowed]! + HOUR_MS - now() : 0
    const second = count >= perSecond ? sent[count - perSecond]! + 1000 - now() : 0
    return Math.max(0, hour, second)
  }

  const next = () => waiting.find((one) => one.lookup) ?? waiting[0]

  function admit() {
    for (let one = next(); one && delay(one.lookup) === 0; one = next()) {
      waiting.splice(waiting.indexOf(one), 1)
      sent.push(now())
      one.resolve()
    }
  }

  async function pump() {
    if (pumping) return
    pumping = true
    for (let one = next(); one; one = next()) {
      // Short sleeps, so that a cancelled request does not hold up the others.
      await sleep(Math.min(delay(one.lookup), 1000))
      admit()
    }
    pumping = false
  }

  return {
    delay,
    /** Resolves when one request may be sent. Rejects with the signal's reason. */
    take(lookup: boolean, signal?: AbortSignal): Promise<void> {
      return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(signal.reason)
        const cancel = () => {
          const at = waiting.indexOf(waiter)
          if (at === -1) return
          waiting.splice(at, 1)
          reject(signal!.reason)
        }
        const waiter: Waiter = {
          lookup,
          resolve: () => {
            signal?.removeEventListener('abort', cancel)
            resolve()
          },
        }
        signal?.addEventListener('abort', cancel, { once: true })
        waiting.push(waiter)
        admit()
        if (waiting.length > 0) void pump()
      })
    },
    get used() {
      return used()
    },
    get perHour() {
      return perHour
    },
    /** Scans, not lookups, that are waiting for a slot. */
    get scansWaiting() {
      return waiting.filter((one) => !one.lookup).length
    },
  }
}

export type Budget = ReturnType<typeof createBudget>
