import { type PauseReason, RECOVERY_SECONDS, type Waiting } from '../../shared/jobs.ts'
import { HorizonError, pause as sleep } from '../horizon/client.ts'
import type { Limiter } from '../horizon/limiter.ts'

const TASK_ATTEMPTS = 3
/** Each attempt at a request that times out already lasts up to 45 seconds. */
const TIMEOUT_ATTEMPTS = 2
/** This many failures in a row mean that Horizon, not one request, is the problem. */
const FAILURES_BEFORE_RECOVERY = 6
/** Successes in a row before a recovery counts as over, so a connection that comes and goes still reaches the limit. */
const STEADY = 10
/** A longer wait asked for by Horizon is left to the person to resume. */
const LONGEST_WAIT_MS = 600_000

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
  /** Waits before each automatic try when requests keep failing. Empty to pause at once. */
  recoveryMs?: number[]
}

/** Browsers can slow a hidden tab to one check a minute, so this allows two. */
export const IDLE_MS = 150_000

/** Runs resumable tasks with bounded concurrency, retries, pause and resume. */
export function createRunner<T>(options: RunnerOptions<T>) {
  const { limiter, owner, step, tolerate, onDrained, idleMs = IDLE_MS, recoveryMs = RECOVERY_SECONDS.map((seconds) => seconds * 1000) } = options
  let state: 'running' | 'paused' | 'finished' = 'paused'
  let pauseReason: PauseReason | null = null
  let queue: T[] = []
  /** Tasks that kept failing. Resume tries them again. */
  let failed: T[] = []
  const unfinished = new Set<T>()
  const failures = new Map<T, number>()
  let consecutiveFailures = 0
  let lastError: string | null = null
  let lastFailure: HorizonError | null = null
  /** The latest failure that asking again later could fix. */
  let passing: HorizonError | null = null
  /** Set when requests keep failing. Workers then stop taking tasks. */
  let stalled = false
  /** Set from the first wait until a request succeeds. Only one request is tried at a time. */
  let recovery: { until: number | null } | null = null
  let tries = 0
  let steady = 0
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
    recovery = null
    controller.abort()
  }

  /** Stops the job, not the server, after an error that nothing else handled. */
  function crash(cause: unknown) {
    console.error(cause)
    lastError = 'SIFT could not process what it had read.'
    lastFailure = null
    pause('errors')
  }

  function fail(task: T, cause: unknown): boolean {
    const error =
      cause instanceof HorizonError
        ? cause
        : new HorizonError('upstream', 'SIFT could not process a page.', '', 0, { permanent: true })
    if (error !== cause) console.error(cause)
    // A rate limit or a lost connection says nothing about this task, so it is
    // never a reason to drop it.
    if (error.kind !== 'rate_limited' && error.kind !== 'network' && tolerate?.(task, error)) {
      unfinished.delete(task)
      // One record Horizon cannot serve does not mean that Horizon is struggling.
      return error.kind === 'upstream' || error.kind === 'not_found'
    }
    lastError = error.message
    lastFailure = error
    if (!error.permanent) passing = error
    steady = 0
    const count = (failures.get(task) ?? 0) + 1
    failures.set(task, count)
    if (count < (error.kind === 'timeout' ? TIMEOUT_ATTEMPTS : TASK_ATTEMPTS)) queue.push(task)
    else failed.push(task)
    if (++consecutiveFailures >= FAILURES_BEFORE_RECOVERY || recovery) stalled = true
    return false
  }

  function succeed(task: T) {
    failures.delete(task)
    consecutiveFailures = 0
    if (++steady >= STEADY) tries = 0
    if (!recovery) return
    recovery = null
    lastError = null
    lastFailure = null
  }

  async function worker(signal: AbortSignal) {
    while (state === 'running' && !stalled) {
      const task = queue.shift()
      if (task === undefined) return
      try {
        await limiter.acquire(owner, signal)
      } catch {
        queue.unshift(task)
        return
      }
      let healthy: boolean | null = null
      try {
        // A pause or a failure may have arrived while this waited for its turn.
        if (signal.aborted || stalled) {
          queue.unshift(task)
          return
        }
        const result = await step(task)
        healthy = result.healthy
        const recovered = recovery !== null
        succeed(task)
        if (result.done) unfinished.delete(task)
        else queue.push(task)
        if (recovered) staff()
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
    while (state === 'running' && !stalled && workers < (recovery ? 1 : limiter.max) && workers < unfinished.size) {
      workers++
      worker(signal)
        .catch(crash)
        .finally(() => {
          if (--workers === 0) onIdle()
        })
    }
  }

  /** Waits, longer each time, before one request is tried again. False if the job has paused. */
  async function recover(): Promise<boolean> {
    const wait = recoveryMs[tries]
    if (!passing || wait === undefined || passing.waitMs > LONGEST_WAIT_MS) {
      pause('errors')
      return false
    }
    tries++
    const ms = Math.max(wait, passing.waitMs)
    passing = null
    // The task that just failed is last, so one bad request cannot block the rest.
    queue = [...new Set([...queue, ...failed])]
    failed = []
    failures.clear()
    consecutiveFailures = 0
    recovery = { until: Date.now() + ms }
    try {
      await sleep(ms, controller.signal)
    } catch {
      return false
    }
    recovery = { until: null }
    return true
  }

  async function run() {
    // Not `state`, which a quick resume may already have set to running again.
    const { signal } = controller
    while (state === 'running' && !signal.aborted) {
      if (unfinished.size > 0) {
        const idle = new Promise<void>((resolve) => (onIdle = resolve))
        staff()
        await idle
        if (signal.aborted) return
        // A request that was already under way may have succeeded since.
        const over = failed.length === 0 && consecutiveFailures === 0
        if ((stalled || failed.length > 0) && !over && !(await recover())) return
        stalled = false
      }
      if (unfinished.size === 0) {
        try {
          await onDrained?.()
        } catch (error) {
          // Cancelled by a pause. Resuming runs this last step again.
          if (signal.aborted) return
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
        lastFailure = null
        passing = null
        stalled = false
        tries = 0
        steady = 0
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
    /** The last failed request, until requests work again. */
    get lastFailure() {
      return lastFailure
    },
    /** Set while the job waits, or tries, to reach Horizon again. */
    get recovery(): Waiting | null {
      if (!recovery) return null
      const seconds = recovery.until === null ? null : Math.max(0, Math.ceil((recovery.until - Date.now()) / 1000))
      return { reason: 'recovering', seconds, attempt: tries, attempts: recoveryMs.length }
    },
  }
}
