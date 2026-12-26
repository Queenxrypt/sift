import { useEffect, useRef, useState } from 'react'
import type { AssetId } from '../../shared/assetId.ts'
import { AUTO_START_REQUESTS, estimateRequests, type HolderScan } from '../../shared/holders.ts'
import type { ApiError, Supply } from '../../shared/report.ts'
import { holderScan, type ScanAction } from '../api.ts'
import { count, duration } from '../format.ts'
import { HolderAnalysisView } from './HolderAnalysisView.tsx'
import { ReportSection } from './ReportSection.tsx'

const TITLE = 'Account holders and concentration'
const POLL_MS = 1000

function expectedTrustlines(supply: Supply | null): number | null {
  const rows = supply?.components.filter((row) => row.key.startsWith('trustlines_')) ?? []
  return rows.length > 0 && rows.every((row) => row.count !== null)
    ? rows.reduce((sum, row) => sum + row.count!, 0)
    : null
}

/** Runs one action, then polls while the scan is running. */
function useHolderScan(asset: AssetId, autoStart: boolean) {
  const [scan, setScan] = useState<HolderScan | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  const [busy, setBusy] = useState(false)
  const perform = useRef<(action: ScanAction) => void>(() => {})
  const { code, issuer } = asset

  useEffect(() => {
    const target = { code, issuer }
    let current = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined

    async function go(action: ScanAction, first = false) {
      clearTimeout(timer)
      current.abort()
      current = new AbortController()
      const { signal } = current
      if (action !== 'read') setBusy(true)
      try {
        let result = await holderScan(action, target, signal)
        if (first && autoStart && result.ok && result.scan.state === 'not_started') {
          result = await holderScan('start', target, signal)
        }
        if (signal.aborted) return
        setBusy(false)
        if (!result.ok) return setError(result.error)
        setError(null)
        setScan(result.scan)
        if (result.scan.state === 'running') timer = setTimeout(go, POLL_MS, 'read')
      } catch {
        // Aborted: replaced by a newer action, or the report was closed.
      }
    }

    perform.current = go
    go('read', true)
    return () => {
      clearTimeout(timer)
      current.abort()
    }
  }, [code, issuer, autoStart])

  return { scan, error, busy, act: (action: ScanAction) => perform.current(action) }
}

const PAUSE_TEXT = {
  user: 'Scan paused. Progress is kept while the SIFT server is running.',
  idle: 'Scan paused because this report was not open. Progress has been kept.',
  errors: 'Scan stopped because Horizon requests kept failing. Resuming continues from where it stopped.',
}

export function Holders({ asset, supply }: { asset: AssetId; supply: Supply | null }) {
  const expected = expectedTrustlines(supply)
  const requests = expected === null ? null : estimateRequests(expected)
  const { scan, error, busy, act } = useHolderScan(
    asset,
    requests !== null && requests <= AUTO_START_REQUESTS,
  )

  const failure = error && (
    <div className="scan" role="alert">
      <p>{error.message}</p>
      <button type="button" className="secondary" onClick={() => act('read')}>Reconnect</button>
    </div>
  )

  if (!scan || scan.state === 'not_started') {
    return (
      <section className="report-section">
        <header>
          <h3>{TITLE}</h3>
          <span className="status status-not_applicable">{scan ? 'Not started' : 'Loading'}</span>
        </header>
        {failure}
        {scan && !failure && (
          <div className="scan">
            <p>
              {expected === null
                ? 'Horizon did not report how many trustlines this asset has, so the size of the scan is unknown.'
                : `This asset has ${count(expected)} trustlines. Reading all of them takes about ${count(requests!)} Horizon requests and may download a large amount of data.`}{' '}
              Results appear as the scan runs, and you can pause it at any time. Keep this page open
              while it runs.
            </p>
            <button type="button" disabled={busy} onClick={() => act('start')}>
              {busy ? 'Starting…' : 'Scan holders'}
            </button>
          </div>
        )}
      </section>
    )
  }

  const { state, progress, pauseReason, section } = scan
  const lead = (
    <>
      {failure}
      {state !== 'finished' && (
        <div className="scan">
          <progress
            aria-label="Holder scan progress"
            max={100}
            value={progress.percent ?? undefined}
          />
          <p>
            {count(progress.trustlinesFound)}
            {progress.trustlinesExpected !== null && ` of ${count(progress.trustlinesExpected)}`}{' '}
            trustlines read{progress.percent !== null && ` (${progress.percent}%)`}.{' '}
            {state === 'running' &&
              progress.secondsRemaining !== null &&
              `About ${duration(progress.secondsRemaining)} left. `}
            {pauseReason && PAUSE_TEXT[pauseReason]}
          </p>
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => act(state === 'running' ? 'pause' : 'start')}
          >
            {state === 'running' ? 'Pause scan' : 'Resume scan'}
          </button>
        </div>
      )}
    </>
  )

  return (
    <ReportSection
      title={TITLE}
      section={section}
      statusLabel={state === 'running' ? 'Scanning, partial' : undefined}
      lead={lead}
    >
      {(data) => (
        <>
          <HolderAnalysisView data={data} finished={state === 'finished'} />
          {state === 'finished' && (
            <button type="button" className="secondary show-more" disabled={busy} onClick={() => act('restart')}>
              Scan again
            </button>
          )}
        </>
      )}
    </ReportSection>
  )
}
