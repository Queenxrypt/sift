import type { PauseReason } from '../../shared/jobs.ts'
import { HorizonError, type HorizonErrorKind } from '../horizon/client.ts'
import type { Limiter } from '../horizon/limiter.ts'

const TASK_ATTEMPTS = 3
/** Each attempt at a request that times out already lasts up to 45 seconds. */
const TIMEOUT_ATTEMPTS = 2
const FAILURES_BEFORE_PAUSE = 6

export interface StepResult {
  /** False when the request needed a retry, which slows later requests. */
  healthy: boolean
  done: boolean
}

export interface RunnerOptions<T> {
  limiter: Limiter
  /** The investigation this belongs to. Investigations take turns at the limiter. */
  owner?: string
  /** Makes one request for a task. Must be safe to repeat after a failure. */
  step: (task: T) => Promise<StepResult>
  /** Returns true to drop a failed task and carry on without it. */
  tolerate?: (task: T, error: HorizonError) => boolean
  /** Called when no tasks are left. It may add more. Otherwise the job ends. */
  onDrained?: () => Promise<void> | void
  /** Pause when nobody has asked for progress in this long. */
  idleMs?: number
}

/** Browsers can slow a hidden tab to one check a minute, so this allows two. */
export const IDLE_MS = 150_000

/** Runs resumable tasks with bounded concurrency, retries, pause and resume. */
export function createRunner<T>(options: RunnerOptions<T>) {
  const { limiter, owner, step, tolerate, onDrained, idleMs = IDLE_MS } = options
  let state: 'running' | 'paused' | 'finished' = 'paused'
  let pauseReason: PauseReason | null = null
  let queue: T[] = []
  /** Tasks that kept failing. Resume tries them again. */
  let failed: T[] = []
  const unfinished = new Set<T>()
  const failures = new Map<T, number>()
  let consecutiveFailures = 0
  let lastError: string | null = null
  let lastErrorKind: HorizonErrorKind | null = null
  let lastSeen = Date.now()
  let workers = 0
  let onIdle = () => {}
  let running: Promise<void> | null = null
  /** Aborted by a pause, so that requests and waits stop at once. */
  let controller = new AbortController()
  let idleTimer: ReturnType<typeof setInterval> | undefined

  function pause(reason: PauseReason) {
    if (state !== 'running') return
    state = 'paused'
    pauseReason = reason
    controller.abort()
  }

  /** Stops the job, not the server, after an error that nothing else handled. */
  function crash(cause: unknown) {
    console.error(cause)
    lastError = 'SIFT could not process what it had read.'
    lastErrorKind = 'upstream'
    pause('errors')
  }

  function fail(task: T, cause: unknown): boolean {
    const error =
      cause instanceof HorizonError
        ? cause
        : new HorizonError('upstream', 'SIFT could not process a page.', '', 0)
    if (error !== cause) console.error(cause)
    // A rate limit says nothing about this task, so it is never a reason to drop it.
    if (error.kind !== 'rate_limited' && tolerate?.(task, error)) {
      unfinished.delete(task)
      // One record Horizon cannot serve does not mean that Horizon is struggling.
      return error.kind === 'upstream' || error.kind === 'not_found'
    }
    lastError = error.message
    lastErrorKind = error.kind
    const count = (failures.get(task) ?? 0) + 1
    failures.set(task, count)
    if (count < (error.kind === 'timeout' ? TIMEOUT_ATTEMPTS : TASK_ATTEMPTS)) queue.push(task)
    else failed.push(task)
    if (++consecutiveFailures >= FAILURES_BEFORE_PAUSE) pause('errors')
    return false
  }

  async function worker(signal: AbortSignal) {
    while (state === 'running') {
      const task = queue.shift()
      if (!task) return
      try {
        await limiter.acquire(owner, signal)
      } catch {
        queue.unshift(task)
        return
      }
      let healthy: boolean | null = null
      try {
        // A pause may have arrived while this waited for its turn.
        if (signal.aborted) {
          queue.unshift(task)
          return
        }
        const result = await step(task)
        healthy = result.healthy
        failures.delete(task)
        consecutiveFailures = 0
        if (result.done) unfinished.delete(task)
        else queue.push(task)
      } catch (error) {
        // A cancelled task did not fail. It goes back unchanged, and is never
        // offered to `tolerate`, which would drop it.
        if (signal.aborted) queue.unshift(task)
        else healthy = fail(task, error)
      } finally {
        limiter.release(healthy)
      }
    }
  }

  function staff() {
    const { signal } = controller
    while (state === 'running' && workers < limiter.max && workers < unfinished.size) {
      workers++
      worker(signal)
        .catch(crash)
        .finally(() => {
          if (--workers === 0) onIdle()
        })
    }
  }

  async function run() {
    while (state === 'running') {
      if (unfinished.size > 0) {
        const idle = new Promise<void>((resolve) => (onIdle = resolve))
        staff()
        await idle
        if (state !== 'running') return
        if (failed.length > 0) return pause('errors')
      }
      if (unfinished.size === 0) {
        try {
          await onDrained?.()
        } catch (error) {
          // Cancelled by a pause. Resuming runs this last step again.
          if (state !== 'running') return
          throw error
        }
        // A pause during the last step leaves nothing to resume, so finish.
        if (unfinished.size === 0) {
          state = 'finished'
          pauseReason = null
        }
      }
    }
  }

  function watchForIdle() {
    if (!Number.isFinite(idleMs)) return
    // A timer, so that a scan waiting for its turn or a rate limit also pauses.
    idleTimer = setInterval(() => {
      if (Date.now() - lastSeen > idleMs) pause('idle')
    }, Math.min(Math.ceil(idleMs / 4), 5000))
    idleTimer.unref()
  }

  return {
    add(tasks: T[]) {
      for (const task of tasks) unfinished.add(task)
      queue.push(...tasks)
      if (workers > 0) staff()
    },
    /** Starts or resumes. A finished job starts again only if tasks were added. */
    start(onRun?: () => void) {
      lastSeen = Date.now()
      if (state === 'running' || (state === 'finished' && unfinished.size === 0)) return
      state = 'running'
      pauseReason = null
      const previous = running
      running = (async () => {
        // Let requests from before the pause settle, so no page is read twice.
        await previous
        if (state !== 'running') return
        controller = new AbortController()
        // Includes any task that an unexpected error left out of the queue.
        queue = [...new Set([...queue, ...failed, ...unfinished])]
        failed = []
        failures.clear()
        consecutiveFailures = 0
        lastError = null
        lastErrorKind = null
        watchForIdle()
        try {
          onRun?.()
          await run()
        } catch (error) {
          crash(error)
        } finally {
          clearInterval(idleTimer)
        }
      })()
    },
    pause: () => pause('user'),
    /** Records that someone is watching. */
    touch: () => {
      lastSeen = Date.now()
    },
    /** Resolves when the current run stops, for whatever reason. */
    settled: async () => {
      await running
    },
    /** Aborts when the job pauses. Pass it to every request. */
    get signal() {
      return controller.signal
    },
    remaining: (matches: (task: T) => boolean) => {
      let count = 0
      for (const task of unfinished) if (matches(task)) count++
      return count
    },
    get state() {
      return state
    },
    get pauseReason() {
      return pauseReason
    },
    get failedCount() {
      return failed.length
    },
    get lastError() {
      return lastError
    },
    get lastErrorKind() {
      return lastErrorKind
    },
  }
}
