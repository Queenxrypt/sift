import type { FindingItem } from '../../../shared/patterns.ts'
import type { PairEvidence, TradeRow } from '../trading/job.ts'
import { accountEvidence, day, minute, operationEvidence, type PatternInput, supplyOf } from './input.ts'
import { amount, big, found, none, notChecked, number, type Rule, scaleNote, share, shareAtLeast, times } from './rule.ts'

const DAY = 86_400_000
const BASELINE_DAYS = 28
/** Fewer than this is too quiet for a multiple to mean anything. */
const BASELINE_TRADES = 10
const TRADE_MULTIPLE = 5
const VOLUME_MULTIPLE = 3n
const MIN_TRADES = 100
const LARGE_TRADE = 10n
const LEADERS = 5
const MIN_PARTICIPANTS = 20
const LEADER_SHARE = 50n
const EACH_WAY = 5
const NET_LIMIT = 20n

const NOT_RUN = 'The trading scan has not been run.'
const PAIRS_LIMIT = 'Only the 20 busiest pairs found are examined. Swaps inside smart contracts are not in Horizon’s trade records.'
const scanLimits = (input: PatternInput) => [PAIRS_LIMIT, ...(input.trading!.complete ? [] : ['The trading scan did not finish.'])]

interface Spike {
  pair: PairEvidence
  day: string
  trades: number
  volume: bigint
  median: number
  busiest: bigint
  tradeSpike: boolean
  volumeSpike: boolean
}

/** Compares every day with the 28 calendar days before it, counting quiet days as zero. */
export function findSpikes(pair: PairEvidence): Spike[] {
  const days = [...pair.days.keys()].sort()
  if (days.length === 0) return []
  const start = Date.parse(days[0]!)
  const length = (Date.parse(days.at(-1)!) - start) / DAY + 1
  const series = Array.from({ length }, (_, index) => {
    const name = new Date(start + index * DAY).toISOString().slice(0, 10)
    return { day: name, ...(pair.days.get(name) ?? { trades: 0, volume: 0n }) }
  })
  const spikes: Spike[] = []
  for (let i = BASELINE_DAYS; i < series.length; i++) {
    const today = series[i]!
    const before = series.slice(i - BASELINE_DAYS, i)
    const counts = before.map((row) => row.trades).sort((a, b) => a - b)
    const median = (counts[BASELINE_DAYS / 2 - 1]! + counts[BASELINE_DAYS / 2]!) / 2
    if (median < BASELINE_TRADES) continue
    const busiest = before.reduce((max, row) => (row.volume > max ? row.volume : max), 0n)
    const tradeSpike = today.trades >= TRADE_MULTIPLE * median
    const volumeSpike = busiest > 0n && today.volume >= VOLUME_MULTIPLE * busiest
    if (tradeSpike || volumeSpike) spikes.push({ pair, ...today, median, busiest, tradeSpike, volumeSpike })
  }
  return spikes
}

