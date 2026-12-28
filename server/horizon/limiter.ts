export interface Limiter {
  /** Waits for a turn. Owners take turns, however many requests each has waiting. */
  acquire(owner?: string, signal?: AbortSignal): Promise<void>
  /**
   * Healthy requests raise the limit slowly. A struggling one halves it. Null is
   * for a cancelled request, which says nothing about Horizon.
   */
  release(healthy: boolean | null): void
  readonly limit: number
  readonly max: number
}

/** Adaptive concurrency limit, shared by every scan so load on Horizon stays bounded. */
export function createLimiter({ start = 4, max = 12, cooldownMs = 1000 } = {}): Limiter {
  let limit = start
  let active = 0
  let streak = 0
  let lastCut = 0
  /** Kept in turn order. An owner goes to the back after each turn. */
  const waiting = new Map<string, (() => void)[]>()

  const admit = () => {
    while (active < limit && waiting.size > 0) {
      const [owner, queue] = waiting.entries().next().value!
      const resolve = queue.shift()!
      waiting.delete(owner)
      if (queue.length > 0) waiting.set(owner, queue)
      active++
      resolve()
    }
  }

  return {
    acquire: (owner = '', signal) =>
      new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(signal.reason)
        const cancel = () => {
          const queue = waiting.get(owner)
          const at = queue?.indexOf(enter) ?? -1
          if (at === -1) return
          queue!.splice(at, 1)
          if (queue!.length === 0) waiting.delete(owner)
          reject(signal!.reason)
        }
        const enter = () => {
          signal?.removeEventListener('abort', cancel)
          resolve()
        }
        signal?.addEventListener('abort', cancel, { once: true })
        const queue = waiting.get(owner)
        if (queue) queue.push(enter)
        else waiting.set(owner, [enter])
        admit()
      }),
    release(healthy) {
      active--
      if (healthy === false) {
        streak = 0
        // Requests that fail together count as one signal.
        if (Date.now() - lastCut >= cooldownMs) {
          limit = Math.max(1, Math.floor(limit / 2))
          lastCut = Date.now()
        }
      } else if (healthy && ++streak >= limit) {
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
