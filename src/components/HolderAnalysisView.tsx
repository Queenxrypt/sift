import { useState } from 'react'
import { groupDigits } from '../../shared/decimal.ts'
import type { Holder, HolderAnalysis, ReconciliationRow } from '../../shared/holders.ts'
import { AccountLink } from './AccountLink.tsx'
import { Bar } from './Bar.tsx'
import { count, plural, shareLabel } from '../format.ts'

const SHOWN_FIRST = 10

function holderDetails(holder: Holder): string {
  const details: string[] = []
  if (holder.cannotSign) details.push('Locked: signers cannot authorize payments')
  else if (holder.activeSigners > 1) details.push(`${holder.activeSigners} signers`)
  if (holder.authorization === 'maintain_liabilities') details.push('Limited authorization')
  if (holder.authorization === 'unauthorized') details.push('Not authorized by issuer')
  if (holder.homeDomain) details.push(`States home domain ${holder.homeDomain}`)
  return details.map((detail) => `${detail}.`).join(' ')
}

function Finding({ data, finished }: { data: HolderAnalysis; finished: boolean }) {
  const top = data.concentration[0]!
  if (top.accounts === 0) {
    return (
      <p className="finding">
        {finished ? 'No account holds a positive balance of this asset.' : 'No positive balances found yet.'}
      </p>
    )
  }
  const who = top.accounts === 1 ? 'The largest account holds' : `The ${top.accounts} largest accounts hold`
  if (data.denominators.supply === null) {
    return (
      <p className="finding">
        {who} {top.shareOfTrustlines === null ? `${groupDigits(top.amount)} units` : `${shareLabel(top.shareOfTrustlines, top.amount)} of trustline balances`}
        {!finished && ' so far'}. The share of total supply is unavailable, because Horizon&rsquo;s supply figures are incomplete.
      </p>
    )
  }
  const share = shareLabel(top.shareOfSupply, top.amount)
  if (finished) return <p className="finding">{who} {share} of total supply.</p>
  return (
    <p className="finding">
      {who} {share} of total supply so far.
      {top.maxShareOfSupply !== null &&
        ` The final figure should be between ${share} and ${top.maxShareOfSupply}%, unless balances move during the scan.`}
    </p>
  )
}