export const activitySpikes: Rule = {
  id: 'activity-spikes',
  category: 'trading',
  title: 'Days with unusually high trading',
  run(input) {
    if (!input.trading) return notChecked(NOT_RUN)
    const ready = input.trading.pairs.filter((pair) => pair.daysComplete)
    const spikes = ready.flatMap(findSpikes)
    if (spikes.length === 0) {
      return ready.length === 0 && !input.trading.complete
        ? notChecked('No pair’s daily history has been read in full yet.')
        : none(`No day in ${times(ready.length, 'pair')} was far above the four weeks before it.`)
    }
    // Newest first, as recent changes are the ones that can still be followed up.
    spikes.sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : b.trades - a.trades))
    const first = ready.flatMap((pair) => [...pair.days.keys()]).sort()
    return found({
      observed: `${times(spikes.length, 'day')} stood far above the four weeks before, across ${times(new Set(spikes.map((item) => item.pair)).size, 'pair')}. The latest are listed.`,
      interpretation: 'Something changed on these days. News, a new market maker, an incentive programme or automated trading can each cause a jump.',
      items: spikes.map((spike): FindingItem => {
        const trades = spike.pair.trades.filter((row) => day(row.at) === spike.day).sort((a, b) => big(a.amount, b.amount))
        return {
          accounts: [],
          text: `${spike.day}, against ${spike.pair.code}. ${spike.tradeSpike && spike.volumeSpike ? 'Trades and volume' : spike.tradeSpike ? 'Number of trades' : 'Volume'} far above normal`,
          measurements: [
            { label: 'Trades that day', value: number(spike.trades) },
            { label: 'Typical day before (median)', value: number(spike.median) },
            { label: 'Volume that day', value: amount(spike.volume) },
            { label: 'Busiest day before', value: amount(spike.busiest) },
          ],
          evidence: [
            { kind: 'query', label: 'That day by hour', url: spike.pair.dayUrl(spike.day) },
            ...trades.slice(0, 2).map((row) => operationEvidence(row.operation, `Trade of ${amount(row.amount)}`)),
          ],
        }
      }),
      period: `${first[0]} to ${first.at(-1)}. The first 28 days of each pair have no baseline and are not tested.`,
      method: 'Compare each day with the 28 days before it. Triggers when trades reach 5 times the median day, or volume reaches 3 times the busiest day. The median must be at least 10 trades.',
      thresholdReason: 'Set by testing 12 busy CLPX and USDY pairs over 13 months. In 11 of them, about 3 days in 100 or fewer reached 5 times the median. In all of them, about 1 in 100 or fewer reached 3 times the busiest day.',
      strength: 'strong',
      strengthReason: 'Daily totals cover all the history that Horizon keeps for these pairs.',
      limitations: [...scanLimits(input), 'Path payments that pass through the asset count as two trades.'],
    })
  },
}

export const largeTrades: Rule = {
  id: 'large-trades',
  category: 'trading',
  title: 'Single trades that dominate a pair’s volume',
  run(input) {
    if (!input.trading) return notChecked(NOT_RUN)
    const tested = input.trading.pairs.filter((pair) => pair.trades.length >= MIN_TRADES)
    if (tested.length === 0) return notChecked('No pair has the 100 trades needed for a comparison.')
    const large = tested.flatMap((pair) => {
      const volume = pair.trades.reduce((sum, row) => sum + row.amount, 0n)
      return pair.trades.filter((row) => shareAtLeast(row.amount, volume, LARGE_TRADE)).map((row) => ({ pair, row, volume }))
    })
    if (large.length === 0) return none(`No trade made up 10% of the volume read in any of ${times(tested.length, 'pair')}.`)
    large.sort((a, b) => big(a.row.amount, b.row.amount))
    const partial = large.some(({ pair }) => !pair.tradesComplete)
    return found({
      observed: `${times(large.length, 'trade')} each made up at least 10% of all the volume read for a pair.${scaleNote(large.reduce((sum, { row }) => sum + row.amount, 0n), supplyOf(input))}`,
      interpretation: 'One trade this large can set the price and volume figures for its period, so averages for the pair should be read with care.',
      items: large.map(({ pair, row, volume }) => ({
        accounts: [row.seller, row.buyer].filter((account) => account !== null),
        text: `${minute(row.at)}, against ${pair.code}. ${row.seller && row.buyer ? 'The first account sold to the second' : row.seller ? 'This account sold to a liquidity pool' : 'This account bought from a liquidity pool'}`,
        measurements: [
          { label: 'Amount', value: amount(row.amount) },
          { label: 'Share of volume read', value: share(row.amount, volume) },
          { label: 'Trades compared', value: number(pair.trades.length) },
          { label: 'Trades read from', value: day(pair.trades.at(-1)!.at) },
        ],
        evidence: [operationEvidence(row.operation, 'Trade operation'), { kind: 'query', label: 'Pair trades', url: pair.evidenceUrl }],
      })),
      period: `${day(tested.map((pair) => pair.trades.at(-1)!.at).sort()[0]!)} to ${day(tested.map((pair) => pair.trades[0]!.at).sort().at(-1)!)}. Each pair covers its own latest trades.`,
      method: 'Divide each trade by the total of all trades read one by one for its pair, up to 1,000. Triggers at 10% or more, for pairs with at least 100 trades.',
      thresholdReason: 'With 100 equal trades each would be 1%, so 10% is at least ten times an equal share.',
      strength: partial ? 'limited' : 'strong',
      strengthReason: partial
        ? 'The share is of each pair’s latest trades. It would be lower against the full history.'
        : 'Every trade of these pairs was read.',
      limitations: scanLimits(input),
    })
  },
}

