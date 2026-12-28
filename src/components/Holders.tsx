import type { AssetId } from '../../shared/assetId.ts'
import { AUTO_START_REQUESTS, estimateRequests, type HolderScan } from '../../shared/holders.ts'
import type { Supply } from '../../shared/report.ts'
import { count, duration } from '../format.ts'
import { useJob } from '../useJob.ts'
import { HolderAnalysisView } from './HolderAnalysisView.tsx'
import { JobFailure, JobProgress } from './JobStatus.tsx'
import { ReportSection } from './ReportSection.tsx'

const TITLE = 'Account holders and concentration'

function expectedTrustlines(supply: Supply | null): number | null {
  const rows = supply?.components.filter((row) => row.key.startsWith('trustlines_')) ?? []
  return rows.length > 0 && rows.every((row) => row.count !== null)
    ? rows.reduce((sum, row) => sum + row.count!, 0)
    : null
}

/** Held by the report, as the findings also depend on this scan. */
export function useHolderScan(asset: AssetId, supply: Supply | null) {
  const expected = expectedTrustlines(supply)
  const requests = expected === null ? null : estimateRequests(expected)
  const scan = useJob<HolderScan>('/api/holders', asset, requests !== null && requests <= AUTO_START_REQUESTS)
  return { ...scan, expected, requests }
}

export function Holders({ scan: source }: { scan: ReturnType<typeof useHolderScan> }) {
  const { job: scan, error, busy, retrying, act, expected, requests } = source
  const failure = error && <JobFailure error={error} retrying={retrying} onReconnect={() => act('read')} />

  if (!scan || scan.state === 'not_started') {
    return (
      <section className="report-section" id="holders">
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
        <JobProgress
          label="Holder scan progress"
          percent={progress.percent}
          running={state === 'running'}
          pauseReason={pauseReason}
          busy={busy}
          act={act}
        >
          {count(progress.trustlinesFound)}
          {progress.trustlinesExpected !== null && ` of ${count(progress.trustlinesExpected)}`}{' '}
          trustlines read{progress.percent !== null && ` (${progress.percent}%)`}.{' '}
          {state === 'running' &&
            progress.secondsRemaining !== null &&
            `About ${duration(progress.secondsRemaining)} left. `}
        </JobProgress>
      )}
    </>
  )

  return (
    <ReportSection
      id="holders"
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
