import type { ReactNode } from 'react'
import type { PauseReason } from '../../shared/jobs.ts'
import type { ApiError } from '../../shared/report.ts'
import type { JobAction } from '../api.ts'

const PAUSE_TEXT: Record<PauseReason, string> = {
  user: 'Paused. Progress is kept while the SIFT server is running.',
  idle: 'Paused because this report was not open for five minutes. Progress has been kept, and resuming continues from there.',
  errors: 'Stopped because Horizon requests kept failing. Resuming continues from where it stopped.',
}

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

interface ProgressProps {
  label: string
  percent: number | null
  running: boolean
  pauseReason: PauseReason | null
  busy: boolean
  act: (action: JobAction) => void
  children: ReactNode
}

export function JobProgress({ label, percent, running, pauseReason, busy, act, children }: ProgressProps) {
  return (
    <div className="scan">
      <progress aria-label={label} max={100} value={percent ?? undefined} />
      <p>{children} {pauseReason && PAUSE_TEXT[pauseReason]}</p>
      <button
        type="button"
        className="secondary"
        disabled={busy}
        onClick={() => act(running ? 'pause' : 'start')}
      >
        {running ? 'Pause scan' : 'Resume scan'}
      </button>
    </div>
  )
}
