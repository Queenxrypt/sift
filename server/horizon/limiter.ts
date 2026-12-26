export interface Limiter {
  acquire(): Promise<void>
  /** Healthy requests raise the limit slowly. A struggling one halves it. */
  release(healthy: boolean): void
  readonly limit: number
  readonly max: number
}

/** Adaptive concurrency limit, shared by every scan so load on Horizon stays bounded. */
export function createLimiter({ start = 4, max = 12, cooldownMs = 1000 } = {}): Limiter {
  let limit = start
  let active = 0
  let streak = 0
  let lastCut = 0
  const waiting: (() => void)[] = []

  const admit = () => {
    while (active < limit && waiting.length > 0) {
      active++
      waiting.shift()!()
    }
  }

  return {
    acquire: () =>
      new Promise((resolve) => {
        waiting.push(resolve)
        admit()
      }),
    release(healthy) {
      active--
      if (!healthy) {
        streak = 0
        // Requests that fail together count as one signal.
        if (Date.now() - lastCut >= cooldownMs) {
          limit = Math.max(1, Math.floor(limit / 2))
          lastCut = Date.now()
        }
      } else if (++streak >= limit) {
        streak = 0
        limit = Math.min(max, limit + 1)
      }
      admit()
    },
    get limit() {
      return limit
    },
    max,
  }
}
