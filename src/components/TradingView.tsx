import { useState } from 'react'
import { groupDigits, percentOf } from '../../shared/decimal.ts'
import type { PairActivity, TradeKind, TradingAnalysis } from '../../shared/trading.ts'
import { count, plural, shareLabel } from '../format.ts'
import { AccountLink } from './AccountLink.tsx'
import { Bar } from './Bar.tsx'

const SHOWN_FIRST = 10

const KIND_LABELS: Record<TradeKind, string> = {
  offer: 'Offers on the order book',
  book_path: 'Path payments through the order book',
  pool_path: 'Path payments through liquidity pools',
  unchecked: 'Order book, type not checked',
}

const shareOf = (part: number, total: number) => percentOf(String(part), String(total))
const shareText = (part: number, total: number) => shareLabel(shareOf(part, total), String(part))
/** Unchecked trades could be of this kind too, so the share is a minimum, rounded down. */
function leastText(part: number, total: number) {
  const hundredths = Math.floor((part * 10_000) / total)
  return part > 0 && hundredths === 0 ? 'more than 0%' : `at least ${(hundredths / 100).toFixed(2)}%`
}
const utc = (iso: string) => `${iso.slice(0, 16).replace('T', ' ')} UTC`

interface ViewProps {
  data: TradingAnalysis
  code: string
  finished: boolean
}

function Finding({ data, code, finished }: ViewProps) {
  const top = data.pairs[0]
  if (!top) {
    return (
      <p className="finding">
        {finished
          ? `No trades of ${code} were found in Horizon’s history.`
          : `No trades of ${code} found yet.`}
      </p>
    )
  }
  if (!finished) {
    return (
      <p className="finding">
        {code} has traded against at least {plural(data.pairsTraded, 'asset')}. Totals and rankings
        will change until every pair has been read.
      </p>
    )
  }
  const paths = data.detail.kinds
    .filter((row) => row.kind === 'book_path' || row.kind === 'pool_path')
    .reduce((sum, row) => sum + row.trades, 0)
  const { trades: read } = data.detail
  const unchecked = data.detail.kinds.find((row) => row.kind === 'unchecked')?.trades ?? 0
  return (
    <p className="finding">
      {code} has traded against {plural(data.pairsTraded, 'asset')}. {top.code} is the busiest, with{' '}
      {shareText(top.trades, data.totals.trades)} of trades. Of the{' '}
      {read < data.totals.trades
        ? `latest ${count(read)} trades read one by one, out of ${count(data.totals.trades)}`
        : `${count(read)} trades read one by one`}
      , {unchecked > 0 ? leastText(paths, read) : shareText(paths, read)} were path payments, not offers.
      {unchecked > 0 && ` ${count(unchecked)} were not checked, so the true share may be higher.`}
    </p>
  )
}

function pairSummary(pair: PairActivity) {
  const open = [
    pair.openOffers > 0 && plural(pair.openOffers, 'open offer'),
    pair.pools > 0 && plural(pair.pools, 'pool'),
  ].filter(Boolean)
  const market = open.length > 0 ? open.join(', ') : 'No open offers or pool now'
  return `${market}. Last traded ${pair.lastTradeAt ? pair.lastTradeAt.slice(0, 10) : 'unknown'}.`
}

function PairRow({ pair, data, code }: { pair: PairActivity; data: TradingAnalysis; code: string }) {
  const { detail } = pair
  return (
    <tr>
      <th scope="row">
        <a href={pair.evidenceUrl} target="_blank" rel="noreferrer">{code} / {pair.code}</a>
        {pair.issuer && <span className="address detail">{pair.issuer}</span>}
        <span className="detail">{pairSummary(pair)}</span>
        <details className="pair-detail">
          <summary>Pair detail</summary>
          <p>
            Last 30 days: {plural(pair.trades30d, 'trade')}, {groupDigits(pair.volume30d)} {code}.
          </p>
          <p>Exchanged for {groupDigits(pair.counterVolume)} {pair.code} in total.</p>
          <p>
            {detail.kinds
              .filter((row) => row.trades > 0)
              .map((row) => `${KIND_LABELS[row.kind]}: ${count(row.trades)}`)
              .join('. ')}
            .
          </p>
          <p>
            {!pair.totalsComplete
              ? 'Still being read, so these totals are incomplete.'
              : detail.complete
                ? `Every trade was read, starting on ${pair.firstTradeDay}.`
                : `Totals cover ${pair.firstTradeDay} onwards. The trade types cover only the latest ${count(detail.trades)} trades, since ${detail.from ? utc(detail.from) : 'an unknown date'}.`}
          </p>
          <p>
            {plural(pair.orderBook.trades, 'order-book trade')} read,{' '}
            {pair.orderBook.complete ? 'which is all that Horizon keeps.' : `back to ${pair.orderBook.from ? utc(pair.orderBook.from) : 'an unknown date'}. Older ones were not read.`}
          </p>
        </details>
      </th>
      <td className="number">{groupDigits(pair.volume)}</td>
      <td className="number">{shareText(pair.trades, data.totals.trades)}</td>
      <td className="number">
        {plural(pair.trades, 'trade')}{!pair.totalsComplete && ' so far'}
      </td>
    </tr>
  )
}

