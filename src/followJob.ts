import type { JobResult } from '../shared/jobs.ts'
import type { ApiError, ApiErrorCode } from '../shared/report.ts'
import type { JobAction } from './api.ts'

export interface JobView<J> {
  /** The last progress received. Kept when a later check fails. */
  job: J | null
  error: ApiError | null
  busy: boolean
  /** True when a failed check will be repeated without the user's help. */
  retrying: boolean
  /** True when the server lost a job this page was showing, as after a restart. */
  lost: boolean
}

/** A job and its controls. A saved report has no controls. */
export interface JobSource<J> extends JobView<J> {
  act: ((action: JobAction) => void) | null
}

export interface FollowOptions<J> {
  /** Starts the job if the server does not have it. */
  autoStart: boolean
  /** Rejects only when aborted. */
  control: (action: JobAction, signal: AbortSignal) => Promise<JobResult<J>>
  update: (patch: Partial<JobView<J>>) => void
  pollMs?: number
  retryMs?: number
  maxRetryMs?: number
}

/** Asking again cannot change these answers. */
const PERMANENT: ApiErrorCode[] = ['invalid_input', 'issuer_not_found', 'asset_not_found']

/** Runs actions on a server job, and keeps checking it while it runs. */
export function followJob<J extends { state: string; pauseReason?: string | null }>(options: FollowOptions<J>) {
  const { autoStart, control, update, pollMs = 1000, retryMs = 2000, maxRetryMs = 30_000 } = options
  let current = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  let failures = 0
  /** True once this page has seen the job run, until it stops for good. */
  let following = false
  /** True once the server has shown this page a job that had started. */
  let seen = false

  async function go(action: JobAction) {
    clearTimeout(timer)
    current.abort()
    current = new AbortController()
    const { signal } = current
    if (action !== 'read') {
      if (action === 'start' || action === 'restart') seen = false
      update({ busy: true, ...(!seen && { lost: false }) })
    }

    const ask = async (next: JobAction): Promise<JobResult<J>> => {
      try {
        return await control(next, signal)
      } catch {
        return { ok: false, error: { code: 'internal', message: 'SIFT could not read the reply from its server.' } }
      }
    }

    let sent = action
    let result = await ask(action)
    if (signal.aborted) return
    if (result.ok && result.job.state === 'not_started' && seen) update({ lost: true })
    if (result.ok && (action === 'read' || result.job.state === 'not_started')) {
      const { state, pauseReason } = result.job
      // A sleeping computer or background tab stops asking, so the server pauses
      // the scan. The page is asking again, so it carries on where it stopped.
      const unwatched = action === 'read' && following && state === 'paused' && pauseReason === 'idle'
      if (unwatched || (autoStart && state === 'not_started')) {
        update({ job: result.job, busy: true })
        sent = 'start'
        result = await ask('start')
        if (signal.aborted) return
      }
    }

    if (!result.ok) {
      // A start is never repeated by itself. Reading is always safe, and a job
      // that was running still needs watching after a failed pause.
      const retrying = !PERMANENT.includes(result.error.code) && (sent === 'read' || (sent === action && following))
      update({ error: result.error, busy: false, retrying })
      if (retrying) timer = setTimeout(go, Math.min(retryMs * 2 ** failures++, maxRetryMs), 'read')
      return
    }
    failures = 0
    following = result.job.state === 'running' || result.job.state === 'queued'
    seen = result.job.state !== 'not_started'
    update({ job: result.job, error: null, busy: false, retrying: false })
    if (following) timer = setTimeout(go, pollMs, 'read')
  }

  return {
    act: (action: JobAction) => {
      failures = 0
      void go(action)
    },
    stop() {
      clearTimeout(timer)
      current.abort()
    },
  }
}
