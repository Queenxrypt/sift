import type { AssetId } from '../../shared/assetId.ts'
import type { Supply } from '../../shared/report.ts'
import { AUTO_START_POOLS, type TradingJob } from '../../shared/trading.ts'
import { count, plural } from '../format.ts'
import type { JobSource } from '../followJob.ts'
import { useJob } from '../useJob.ts'
import { timeNeeded } from './Holders.tsx'
import { JobFailure, JobProgress, LOST_TEXT, RestartButton, workLabel } from './JobStatus.tsx'
import { OrderBookHistory } from './OrderBookHistory.tsx'
import { ReportSection } from './ReportSection.tsx'
import { TradingView } from './TradingView.tsx'

const TITLE = 'Trading pairs and activity'
/** Finding pairs and past activity takes about this many, whatever the asset. */
const FIXED_REQUESTS = 100

export interface TradingSource extends JobSource<TradingJob> {
  pools: number | null
}

/** Held by the report, as the findings also depend on this scan. */
export function useTradingScan(asset: AssetId, supply: Supply | null) {
  const pools = supply?.components.find((row) => row.key === 'liquidity_pools')?.count ?? null
  const scan = useJob<TradingJob>('/api/trading', asset, pools !== null && pools <= AUTO_START_POOLS)
  return { ...scan, pools }
}

export function Trading({ asset, scan }: { asset: AssetId; scan: TradingSource }) {
  const { job, error, busy, retrying, lost, act, pools } = scan
  const failure = error && <JobFailure error={error} retrying={retrying} onReconnect={() => act?.('read')} />

  if (!job || job.state === 'not_started') {
    return (
      <section className="report-section" id="trading">
        <header>
          <h3>{TITLE}</h3>
          <span className="status status-not_applicable">{job ? 'Not started' : 'Loading'}</span>
        </header>
        {failure}
        {job && !failure && (
          <div className="scan">
            {lost && <p>{LOST_TEXT}</p>}
            <p>
              {pools === null
                ? 'Horizon did not report how many pools hold this asset, so the size of this scan is unknown.'
                : `This asset is in ${plural(pools, 'liquidity pool')}, so it may have many trading pairs. Reading them takes at least ${count(pools + FIXED_REQUESTS)} Horizon requests, often several times that, and ${timeNeeded(pools + FIXED_REQUESTS)}. A closer estimate appears once the pairs are known.`}{' '}
              Results appear as the scan runs, and you can pause it at any time. Keep this page open
              while it runs.
            </p>
            <button type="button" disabled={busy} onClick={() => act?.('start')}>
              {busy ? 'Starting…' : 'Scan trading activity'}
            </button>
          </div>
        )}
      </section>
    )
  }

  const { state, progress, section } = job
  const finished = state === 'finished'
  const percent =
    progress.phase !== 'reading' || progress.pairsFound === 0
      ? null
      : Math.min(99, Math.floor((progress.pairsRead / progress.pairsFound) * 100))

  return (
    <ReportSection
      id="trading"
      title={TITLE}
      section={section}
      statusLabel={workLabel(state, 'Scanning, partial')}
      lead={
        <>
          {failure}
          {!finished && (
            <JobProgress
              label="Trading scan progress"
              percent={percent}
              job={job}
              busy={busy}
              lost={lost}
              act={act}
            >
              {progress.phase === 'finding' ? 'Looking for trading pairs. ' : ''}
              {plural(progress.pairsFound, 'possible pair')} found, {count(progress.pairsRead)} read.
              {progress.phase === 'older' && ` Reading older order-book trades: ${plural(progress.olderPages, 'extra page')} so far.`}
              {` ${count(progress.requests)} Horizon requests made`}
              {state === 'running' && progress.phase !== 'finding' && `, and at least ${count(progress.requestsLeft)} to go`}.
            </JobProgress>
          )}
        </>
      }
    >
      {(data) => (
        <>
          <TradingView data={data} code={asset.code} finished={finished} />
          <OrderBookHistory
            orderBook={data.orderBook}
            historyStart={data.historyStart}
            finished={finished}
            busy={busy}
            onOlder={act && (() => act('older'))}
          />
          {finished && act && (
            <RestartButton label="Scan again" busy={busy} restartAt={job.restartAt} onRestart={() => act('restart')} />
          )}
        </>
      )}
    </ReportSection>
  )
}