function participation(rows: TradeRow[]) {
  const counts = new Map<string, number>()
  for (const row of rows) {
    for (const account of new Set([row.seller, row.buyer])) if (account) counts.set(account, (counts.get(account) ?? 0) + 1)
  }
  return [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
}

export const tradingConcentration: Rule = {
  id: 'trading-concentration',
  category: 'trading',
  title: 'A few accounts take part in most trades',
  run(input) {
    if (!input.trading) return notChecked(NOT_RUN)
    const rows = input.trading.pairs.flatMap((pair) => pair.trades)
    const ranked = participation(rows)
    if (rows.length < MIN_TRADES || ranked.length < MIN_PARTICIPANTS) {
      return notChecked(`Needs at least 100 trades and 20 accounts. ${times(rows.length, 'trade')} by ${times(ranked.length, 'account')} were read.`)
    }
    const top = ranked.slice(0, LEADERS)
    const names = new Set(top.map(([account]) => account))
    const involved = rows.filter((row) => names.has(row.seller ?? '') || names.has(row.buyer ?? '')).length
    const portion = share(BigInt(involved), BigInt(rows.length))
    if (!shareAtLeast(BigInt(involved), BigInt(rows.length), LEADER_SHARE)) {
      return none(`The five most active accounts took part in ${portion} of trades, below 50%.`)
    }
    const complete = input.trading.complete && input.trading.pairs.every((pair) => pair.tradesComplete)
    return found({
      observed: `Five of ${times(ranked.length, 'account')} took part in ${times(involved, 'trade')} of the ${times(rows.length, 'trade')} read, ${portion}.${scaleNote(rows.reduce((sum, row) => sum + row.amount, 0n), supplyOf(input))}`,
      interpretation: 'Trade counts for this asset largely reflect these accounts, not broad interest. Market makers and arbitrage programs normally look like this.',
      items: top.map(([account, count]) => {
        const own = rows.filter((row) => row.seller === account || row.buyer === account)
        const largest = own.toSorted((a, b) => big(a.amount, b.amount) || (a.operation < b.operation ? -1 : 1))[0]!
        return {
          accounts: [account],
          text: 'One of the five most active accounts',
          measurements: [
            { label: 'Trades', value: number(count) },
            { label: 'Share of trades read', value: share(BigInt(count), BigInt(rows.length)) },
            { label: 'Sold', value: amount(own.reduce((sum, row) => (row.seller === account ? sum + row.amount : sum), 0n)) },
            { label: 'Bought', value: amount(own.reduce((sum, row) => (row.buyer === account ? sum + row.amount : sum), 0n)) },
          ],
          evidence: [accountEvidence(account), operationEvidence(largest.operation, 'Its largest trade')],
        }
      }),
      period: `${day(rows.reduce((min, row) => (row.at < min ? row.at : min), rows[0]!.at))} to ${day(rows.reduce((max, row) => (row.at > max ? row.at : max), rows[0]!.at))}. Each pair covers its own latest trades.`,
      method: 'Count the trades that involve any of the five most active accounts. A trade between two of them counts once. Triggers at 50% or more, with at least 100 trades and 20 accounts.',
      thresholdReason: 'At half, five accounts take part in more trades than happen without them.',
      strength: complete ? 'strong' : 'limited',
      strengthReason: complete ? 'Every trade of these pairs was read.' : 'Measured on up to 1,000 of the latest trades in each pair, so older trades could change the share.',
      limitations: [...scanLimits(input), 'Trades with a liquidity pool name only one account.'],
    })
  },
}

/** The same two accounts sell to each other in both directions and end up near even. */
export const twoWayTrading: Rule = {
  id: 'two-way-trading',
  category: 'trading',
  title: 'Two accounts repeatedly trade back and forth',
  run(input) {
    if (!input.trading) return notChecked(NOT_RUN)
    const matches = input.trading.pairs.flatMap((pair) => {
      const groups = new Map<string, TradeRow[]>()
      for (const row of pair.trades) {
        if (!row.seller || !row.buyer || row.seller === row.buyer) continue
        const key = [row.seller, row.buyer].sort().join(' ')
        const group = groups.get(key)
        if (group) group.push(row)
        else groups.set(key, [row])
      }
      return [...groups].flatMap(([key, rows]) => {
        const [first, second] = key.split(' ') as [string, string]
        const out = rows.filter((row) => row.seller === first)
        const back = rows.filter((row) => row.seller === second)
        const sold = out.reduce((sum, row) => sum + row.amount, 0n)
        const bought = back.reduce((sum, row) => sum + row.amount, 0n)
        const net = sold > bought ? sold - bought : bought - sold
        const even = sold + bought > 0n && net * 100n <= (sold + bought) * NET_LIMIT
        return out.length >= EACH_WAY && back.length >= EACH_WAY && even ? [{ pair, first, second, rows, out, back, sold, bought, net }] : []
      })
    })
    if (matches.length === 0) return none('No two accounts traded at least five times each way and ended near even.')
    matches.sort((a, b) => b.rows.length - a.rows.length || (a.first < b.first ? -1 : 1))
    const partial = matches.some(({ pair }) => !pair.tradesComplete)
    const moments = matches.flatMap(({ rows }) => rows.map((row) => row.at)).sort()
    return found({
      observed: `${times(matches.length, 'pair')} of accounts traded with each other at least five times in each direction, with little net change.${scaleNote(matches.reduce((sum, one) => sum + one.sold + one.bought, 0n), supplyOf(input))}`,
      interpretation:
        'Such trades add volume while moving few tokens overall. Two market makers quoting the same pair produce this too, because the network matches offers without either side choosing the other.',
      items: matches.map(({ pair, first, second, rows, out, back, sold, bought, net }) => ({
        accounts: [first, second],
        text: `Traded against ${pair.code}, ${day(rows.at(-1)!.at)} to ${day(rows[0]!.at)}`,
        measurements: [
          { label: 'First sold to second', value: `${amount(sold)} in ${times(out.length, 'trade')}` },
          { label: 'Second sold to first', value: `${amount(bought)} in ${times(back.length, 'trade')}` },
          { label: 'Net change', value: `${amount(net)}, ${share(net, sold + bought)} of the total` },
        ],
        evidence: [operationEvidence(out[0]!.operation, 'Latest one way'), operationEvidence(back[0]!.operation, 'Latest the other way')],
      })),
      period: `${day(moments[0]!)} to ${day(moments.at(-1)!)}.`,
      method: 'Group order-book trades by the two accounts matched. Triggers at five or more trades each way, when the net change is at most 20% of the total traded.',
      thresholdReason: 'Five each way makes a one-off reversal unlikely. A 20% limit keeps only cases where most of what was sold came back.',
      strength: partial ? 'moderate' : 'strong',
      strengthReason: partial ? 'These trades were read directly. Older trades between the same accounts were not.' : 'Every trade of these pairs was read.',
      limitations: [...scanLimits(input), 'This does not show that the two accounts are related.'],
    })
  },
}
