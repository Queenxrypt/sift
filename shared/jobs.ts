import type { ApiError, Section } from './report.ts'

export type PauseReason = 'user' | 'idle' | 'errors'

/** Horizon's documented limit for one IP address. Every request counts, retries included. */
export const REQUESTS_PER_HOUR = 3600
/** Kept back from scans, so that looking up an asset stays quick. */
export const RESERVED_FOR_LOOKUPS = 360
/** Smooths bursts. Horizon states no limit per second. */
export const REQUESTS_PER_SECOND = 20

/** The least time a scan of this many requests can take within the hourly limit. */
export function minimumSeconds(requests: number): number {
  const perHour = REQUESTS_PER_HOUR - RESERVED_FOR_LOOKUPS
  const fullHours = Math.max(0, Math.ceil(requests / perHour) - 1)
  return fullHours * 3600 + Math.ceil((requests - fullHours * perHour) / REQUESTS_PER_SECOND)
}

/**
 * Waits before each automatic try after Horizon requests keep failing. After the
 * last, about nine minutes of waiting in all, the scan pauses until resumed.
 */
export const RECOVERY_SECONDS = [5, 10, 20, 40, 80, 120, 120, 120]

/** Why nothing seems to be happening. Requests are shared, so most of these affect every scan. */
export interface Waiting {
  reason: 'rate_limited' | 'budget' | 'retrying' | 'slow' | 'recovering'
  /** Time until requests continue, when it is known. */
  seconds: number | null
  /** Which automatic try comes next, or is under way, when recovering. */
  attempt?: number
  attempts?: number
}

/** Long-running work on the server, with whatever it has found so far. */
export type Job<Progress, Data> =
  | { state: 'not_started' }
  | {
      /** A queued job starts by itself when another one stops. */
      state: 'queued' | 'running' | 'paused' | 'finished'
      pauseReason: PauseReason | null
      progress: Progress
      section: Section<Data>
      waiting?: Waiting | null
      /** Queued jobs that will be considered before this one. */
      ahead?: number
      /** Finished work is shared, so it cannot be repeated before this time. */
      restartAt?: string | null
    }

export type StartedJob<Progress, Data> = Exclude<Job<Progress, Data>, { state: 'not_started' }>

export type JobResult<J> = { ok: true; job: J } | { ok: false; error: ApiError }
