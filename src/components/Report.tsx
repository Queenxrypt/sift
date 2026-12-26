import { groupDigits } from '../../shared/decimal.ts'
import type { AssetFlags, AssetReport } from '../../shared/report.ts'
import { AccountLink } from './AccountLink.tsx'
import { AccountSearch } from './AccountSearch.tsx'
import { Holders } from './Holders.tsx'
import { ReportSection } from './ReportSection.tsx'
import { SupplyTable } from './SupplyTable.tsx'
import { Trading } from './Trading.tsx'

const FLAGS: [keyof AssetFlags, string][] = [
  ['authRequired', 'Issuer approval required to hold'],
  ['authRevocable', 'Issuer can revoke authorization'],
  ['authClawbackEnabled', 'Issuer can claw back balances'],
  ['authImmutable', 'Issuer flags are locked'],
]

export function Report({ report }: { report: AssetReport }) {
  const { asset, overview, supply, issuer } = report
  return (
    <article className="report">
      <h2>{asset.code}</h2>
      <p className="address">{asset.issuer}</p>

      <ReportSection title="Asset" section={overview}>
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

      <ReportSection title="Supply by balance location" section={supply}>
        {(data) => <SupplyTable supply={data} />}
      </ReportSection>

      <Holders asset={asset} supply={supply.data} />

      <Trading asset={asset} supply={supply.data} />

      <AccountSearch asset={asset} />

      <ReportSection title="Issuer account" section={issuer}>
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
        This version covers asset identity, issuer, supply, holders, trading and single
        accounts. Patterns across accounts have not been investigated.
      </p>
    </article>
  )
}
