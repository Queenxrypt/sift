import { useState } from 'react'
import type {
  AccountActivity,
  AccountInvestigation,
  FlowTotal,
  Transfer,
  TransferKind,
} from '../../shared/account.ts'
import type { AssetId } from '../../shared/assetId.ts'
import { groupDigits, percentOf } from '../../shared/decimal.ts'
import type { Supply } from '../../shared/report.ts'
import { count, plural, shareLabel } from '../format.ts'
import { AccountLink } from './AccountLink.tsx'
import { Bar } from './Bar.tsx'

const SHOWN_FIRST = 10

const KIND_LABELS: Record<TransferKind, string> = {
  payment: 'Payments',
  path_payment: 'Path payments',
  conversion: 'Conversions to or from another asset',
  trade: 'Order-book trades',
  pool: 'Liquidity pool deposits and withdrawals',
  claimable: 'Claimable balances',
  contract: 'Smart contract calls',
  other: 'Other operations',
}

const KIND_SINGULAR: Record<TransferKind, string> = {
  payment: 'Payment',
  path_payment: 'Path payment',
  conversion: 'Conversion',
  trade: 'Order-book trade',
  pool: 'Liquidity pool',
  claimable: 'Claimable balance',
  contract: 'Contract call',
  other: 'Other',
}

const OPERATION_LABELS: Record<string, string> = {
  offer_filled: 'Own offer filled by someone else',
  invoke_host_function: 'Smart contract call',
  change_trust: 'Trustline change',
  set_options: 'Account settings change',
  manage_sell_offer: 'Sell offer placed or changed',
  manage_buy_offer: 'Buy offer placed or changed',
}

