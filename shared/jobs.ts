import type { ApiError, Section } from './report.ts'

export type PauseReason = 'user' | 'idle' | 'errors'

/** Long-running work on the server, with whatever it has found so far. */
export type Job<Progress, Data> =
  | { state: 'not_started' }
  | {
      state: 'running' | 'paused' | 'finished'
      pauseReason: PauseReason | null
      progress: Progress
      section: Section<Data>
    }

export type StartedJob<Progress, Data> = Exclude<Job<Progress, Data>, { state: 'not_started' }>

export type JobResult<J> = { ok: true; job: J } | { ok: false; error: ApiError }
