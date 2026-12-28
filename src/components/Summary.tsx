import { groupDigits } from '../../shared/decimal.ts'
import type { HolderScan } from '../../shared/holders.ts'
import type { PatternJob } from '../../shared/patterns.ts'
import type { AssetReport, CoverageStatus } from '../../shared/report.ts'
import type { TradingJob } from '../../shared/trading.ts'
import { count } from '../format.ts'

const COVERAGE: Record<CoverageStatus, string> = {
  complete: 'Complete',
  partial: 'Partial',
  unavailable: 'Unavailable',
  not_applicable: 'Not applicable',
}

function progress(job: HolderScan | TradingJob | PatternJob | null, waiting = 'Not started'): string {
  if (!job) return 'Loading'
  if (job.state === 'not_started') return waiting
  if (job.state === 'queued') return 'Queued'
  if (job.state === 'running') return 'In progress'
  if (job.state === 'paused') return 'Paused, partial'
  return COVERAGE[job.section.coverage.status]
}

interface Props {
  report: AssetReport
  holders: HolderScan | null
  trading: TradingJob | null
  patterns: PatternJob | null
}

/** Key figures, and what each part of the report covers. */
export function Summary({ report, holders, trading, patterns }: Props) {
  const held = holders && holders.state !== 'not_started' ? holders.section.data : null
  const traded = trading && trading.state !== 'not_started' ? trading.section.data : null
  const found = patterns && patterns.state !== 'not_started' ? patterns.section.data : null
  const settled = holders?.state === 'finished' && holders.section.coverage.status === 'complete'
  const topTen = held?.concentration.find((row) => row.top === 10)?.shareOfSupply
  const parts: [string, string, string][] = [
    ['findings', 'Findings', progress(patterns, 'Waiting for scans')],
    ['asset', 'Asset', COVERAGE[report.overview.coverage.status]],
    ['supply', 'Supply', COVERAGE[report.supply.coverage.status]],
    ['holders', 'Holders', progress(holders)],
    ['trading', 'Trading', progress(trading)],
    ['accounts', 'Accounts', found ? `${count(found.accounts.filter((entry) => entry.read).length)} examined` : 'On request'],
    ['issuer', 'Issuer', COVERAGE[report.issuer.coverage.status]],
  ]
  return (
    <>
      <dl className="stats">
        <div>
          <dt>{report.supply.coverage.status === 'partial' ? 'Supply found, incomplete' : 'Total supply'}</dt>
          <dd>{report.supply.data?.total ? groupDigits(report.supply.data.total.split('.')[0]!) : 'n/a'}</dd>
        </div>
        <div>
          <dt>{held && settled ? 'Accounts with a balance' : 'Accounts with a balance, so far'}</dt>
          <dd>{held ? count(held.positiveHolders) : 'n/a'}</dd>
        </div>
        <div>
          <dt>{held && held.denominators.supply === null ? 'Held by top 10, supply incomplete' : settled ? 'Held by top 10' : 'Held by top 10, so far'}</dt>
          <dd>{topTen ? `${topTen}%` : 'n/a'}</dd>
        </div>
        <div>
          <dt>{trading?.state === 'finished' ? 'Trades in 30 days' : 'Trades in 30 days, so far'}</dt>
          <dd>{traded ? count(traded.totals.trades30d) : 'n/a'}</dd>
        </div>
      </dl>
      <nav aria-label="Report sections">
        <ul className="contents">
          {parts.map(([id, label, status]) => (
            <li key={id}><a href={`#${id}`}>{label}</a> <span>{status}</span></li>
          ))}
        </ul>
      </nav>
    </>
  )
}
