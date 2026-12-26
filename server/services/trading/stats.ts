import { formatAmount, parseAmount } from '../../../shared/decimal.ts'
import type { KindTotal, TradeKind } from '../../../shared/trading.ts'

const DAY_MS = 86_400_000
const KINDS: TradeKind[] = ['offer', 'book_path', 'pool_path', 'unchecked']

export const utcDay = (iso: string) => iso.slice(0, 10)

/** First of the last 30 UTC calendar days, counting today. */
export const thirtyDayStart = (now: Date) =>
  new Date(now.getTime() - 29 * DAY_MS).toISOString().slice(0, 10)

/** Totals for one pair, built from single trades or from daily aggregates. */
export function createStats(recentFrom: string) {
  const months = new Map<string, { trades: number; volume: bigint }>()
  const days = new Map<string, { trades: number; volume: bigint }>()
  const stats = {
    trades: 0,
    volume: 0n,
    counterVolume: 0n,
    trades30d: 0,
    volume30d: 0n,
    firstDay: null as string | null,
    lastDay: null as string | null,
    months: months as ReadonlyMap<string, { trades: number; volume: bigint }>,
    days: days as ReadonlyMap<string, { trades: number; volume: bigint }>,
    add(day: string, trades: number, base: bigint, counter: bigint) {
      stats.trades += trades
      stats.volume += base
      stats.counterVolume += counter
      if (day >= recentFrom) {
        stats.trades30d += trades
        stats.volume30d += base
      }
      if (stats.firstDay === null || day < stats.firstDay) stats.firstDay = day
      if (stats.lastDay === null || day > stats.lastDay) stats.lastDay = day
      for (const [totals, key] of [[months, day.slice(0, 7)], [days, day]] as const) {
        const entry = totals.get(key) ?? { trades: 0, volume: 0n }
        entry.trades += trades
        entry.volume += base
        totals.set(key, entry)
      }
    },
  }
  return stats
}

export type Stats = ReturnType<typeof createStats>

/** Trades and volume by kind. A trade can move once its operation is known. */
export function createKinds() {
  const totals = Object.fromEntries(
    KINDS.map((kind) => [kind, { trades: 0, volume: 0n }]),
  ) as Record<TradeKind, { trades: number; volume: bigint }>
  return {
    add(kind: TradeKind, volume: bigint, trades = 1) {
      totals[kind].trades += trades
      totals[kind].volume += volume
    },
    move(from: TradeKind, to: TradeKind, volume: bigint) {
      totals[from].trades--
      totals[from].volume -= volume
      totals[to].trades++
      totals[to].volume += volume
    },
    list: (): KindTotal[] =>
      KINDS.map((kind) => ({
        kind,
        trades: totals[kind].trades,
        volume: formatAmount(totals[kind].volume),
      })),
  }
}

export function mergeKinds(lists: KindTotal[][]): KindTotal[] {
  const merged = createKinds()
  for (const list of lists) {
    for (const row of list) merged.add(row.kind, parseAmount(row.volume), row.trades)
  }
  return merged.list()
}
