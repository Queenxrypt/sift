import { groupDigits } from '../../shared/decimal.ts'
import type { PatternJob } from '../../shared/patterns.ts'
import type { AssetFlags, AssetReport } from '../../shared/report.ts'
import type { ReactNode } from 'react'
import type { JobSource } from '../followJob.ts'
import { useJob } from '../useJob.ts'
import { AccountLink } from './AccountLink.tsx'
import { AccountSearch } from './AccountSearch.tsx'
import { Findings } from './Findings.tsx'
import { Holders, type HolderSource, useHolderScan } from './Holders.tsx'
import { ReportSection } from './ReportSection.tsx'
import { SupplyTable } from './SupplyTable.tsx'
import { Summary } from './Summary.tsx'
import { Trading, type TradingSource, useTradingScan } from './Trading.tsx'

const FLAGS: [keyof AssetFlags, string][] = [
  ['authRequired', 'Issuer approval required to hold'],
  ['authRevocable', 'Issuer can revoke authorization'],
  ['authClawbackEnabled', 'Issuer can claw back balances'],
  ['authImmutable', 'Issuer flags are locked'],
]

/** A live investigation: its sections follow jobs on the server. */
export function Report({ report }: { report: AssetReport }) {
  const { asset, supply } = report
  const holders = useHolderScan(asset, supply.data)
  const trading = useTradingScan(asset, supply.data)
  const settled = holders.job?.state === 'finished' && trading.job?.state === 'finished'
  const patterns = useJob<PatternJob>('/api/patterns', asset, settled)
  return <ReportView report={report} holders={holders} trading={trading} patterns={patterns} accounts={<AccountSearch asset={asset} />} />
}

interface ViewProps {
  report: AssetReport
  holders: HolderSource
  trading: TradingSource
  patterns: JobSource<PatternJob>
  /** The part about choosing an account, which a saved report limits. */
  accounts: ReactNode
  /** Shown under the asset's name. */
  notice?: ReactNode
}

/** Lays out an investigation, whether live or saved. */
export function ReportView({ report, holders, trading, patterns, accounts, notice }: ViewProps) {
  const { asset, overview, supply, issuer } = report
  return (
    <article className="report">
      <h2>{asset.code}</h2>
      <p className="address">{asset.issuer}</p>
      {notice}

      <Summary report={report} holders={holders.job} trading={trading.job} patterns={patterns.job} />

      <Findings source={patterns} holders={holders.job} trading={trading.job} />

      <ReportSection id="asset" title="Asset" section={overview}>
        {(data) => (
          <dl className="facts">
            <dt>Asset code</dt>
            <dd>{asset.code}</dd>
            <dt>Issuer</dt>
            <dd><AccountLink address={asset.issuer} /></dd>
            <dt>Asset type</dt>
            <dd><code>{data.assetType}</code></dd>
            <dt>Asset contract ID</dt>
            <dd className="address">{data.contractId ?? 'Not returned'}</dd>
            {data.flags
              ? FLAGS.map(([key, label]) => (
                  <div className="pair" key={key}>
                    <dt>{label}</dt>
                    <dd>{data.flags![key] ? 'Yes' : 'No'}</dd>
                  </div>
                ))
              : <><dt>Issuer controls</dt><dd>Not returned</dd></>}
          </dl>
        )}
      </ReportSection>

      <ReportSection id="supply" title="Supply by balance location" section={supply}>
        {(data) => <SupplyTable supply={data} />}
      </ReportSection>

      <Holders scan={holders} />

      <Trading asset={asset} scan={trading} />

      {accounts}

      <ReportSection id="issuer" title="Issuer account" section={issuer}>
        {(data) => (
          <dl className="facts">
            <dt>Home domain</dt>
            <dd className="break">{data.homeDomain ?? 'Not set'}</dd>
            <dt>Last modified</dt>
            <dd>
              {data.lastModifiedAt
                ? `${data.lastModifiedAt.slice(0, 19).replace('T', ' ')} UTC`
                : 'Not returned'}
              {data.lastModifiedLedger && `, ledger ${groupDigits(String(data.lastModifiedLedger))}`}
            </dd>
          </dl>
        )}
      </ReportSection>

      <p className="scope-note">
        This report uses public Stellar Mainnet records from Horizon. It describes accounts and
        transactions, not people, and does not decide whether anyone acted wrongly.
      </p>
    </article>
  )
}