function Pairs({ data, code }: ViewProps) {
  const [all, setAll] = useState(false)
  const { pairs, untraded } = data
  return (
    <>
      <h4>Pairs by number of trades</h4>
      {pairs.length > 0 && (
        <table>
          <thead>
            <tr>
              <th scope="col">Pair</th>
              <th scope="col" className="number">Volume ({code})</th>
              <th scope="col" className="number">Share of trades</th>
              <th scope="col" className="number">Trades</th>
            </tr>
          </thead>
          <tbody>
            {(all ? pairs : pairs.slice(0, SHOWN_FIRST)).map((pair) => (
              <PairRow key={pair.key} pair={pair} data={data} code={code} />
            ))}
          </tbody>
        </table>
      )}
      {pairs.length > SHOWN_FIRST && (
        <button type="button" className="secondary show-more" onClick={() => setAll(!all)}>
          {all ? `Show top ${SHOWN_FIRST}` : `Show ${plural(pairs.length, 'pair')}`}
        </button>
      )}
      <p className="calculation">
        Volume is the amount of {code} exchanged, summed exactly. It is not converted to a currency,
        so amounts received are never added across pairs.
        {data.pairsTraded > pairs.length &&
          ` The ${pairs.length} busiest of ${count(data.pairsTraded)} pairs are listed.`}
      </p>
      {untraded.count > 0 && (
        <details className="coverage">
          <summary>{plural(untraded.count, 'more possible pair')} with no trades in Horizon&rsquo;s history</summary>
          <p className="calculation">
            These have an open offer or a pool, but no recorded trade: {untraded.examples.join(', ')}
            {untraded.count > untraded.examples.length && ', and others'}.
          </p>
        </details>
      )}
    </>
  )
}

function Kinds({ data, code }: ViewProps) {
  const { kinds, trades } = data.detail
  const unchecked = kinds.find((row) => row.kind === 'unchecked')?.trades ?? 0
  // Pool trades are known from the trade record. The other two need a lookup.
  const isMinimum = (kind: TradeKind) => unchecked > 0 && (kind === 'offer' || kind === 'book_path')
  return (
    <>
      <h4>How trades happened</h4>
      <table>
        <thead>
          <tr>
            <th scope="col">Type</th>
            <th scope="col" className="number">Volume ({code})</th>
            <th scope="col" className="number">Share of trades read</th>
            <th scope="col" className="number">Trades</th>
          </tr>
        </thead>
        <tbody>
          {kinds
            .filter((row) => row.kind !== 'unchecked' || row.trades > 0)
            .map((row) => (
              <tr key={row.kind}>
                <th scope="row">{KIND_LABELS[row.kind]}<Bar share={shareOf(row.trades, trades)} /></th>
                <td className="number">{groupDigits(row.volume)}</td>
                <td className="number">{isMinimum(row.kind) ? leastText(row.trades, trades) : shareText(row.trades, trades)}</td>
                <td className="number">{plural(row.trades, 'trade')}</td>
              </tr>
            ))}
        </tbody>
      </table>
      <p className="calculation">
        Based on {count(trades)} of {count(data.totals.trades)} trades: up to the latest 1,000 in each
        pair. A path payment converts one asset to another while sending it, so it is not a trade
        placed on the order book. Only path payments can use liquidity pools. Order-book trades are
        identified by looking up their operation.
        {unchecked > 0 && ` ${plural(unchecked, 'trade')} could not be identified this way, so the shares and volumes of offers and order-book path payments are minimums.`}
      </p>
    </>
  )
}