const operationLabel = (type: string) => {
  const text = OPERATION_LABELS[type] ?? type.replaceAll('_', ' ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

const day = (iso: string) => iso.slice(0, 10)
const minute = (iso: string) => `${iso.slice(0, 16).replace('T', ' ')} UTC`
const whole = (amount: string) => groupDigits(amount.split('.')[0]!)
const isZero = (amount: string) => !/[1-9]/.test(amount)

interface ViewProps {
  data: AccountInvestigation
  asset: AssetId
  supply: Supply | null
  finished: boolean
  busy: boolean
  /** Null in a saved report, which cannot read more. */
  onOlder: (() => void) | null
}

function Finding({ data, asset, finished }: ViewProps) {
  const { activity, isIssuer, exists } = data
  const top = activity.counterparties.listed[0]
  const transfers = activity.received.count + activity.sent.count
  return (
    <p className="finding">
      {isIssuer && `This account issues ${asset.code}. `}
      {exists === false && 'This account does not exist on Mainnet now. It may have been closed. '}
      {!finished
        ? 'Figures will change until reading stops.'
        : transfers === 0
          ? `No transfers of ${asset.code} were found in the period read.`
          : `It received ${asset.code} ${plural(activity.received.count, 'time')} and sent it ${plural(activity.sent.count, 'time')} between ${day(activity.from!)} and ${day(activity.to!)}.`}
      {finished && top && top.interactions > 0 && (
        <>
          {' '}Its most frequent counterparty is <AccountLink address={top.address}>{top.address.slice(0, 6)}&hellip;{top.address.slice(-6)}</AccountLink>,
          with {plural(top.interactions, 'direct interaction')} in any asset.
        </>
      )}
    </p>
  )
}

function Overview({ data, asset, supply }: ViewProps) {
  const { profile, creation, activity } = data
  const held = profile?.assetBalance
  return (
    <>
      <dl className="stats">
        <div>
          <dt>{asset.code} balance</dt>
          <dd>{data.isIssuer ? 'Issuer' : held ? whole(held.balance) : profile ? 'None' : 'n/a'}</dd>
        </div>
        <div>
          <dt>Share of supply{held && supply?.denominator == null && ', supply incomplete'}</dt>
          <dd>{held && supply?.denominator ? shareLabel(percentOf(held.balance, supply.denominator), held.balance) : 'n/a'}</dd>
        </div>
        <div><dt>Received in period</dt><dd>{whole(activity.received.amount)}</dd></div>
        <div><dt>Sent in period</dt><dd>{whole(activity.sent.amount)}</dd></div>
      </dl>
      <h4>Account</h4>
      <dl className="facts">
        <dt>Created</dt>
        <dd>
          {creation ? (
            <>
              <a href={creation.evidenceUrl} target="_blank" rel="noreferrer">{minute(creation.createdAt)}</a>
              {' '}with {groupDigits(creation.startingBalance)} XLM from <AccountLink address={creation.creator} />
            </>
          ) : data.historyStart ? (
            `Not in Horizon’s history, which starts on ${data.historyStart}. The account is probably older.`
          ) : (
            'Creation record not found'
          )}
        </dd>
        {held && (
          <>
            <dt>{asset.code} trustline</dt>
            <dd>
              {groupDigits(held.balance)} held.{' '}
              {!isZero(held.committed) && `${groupDigits(held.committed)} is committed to its open sell offers. `}
              {held.authorized ? 'Authorized by the issuer.' : 'Not fully authorized by the issuer.'}
            </dd>
          </>
        )}
        {profile && (
          <>
            <dt>Home domain</dt>
            <dd className="break">
              {profile.homeDomain ? `${profile.homeDomain}, stated by the account and not verified` : 'Not set'}
            </dd>
            {profile.sponsor && (<><dt>Reserve paid by</dt><dd><AccountLink address={profile.sponsor} /></dd></>)}
            <dt>Last modified</dt>
            <dd>{profile.lastModifiedAt ? minute(profile.lastModifiedAt) : 'Not returned'}</dd>
          </>
        )}
      </dl>
    </>
  )
}

function Flow({ flow, label }: { flow: FlowTotal; label: string }) {
  return (
    <td className="number" data-label={label}>
      <span>{groupDigits(flow.amount)}<span className="detail">{plural(flow.count, 'time')}</span></span>
    </td>
  )
}

function Flows({ data, asset, busy, finished, onOlder }: ViewProps) {
  const { activity } = data
  const opening = activity.impliedOpeningBalance
  return (
    <>
      <h4>How {asset.code} moved</h4>
      {activity.kinds.length > 0 && (
        <table className="labelled">
          <thead>
            <tr>
              <th scope="col">Type</th>
              <th scope="col" className="number">Received</th>
              <th scope="col" className="number">Sent</th>
            </tr>
          </thead>
          <tbody>
            {activity.kinds.map((row) => (
              <tr key={row.kind}>
                <th scope="row">{KIND_LABELS[row.kind]}</th>
                <Flow flow={row.received} label="Received" />
                <Flow flow={row.sent} label="Sent" />
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">Total</th>
              <Flow flow={activity.received} label="Received" />
              <Flow flow={activity.sent} label="Sent" />
            </tr>
          </tfoot>
        </table>
      )}
      {finished && opening !== null && (
        <p className="calculation">
          {activity.reachedStart && data.creation
            ? isZero(opening)
              ? 'Check passed: everything received minus everything sent since the account was created equals its current balance exactly.'
              : `Check failed: receipts minus sends since creation differ from the current balance by ${groupDigits(opening)} ${asset.code}. Some movements may be missing.`
            : opening.startsWith('-')
              ? `Check failed: these movements add up to more ${asset.code} than the account holds, by ${groupDigits(opening.slice(1))}. Some movements may be missing.`
              : `Current balance minus these movements gives ${groupDigits(opening)} ${asset.code}, which is what the account held before this period.`}
        </p>
      )}
      {finished && !activity.reachedStart && (
        <div className="scan">
          <p>
            This covers activity back to {activity.from ? minute(activity.from) : 'an unknown date'}.
            Older records exist and are not included in any figure here.
          </p>
          {onOlder && (
            <button type="button" className="secondary" disabled={busy} onClick={onOlder}>
              Read older activity
            </button>
          )}
        </div>
      )}
    </>
  )
}

function Counterparties({ activity, asset }: { activity: AccountActivity; asset: AssetId }) {
  const [all, setAll] = useState(false)
  const { listed, total } = activity.counterparties
  if (listed.length === 0) return null
  return (
    <>
      <h4>Who it deals with</h4>
      <table className="labelled">
        <thead>
          <tr>
            <th scope="col">Counterparty</th>
            <th scope="col" className="number">{asset.code} received from</th>
            <th scope="col" className="number">{asset.code} sent to</th>
            <th scope="col" className="number">Direct interactions</th>
          </tr>
        </thead>
        <tbody>
          {(all ? listed : listed.slice(0, SHOWN_FIRST)).map((row) => (
            <tr key={row.address}>
              <th scope="row">
                <AccountLink address={row.address} />
                <span className="detail">
                  {row.type === 'contract' && 'Smart contract. '}
                  {row.received.count > 0 && row.sent.count > 0 && 'Both sent and received. '}
                  {row.trades > 0 && `${plural(row.trades, 'order-book trade')} matched. `}
                  {day(row.firstAt) === day(row.lastAt) ? day(row.lastAt) : `${day(row.firstAt)} to ${day(row.lastAt)}`}.{' '}
                  <a href={row.evidenceUrl} target="_blank" rel="noreferrer">Latest record</a>
                </span>
              </th>
              <Flow flow={row.received} label={`${asset.code} received from`} />
              <Flow flow={row.sent} label={`${asset.code} sent to`} />
              <td className="number" data-label="Direct interactions">{count(row.interactions)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {listed.length > SHOWN_FIRST && (
        <button type="button" className="secondary show-more" onClick={() => setAll(!all)}>
          {all ? `Show top ${SHOWN_FIRST}` : `Show top ${listed.length}`}
        </button>
      )}
      <p className="calculation">
        Ranked by direct interactions: operations in any asset that name this account and one other
        party. Order-book trades are matched by the network, so they are not direct dealings.
        {total > listed.length && ` The first ${listed.length} of ${count(total)} are listed.`}
      </p>
    </>
  )
}

function Repeated({ activity, asset }: { activity: AccountActivity; asset: AssetId }) {
  if (activity.repeated.length === 0) return null
  return (
    <>
      <h4>Repeated transfers</h4>
      <table>
        <thead>
          <tr>
            <th scope="col">Counterparty</th>
            <th scope="col" className="number">Amount each time ({asset.code})</th>
            <th scope="col" className="number">Times</th>
          </tr>
        </thead>
        <tbody>
          {activity.repeated.map((row) => (
            <tr key={`${row.direction} ${row.counterparty} ${row.amount}`}>
              <th scope="row">
                {row.direction === 'in' ? 'Received from ' : 'Sent to '}<AccountLink address={row.counterparty} />
                <span className="detail">
                  {day(row.firstAt)} to {day(row.lastAt)}. Latest records:{' '}
                  {row.evidence.map((url, index) => (
                    <span key={url}>
                      {index > 0 && ', '}
                      <a href={url} target="_blank" rel="noreferrer">{index + 1}</a>
                    </span>
                  ))}
                </span>
              </th>
              <td className="number">{groupDigits(row.amount)}</td>
              <td className="number">{count(row.count)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="calculation">
        Rule: the same amount, in the same direction, with the same counterparty at least three times
        in the period read. Regular payments such as payouts and subscriptions also look like this.
      </p>
    </>
  )
}

function Timeline({ activity, asset }: { activity: AccountActivity; asset: AssetId }) {
  const [all, setAll] = useState(false)
  const { unit, periods } = activity.timeline
  if (periods.length === 0) return null
  const busiest = String(Math.max(...periods.map((row) => row.operations)))
  const shown = 14
  return (
    <>
      <h4>Activity by {unit}</h4>
      <table className="labelled">
        <thead>
          <tr>
            <th scope="col">{unit === 'day' ? 'Day' : 'Month'} (UTC)</th>
            <th scope="col" className="number">{asset.code} received</th>
            <th scope="col" className="number">{asset.code} sent</th>
            <th scope="col" className="number">All operations</th>
          </tr>
        </thead>
        <tbody>
          {(all ? periods : periods.slice(0, shown)).map((row) => (
            <tr key={row.period}>
              <th scope="row">{row.period}<Bar share={percentOf(String(row.operations), busiest)} /></th>
              <Flow flow={row.received} label={`${asset.code} received`} />
              <Flow flow={row.sent} label={`${asset.code} sent`} />
              <td className="number" data-label="All operations">{count(row.operations)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {periods.length > shown && (
        <button type="button" className="secondary show-more" onClick={() => setAll(!all)}>
          {all ? `Show latest ${shown}` : `Show all ${periods.length}`}
        </button>
      )}
      <p className="calculation">
        Bars compare all operations with the busiest {unit}. {unit === 'day' ? 'Days' : 'Months'}{' '}
        without activity are not listed.
      </p>
    </>
  )
}

function transferParty(transfer: Transfer) {
  if (!transfer.counterparty) {
    return transfer.kind === 'conversion' ? 'Converted within this account' : 'No single other party in the record'
  }
  return (
    <>
      {transfer.direction === 'in' ? 'From ' : 'To '}<AccountLink address={transfer.counterparty} />
    </>
  )
}

function Largest({ activity, asset, finished }: { activity: AccountActivity; asset: AssetId; finished: boolean }) {
  if (activity.largest.length === 0) return null
  return (
    <>
      <h4>Largest transfers</h4>
      <table>
        <thead>
          <tr>
            <th scope="col">Transfer</th>
            <th scope="col" className="number">Amount ({asset.code})</th>
            <th scope="col" className="number">Direction</th>
          </tr>
        </thead>
        <tbody>
          {activity.largest.map((row, index) => (
            <tr key={`${row.operation} ${row.direction} ${index}`}>
              <th scope="row">
                <a href={row.evidenceUrl} target="_blank" rel="noreferrer">{minute(row.at)}</a>
                {`, ${KIND_SINGULAR[row.kind].toLowerCase()}`}
                <span className="detail">{transferParty(row)}</span>
                {row.transaction && <span className="address detail">Transaction {row.transaction}</span>}
                <span className="detail">
                  {row.check
                    ? `${row.check.successful ? 'Confirmed in a successful transaction' : 'Its transaction is marked as failed'}${row.check.ledger ? `, ledger ${count(row.check.ledger)}` : ''}.${row.check.memo ? ` Memo: ${row.check.memo}` : ''}`
                    : finished
                      ? 'Not checked against its transaction.'
                      : 'Transaction check pending.'}
                </span>
              </th>
              <td className="number">{groupDigits(row.amount)}</td>
              <td className="number">{row.direction === 'in' ? 'Received' : 'Sent'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  )
}

type Filter = 'all' | 'in' | 'out'

function Transfers({ activity, asset }: { activity: AccountActivity; asset: AssetId }) {
  const [filter, setFilter] = useState<Filter>('all')
  const [kind, setKind] = useState<TransferKind | 'all'>('all')
  const [shown, setShown] = useState(SHOWN_FIRST)
  const { listed, total } = activity.transfers
  if (listed.length === 0) return null
  const rows = listed.filter(
    (row) => (filter === 'all' || row.direction === filter) && (kind === 'all' || row.kind === kind),
  )
  return (
    <>
      <h4>Transfer history</h4>
      <div className="filters">
        <label>
          Direction
          <select value={filter} onChange={(event) => setFilter(event.target.value as Filter)}>
            <option value="all">Received and sent</option>
            <option value="in">Received</option>
            <option value="out">Sent</option>
          </select>
        </label>
        <label>
          Type
          <select value={kind} onChange={(event) => setKind(event.target.value as TransferKind | 'all')}>
            <option value="all">All types</option>
            {activity.kinds.map((row) => (
              <option key={row.kind} value={row.kind}>{KIND_LABELS[row.kind]}</option>
            ))}
          </select>
        </label>
      </div>
      {rows.length === 0 ? (
        <p className="calculation">No listed transfers match these filters.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th scope="col">Transfer</th>
              <th scope="col" className="number">Amount ({asset.code})</th>
              <th scope="col" className="number">Direction</th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, shown).map((row, index) => (
              <tr key={`${row.operation} ${row.direction} ${index}`}>
                <th scope="row">
                  <a href={row.evidenceUrl} target="_blank" rel="noreferrer">{minute(row.at)}</a>
                  {`, ${KIND_SINGULAR[row.kind].toLowerCase()}`}
                  <span className="detail">{transferParty(row)}</span>
                  {row.transaction && <span className="address detail">Transaction {row.transaction}</span>}
                </th>
                <td className="number">{groupDigits(row.amount)}</td>
                <td className="number">{row.direction === 'in' ? 'Received' : 'Sent'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {rows.length > shown && (
        <button type="button" className="secondary show-more" onClick={() => setShown(shown + 40)}>
          Show more transfers
        </button>
      )}
      {total > listed.length && (
        <p className="calculation">
          The latest {listed.length} of {count(total)} transfers are listed. Totals above include all of them.
        </p>
      )}
    </>
  )
}

function Operations({ activity }: { activity: AccountActivity }) {
  if (activity.operationTypes.length === 0) return null
  return (
    <>
      <h4>All operations by type</h4>
      <dl className="facts">
        {activity.operationTypes.map((row) => (
          <div className="pair" key={row.type}>
            <dt>{operationLabel(row.type)}</dt>
            <dd>{count(row.count)}</dd>
          </div>
        ))}
      </dl>
    </>
  )
}

function Changes({ activity }: { activity: AccountActivity }) {
  const [all, setAll] = useState(false)
  const { changes } = activity
  if (changes.length === 0) return null
  return (
    <>
      <h4>Account changes</h4>
      <dl className="facts">
        {(all ? changes : changes.slice(0, SHOWN_FIRST)).map((change, index) => (
          <div className="pair" key={`${change.evidenceUrl} ${index}`}>
            <dt><a href={change.evidenceUrl} target="_blank" rel="noreferrer">{minute(change.at)}</a></dt>
            <dd className="break">{change.summary}</dd>
          </div>
        ))}
      </dl>
      {changes.length > SHOWN_FIRST && (
        <button type="button" className="secondary show-more" onClick={() => setAll(!all)}>
          {all ? `Show latest ${SHOWN_FIRST}` : `Show latest ${changes.length}`}
        </button>
      )}
    </>
  )
}

function Control({ data }: { data: AccountInvestigation }) {
  const { profile } = data
  if (!profile) return null
  const { flags, thresholds } = profile
  const controls = [
    flags.required && 'must approve holders',
    flags.revocable && 'can revoke authorization',
    flags.clawback && 'can claw back balances',
    flags.immutable && 'flags are locked',
  ].filter(Boolean)
  return (
    <>
      <h4>Signers and settings</h4>
      <dl className="facts">
        {profile.signers.map((signer) => (
          <div className="pair" key={signer.key}>
            <dt>{signer.key === data.account ? 'Master key' : 'Signer'}, weight {signer.weight}</dt>
            <dd>
              {signer.key === data.account
                ? <span className="address">{signer.key}</span>
                : <AccountLink address={signer.key} />}
            </dd>
          </div>
        ))}
        <dt>Weight needed</dt>
        <dd>
          Low {thresholds.low}, medium {thresholds.medium}, high {thresholds.high}.{' '}
          {profile.cannotSign
            ? 'The signers do not have enough weight to send a payment, so the account is locked.'
            : 'Payments need the medium weight.'}
        </dd>
        <dt>As an issuer</dt>
        <dd>{controls.length > 0 ? controls.join(', ') : 'No authorization settings turned on'}</dd>
        <dt>Data entries</dt>
        <dd>{count(profile.dataEntries)}</dd>
      </dl>
    </>
  )
}

function Balances({ data }: { data: AccountInvestigation }) {
  const [all, setAll] = useState(false)
  const balances = data.profile?.balances ?? []
  if (balances.length === 0) return null
  return (
    <>
      <h4>Balances and trustlines</h4>
      <table>
        <thead>
          <tr>
            <th scope="col">Asset</th>
            <th scope="col" className="number">Balance</th>
          </tr>
        </thead>
        <tbody>
          {(all ? balances : balances.slice(0, SHOWN_FIRST)).map((line) => (
            <tr key={`${line.code} ${line.issuer}`}>
              <th scope="row">
                {line.code}
                {line.issuer && <span className="detail"><AccountLink address={line.issuer} /></span>}
                {!line.authorized && <span className="detail">Not fully authorized by its issuer</span>}
              </th>
              <td className="number">{groupDigits(line.balance)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {balances.length > SHOWN_FIRST && (
        <button type="button" className="secondary show-more" onClick={() => setAll(!all)}>
          {all ? `Show first ${SHOWN_FIRST}` : `Show all ${count(balances.length)}`}
        </button>
      )}
    </>
  )
}

function Relationships({ data, asset }: { data: AccountInvestigation; asset: AssetId }) {
  const { pools, activity } = data
  if (pools.length === 0 && activity.contracts.length === 0) return null
  return (
    <>
      <h4>Pools and contracts</h4>
      <dl className="facts">
        {pools.map((pool) => (
          <div className="pair" key={pool.id}>
            <dt>Pool: {pool.assets.join(' / ')}</dt>
            <dd>
              {groupDigits(pool.shares)} shares{pool.holdsAsset && `. Contains ${asset.code}`}.{' '}
              <a href={pool.evidenceUrl} target="_blank" rel="noreferrer">Pool record</a>
            </dd>
          </div>
        ))}
        {activity.contracts.map((contract) => (
          <div className="pair" key={contract.address}>
            <dt>Contract, called {plural(contract.calls, 'time')}</dt>
            <dd>
              <span className="address">{contract.address}</span>
              <span className="detail">
                {contract.functions.length > 0 && `Functions: ${contract.functions.join(', ')}. `}
                <a href={contract.evidenceUrl} target="_blank" rel="noreferrer">Latest call</a>
              </span>
            </dd>
          </div>
        ))}
      </dl>
    </>
  )
}

export function AccountView(props: ViewProps) {
  const { data, asset, finished } = props
  const { activity } = data
  return (
    <>
      <Finding {...props} />
      <Overview {...props} />
      <Flows {...props} />
      <Counterparties activity={activity} asset={asset} />
      <Repeated activity={activity} asset={asset} />
      <Largest activity={activity} asset={asset} finished={finished} />
      <Timeline activity={activity} asset={asset} />
      <Transfers activity={activity} asset={asset} />
      <Operations activity={activity} />
      <Changes activity={activity} />
      <Control data={data} />
      <Balances data={data} />
      <Relationships data={data} asset={asset} />
    </>
  )
}