function Concentration({ data, finished }: { data: HolderAnalysis; finished: boolean }) {
  return (
    <>
      <h4>Concentration</h4>
      <table>
        <thead>
          <tr>
            <th scope="col">Largest accounts</th>
            <th scope="col" className="number">Combined balance</th>
            <th scope="col" className="number">Share of supply</th>
            <th scope="col" className="number">Share of trustline balances</th>
          </tr>
        </thead>
        <tbody>
          {data.concentration.map((row) => (
            <tr key={row.top}>
              <th scope="row">
                Top {row.top}{row.accounts < row.top && ` (${row.accounts} found)`}
                <Bar share={row.shareOfSupply} />
              </th>
              <td className="number">{groupDigits(row.amount)}</td>
              <td className="number">{shareLabel(row.shareOfSupply, row.amount)}</td>
              <td className="number">{shareLabel(row.shareOfTrustlines, row.amount)} of trustlines</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="calculation">
        Combined balance divided by total supply across all balance locations (
        {data.denominators.supply === null ? 'unavailable, as Horizon’s supply figures are incomplete' : groupDigits(data.denominators.supply)}), and by account trustline balances alone (
        {data.denominators.trustlines === null ? 'not returned' : groupDigits(data.denominators.trustlines)}
        ).{!finished && ' These shares can only rise as more accounts are read, unless balances move.'}
      </p>
    </>
  )
}

function Largest({ data, finished }: { data: HolderAnalysis; finished: boolean }) {
  const [all, setAll] = useState(false)
  const { holders } = data
  if (holders.length === 0) return null
  const confirmed = holders.filter((holder) => holder.rankConfirmed).length
  return (
    <>
      <h4>Largest accounts</h4>
      {!finished && (
        <p className="calculation">
          {confirmed === 0
            ? 'No ranks are settled yet. An account still to be read could be larger than any of these.'
            : `The first ${confirmed} ${confirmed === 1 ? 'rank is' : 'ranks are'} settled: the balance still to be read is smaller than each of them. Later ranks may change.`}
        </p>
      )}
      <table>
        <thead>
          <tr>
            <th scope="col">Account</th>
            <th scope="col" className="number">Balance</th>
            <th scope="col" className="number">Share of supply</th>
          </tr>
        </thead>
        <tbody>
          {(all ? holders : holders.slice(0, SHOWN_FIRST)).map((holder, index) => (
            <tr key={holder.account}>
              <th scope="row">
                <span className="rank">{index + 1}</span>
                <AccountLink address={holder.account} />
                <span className="detail">
                  {holderDetails(holder)}{' '}
                  <a href={holder.evidenceUrl} target="_blank" rel="noreferrer">Horizon record</a>
                </span>
              </th>
              <td className="number">{groupDigits(holder.balance)}</td>
              <td className="number">{shareLabel(holder.shareOfSupply, holder.balance)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {holders.length > SHOWN_FIRST && (
        <button type="button" className="secondary show-more" onClick={() => setAll(!all)}>
          {all ? `Show top ${SHOWN_FIRST}` : `Show top ${holders.length}`}
        </button>
      )}
    </>
  )
}

function Distribution({ data }: { data: HolderAnalysis }) {
  if (data.distribution.length === 0) return null
  return (
    <>
      <h4>Balance distribution</h4>
      <table>
        <thead>
          <tr>
            <th scope="col">Balance held</th>
            <th scope="col" className="number">Combined balance</th>
            <th scope="col" className="number">Share of balances read</th>
            <th scope="col" className="number">Accounts</th>
          </tr>
        </thead>
        <tbody>
          {data.distribution.map((band) => (
            <tr key={band.label}>
              <th scope="row">{band.label}<Bar share={band.shareOfTrustlines} /></th>
              <td className="number">{groupDigits(band.amount)}</td>
              <td className="number">{shareLabel(band.shareOfTrustlines, band.amount)}</td>
              <td className="number">{plural(band.accounts, 'account')}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="calculation">
        Accounts with a positive balance, grouped by size. {plural(data.zeroBalances, 'account')} with
        a zero balance {data.zeroBalances === 1 ? 'is' : 'are'} left out.
      </p>
    </>
  )
}

function Pools({ data }: { data: HolderAnalysis }) {
  if (data.pools.largest.length === 0) return null
  return (
    <>
      <h4>Largest liquidity pools</h4>
      <table>
        <thead>
          <tr>
            <th scope="col">Pool</th>
            <th scope="col" className="number">Balance</th>
            <th scope="col" className="number">Share of supply</th>
          </tr>
        </thead>
        <tbody>
          {data.pools.largest.map((pool) => (
            <tr key={pool.id}>
              <th scope="row">
                Paired with {pool.pairedWith}
                <a className="address detail" href={pool.evidenceUrl} target="_blank" rel="noreferrer">
                  {pool.id}
                </a>
              </th>
              <td className="number">{groupDigits(pool.balance)}</td>
              <td className="number">{shareLabel(pool.shareOfSupply, pool.balance)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="calculation">
        {plural(data.pools.found, 'pool')} found. Pools are shared reserves, so they are not ranked
        with accounts or counted in concentration.
      </p>
    </>
  )
}

const RESULT: Record<ReconciliationRow['status'], string> = {
  match: 'Matches',
  difference: '',
  incomplete: 'Scan incomplete',
  total_only: 'Total only',
}

function withCount(amount: string | null, records: number | null, missing: string) {
  if (amount === null) return missing
  return (
    <span>
      {groupDigits(amount)}
      {records !== null && <span className="detail">{plural(records, 'record')}</span>}
    </span>
  )
}

function Reconciliation({ data }: { data: HolderAnalysis }) {
  const moved = data.movementDuringScan
  const differs = data.reconciliation.some((row) => row.status === 'difference')
  return (
    <>
      <h4>Check against Horizon&rsquo;s supply figures</h4>
      <table className="labelled">
        <thead>
          <tr>
            <th scope="col">Balance location</th>
            <th scope="col" className="number">Found by SIFT</th>
            <th scope="col" className="number">Reported by Horizon</th>
            <th scope="col" className="number">Difference</th>
          </tr>
        </thead>
        <tbody>
          {data.reconciliation.map((row) => (
            <tr key={row.location}>
              <th scope="row">{row.location}</th>
              <td className="number" data-label="Found by SIFT">
                {withCount(row.found, row.foundCount, 'Not listed')}
              </td>
              <td className="number" data-label="Reported by Horizon">
                {withCount(row.reported, row.reportedCount, 'Not returned')}
              </td>
              <td className="number" data-label="Difference">
                {row.status === 'difference' ? groupDigits(row.difference!) : RESULT[row.status]}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="calculation">
        Difference is the balance SIFT found minus the balance Horizon reports.
        {differs &&
          ' Accounts are read one page at a time while balances keep moving, so a small difference is expected on an active asset. A large one would mean records were missed.'}
        {differs && moved !== null &&
          ` Horizon’s own trustline total changed by ${groupDigits(moved)} during the scan.`}
      </p>
    </>
  )
}

export function HolderAnalysisView({ data, finished }: { data: HolderAnalysis; finished: boolean }) {
  const contracts = data.reconciliation.find((row) => row.location === 'Contracts')
  return (
    <>
      <Finding data={data} finished={finished} />
      <dl className="stats">
        <div><dt>Trustlines found</dt><dd>{count(data.trustlinesFound)}</dd></div>
        <div><dt>With a positive balance</dt><dd>{count(data.positiveHolders)}</dd></div>
        <div><dt>With a zero balance</dt><dd>{count(data.zeroBalances)}</dd></div>
        <div>
          <dt>Contracts, not ranked</dt>
          <dd>{contracts?.reportedCount == null ? 'n/a' : count(contracts.reportedCount)}</dd>
        </div>
      </dl>
      <Concentration data={data} finished={finished} />
      <Largest data={data} finished={finished} />
      <Distribution data={data} />
      <Pools data={data} />
      <Reconciliation data={data} />
    </>
  )
}
