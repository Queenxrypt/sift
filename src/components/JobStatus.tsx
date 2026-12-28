import { type ReactNode, useEffect, useState } from 'react'
import type { PauseReason, StartedJob, Waiting } from '../../shared/jobs.ts'
import type { ApiError } from '../../shared/report.ts'
import type { JobAction } from '../api.ts'
import { duration, plural } from '../format.ts'

const PAUSE_TEXT: Record<PauseReason, string> = {
  user: 'Paused. Progress is kept while the SIFT server is running.',
  idle: 'Paused because this report was not open for a few minutes. Progress has been kept, and resuming continues from there.',
  errors: 'Paused because Horizon requests kept failing. Everything read so far is kept, and resuming continues from there.',
}

/** Says why a running scan is not moving. */
export function waitingText({ reason, seconds, attempt, attempts }: Waiting): string {
  const time = seconds === null ? '' : duration(seconds)
  switch (reason) {
    case 'rate_limited':
      return `Horizon is limiting requests. SIFT will continue by itself in ${time}.`
    case 'budget':
      return `SIFT has used its share of Horizon requests for this hour. It will continue by itself in about ${time}.`
    case 'retrying':
      return 'A Horizon request failed, so SIFT is trying it again.'
    case 'slow':
      return 'Horizon is taking longer than usual to answer. SIFT is still waiting.'
    case 'recovering':
      return `Horizon requests are failing. Everything read so far is kept, and SIFT ${seconds ? `will try again by itself in ${time}` : 'is trying again now'} (try ${attempt} of ${attempts}).`
  }
}

/** Replaces the coverage label while a job is under way. */
export const workLabel = (state: string, running: string) =>
  state === 'running' ? running : state === 'queued' ? 'Queued' : undefined

interface FailureProps {
  error: ApiError
  retrying: boolean
  onReconnect: () => void
}

export function JobFailure({ error, retrying, onReconnect }: FailureProps) {
  return (
    <div className="scan" role="alert">
      <p>{error.message}{retrying && ' Trying again automatically.'}</p>
      <button type="button" className="secondary" onClick={onReconnect}>{retrying ? 'Try now' : 'Reconnect'}</button>
    </div>
  )
}

/** Shown when the server no longer has a job that this page was following. */
export const LOST_TEXT = 'The server no longer has the earlier progress. This happens when it restarts, or makes room for other scans.'

interface ProgressProps {
  label: string
  percent: number | null
  job: Pick<StartedJob<unknown, unknown>, 'state' | 'pauseReason' | 'waiting' | 'ahead'>
  busy: boolean
  /** True when this job replaces one that the server lost. */
  lost?: boolean
  act: ((action: JobAction) => void) | null
  children: ReactNode
}

export function JobProgress({ label, percent, job, busy, lost, act, children }: ProgressProps) {
  const { state, pauseReason, waiting, ahead = 0 } = job
  const queued = state === 'queued'
  const stoppable = queued || state === 'running'
  return (
    <div className="scan">
      <progress aria-label={label} max={100} value={(queued ? 0 : percent) ?? undefined} />
      {lost && <p>{LOST_TEXT} It is being read again from the start.</p>}
      {queued && (
        <p>
          Queued. SIFT is running as many scans as it can, and this one will start by itself
          {ahead > 0 && `, after ${plural(ahead, 'other')}`}. Keep this page open.
        </p>
      )}
      <p>{children} {pauseReason && PAUSE_TEXT[pauseReason]}</p>
      {state === 'running' && waiting && <output className="waiting">{waitingText(waiting)}</output>}
      <button
        type="button"
        className="secondary"
        disabled={busy}
        onClick={() => act?.(stoppable ? 'pause' : 'start')}
      >
        {queued ? 'Leave queue' : stoppable ? 'Pause scan' : 'Resume scan'}
      </button>
    </div>
  )
}

interface AgainProps {
  label: string
  busy: boolean
  /** Before this time the server keeps the finished result, as others share it. */
  restartAt?: string | null
  onRestart: () => void
}

export function RestartButton({ label, busy, restartAt = null, onRestart }: AgainProps) {
  const [now, setNow] = useState(() => Date.now())
  const early = restartAt !== null && Date.parse(restartAt) > now
  useEffect(() => {
    if (restartAt === null) return
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, Date.parse(restartAt) - Date.now()) + 100)
    return () => clearTimeout(timer)
  }, [restartAt])
  return (
    <div className="again">
      <button type="button" className="secondary" disabled={busy || early} onClick={onRestart}>{label}</button>
      {early && (
        <p className="detail">
          Everyone who opens this asset shares this result, so it can be repeated from {restartAt!.slice(11, 16)} UTC.
        </p>
      )}
    </div>
  )
}
