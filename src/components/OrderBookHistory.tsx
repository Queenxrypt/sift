import { type OrderBookCoverage } from '../../shared/trading.ts'
import { count, plural } from '../format.ts'

interface Props {
  orderBook: OrderBookCoverage
  historyStart: string | null
  finished: boolean
  busy: boolean
  /** Null when nothing more can be read, as in a saved report. */
  onOlder: (() => void) | null
}

/** How far back order-book trades were read, which decides what a match can show. */
export function OrderBookHistory({ orderBook, historyStart, finished, busy, onOlder }: Props) {
  const { trades, pairs, pairsComplete, pages, pagesPerRequest, unread, failed, full } = orderBook
  if (pairs === 0) return null
  const more = pairs - pairsComplete - unread.length
  return (
    <>
      <h4>Order-book history</h4>
      <p>
        <strong>{pairsComplete === pairs ? 'Complete.' : finished ? 'Partial.' : 'Partial, still reading.'}</strong>{' '}
        {plural(trades, 'order-book trade')} read.{' '}
        {pairsComplete === pairs
          ? `This is every one Horizon keeps for ${plural(pairs, 'pair')}${historyStart ? `, from ${historyStart}` : ''}.`
          : `The history of ${count(pairsComplete)} of ${plural(pairs, 'pair')} was read in full.`}
      </p>
      {unread.length > 0 && (
        <p className="calculation">
          Older trades not read: {unread.map(({ code, from }) => `${code}${from ? ` before ${from.slice(0, 10)}` : ''}`).join(', ')}
          {more > 0 && `, and ${plural(more, 'more pair')}`}.
          {failed > 0 && ` Horizon could not return them for ${plural(failed, 'pair')}.`}
        </p>
      )}
      <p className="calculation">
        Used to find accounts that were matched repeatedly. {pages > 0 && `${plural(pages, 'extra page')} of up to 200 trades ${pages === 1 ? 'was' : 'were'} read. `}
        The trade types, largest trades and most active accounts above still cover only the latest
        1,000 trades in each pair.
      </p>
      {finished && full && onOlder && (
        <p className="calculation">SIFT has read as many older trades as it can keep for one asset.</p>
      )}
      {finished && !full && onOlder && pairsComplete < pairs && (
        <div className="scan">
          <p>This reads up to {pagesPerRequest} more pages, smallest pairs first, and continues from where it stopped.</p>
          <button type="button" className="secondary" disabled={busy} onClick={onOlder}>Read older trades</button>
        </div>
      )}
    </>
  )
}