function Months({ data, code }: ViewProps) {
  const busiest = Math.max(...data.months.map((row) => row.trades))
  return (
    <>
      <h4>Activity by month</h4>
      <table>
        <thead>
          <tr>
            <th scope="col">Month (UTC)</th>
            <th scope="col" className="number">Volume ({code})</th>
            <th scope="col" className="number">Share of trades</th>
            <th scope="col" className="number">Trades</th>
          </tr>
        </thead>
        <tbody>
          {data.months.map((row) => (
            <tr key={row.month}>
              <th scope="row">{row.month}<Bar share={shareOf(row.trades, busiest)} /></th>
              <td className="number">{groupDigits(row.volume)}</td>
              <td className="number">{shareText(row.trades, data.totals.trades)}</td>
              <td className="number">{plural(row.trades, 'trade')}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="calculation">
        Bars compare each month with the busiest one.
        {data.historyStart &&
          ` Horizon’s history starts on ${data.historyStart}, so earlier trades are not included.`}{' '}
        The first and latest months are not full months.
      </p>
    </>
  )
}

function Accounts({ data, code }: ViewProps) {
  return (
    <>
      <h4>Most active trading accounts</h4>
      <table>
        <thead>
          <tr>
            <th scope="col">Account</th>
            <th scope="col" className="number">Volume ({code})</th>
            <th scope="col" className="number">Share of trades read</th>
            <th scope="col" className="number">Trades</th>
          </tr>
        </thead>
        <tbody>
          {data.accounts.map((row) => (
            <tr key={row.account}>
              <th scope="row">
                <AccountLink address={row.account} />
                <span className="detail">
                  {row.asMaker > 0 && `${plural(row.asMaker, 'trade')} filled by its own resting offers. `}
                  <a href={row.evidenceUrl} target="_blank" rel="noreferrer">Horizon record</a>
                </span>
              </th>
              <td className="number">{groupDigits(row.volume)}</td>
              <td className="number">{shareText(row.trades, data.detail.trades)}</td>
              <td className="number">{plural(row.trades, 'trade')}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="calculation">
        {plural(data.detail.accounts, 'account')} appeared in the {count(data.detail.trades)} trades
        read one by one. An order-book trade counts for both accounts, so shares can add up to more
        than 100%.
      </p>
    </>
  )
}

function Largest({ data, code }: ViewProps) {
  return (
    <>
      <h4>Largest trades read</h4>
      <table>
        <thead>
          <tr>
            <th scope="col">Trade</th>
            <th scope="col" className="number">Amount ({code})</th>
            <th scope="col" className="number">Exchanged for</th>
          </tr>
        </thead>
        <tbody>
          {data.largest.map((trade) => (
            <tr key={`${trade.id} ${trade.pair}`}>
              <th scope="row">
                <a href={trade.evidenceUrl} target="_blank" rel="noreferrer">{utc(trade.at)}</a>
                <span className="detail">{KIND_LABELS[trade.kind]}</span>
              </th>
              <td className="number">{groupDigits(trade.amount)}</td>
              <td className="number">{groupDigits(trade.counterAmount)} {trade.pair}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="calculation">
        The largest among the trades read one by one. Busy pairs may have had larger trades earlier.
        Each date links to the operation on Horizon.
      </p>
    </>
  )
}

function Discovery({ data }: ViewProps) {
  return (
    <>
      <h4>How pairs were found</h4>
      <table className="labelled">
        <thead>
          <tr>
            <th scope="col">Source</th>
            <th scope="col" className="number">Records read</th>
            <th scope="col" className="number">Pairs seen</th>
            <th scope="col" className="number">Not seen before</th>
          </tr>
        </thead>
        <tbody>
          {data.discovery.map((row) => (
            <tr key={row.source}>
              <th scope="row">
                {row.label}
                <span className="detail"><code>{row.endpoint}</code></span>
                <span className="detail">
                  {row.complete ? 'Finished' : 'Not finished'}
                  {row.failed > 0 && `, ${plural(row.failed, 'account')} could not be read`}
                </span>
              </th>
              <td className="number" data-label="Records read">{count(row.records)}</td>
              <td className="number" data-label="Pairs seen">{count(row.pairs)}</td>
              <td className="number" data-label="Not seen before">{count(row.newPairs)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  )
}

export function TradingView(props: ViewProps) {
  const { data, code } = props
  const traded = data.totals.trades > 0
  return (
    <>
      <Finding {...props} />
      <dl className="stats">
        <div><dt>Pairs with trades</dt><dd>{count(data.pairsTraded)}</dd></div>
        <div><dt>Trades{data.historyStart && ` since ${data.historyStart}`}</dt><dd>{count(data.totals.trades)}</dd></div>
        <div><dt>Trades, last 30 days</dt><dd>{count(data.totals.trades30d)}</dd></div>
        <div>
          <dt>{code} traded, last 30 days</dt>
          <dd>{groupDigits(data.totals.volume30d.split('.')[0]!)}</dd>
        </div>
      </dl>
      <Pairs {...props} />
      {traded && (
        <>
          <Kinds {...props} />
          <Months {...props} />
          <Accounts {...props} />
          <Largest {...props} />
        </>
      )}
      <Discovery {...props} />
    </>
  )
}
