const EACH_WAY = 5
/** Largest net change, as a percentage of everything the two accounts exchanged. */
const NET_LIMIT = 20n
/** Keeps a pair of account numbers inside the range of exact integers. */
const WIDTH = 2 ** 26

interface Way {
  trades: number
  volume: bigint
  latest: Moment
}

interface Moment {
  operation: string
  at: string
}

/** Order-book trades in which the same two accounts were matched. */
export interface Dealing {
  first: string
  second: string
  /** The first account sold to the second. */
  out: Way
  /** The second account sold to the first. */
  back: Way
  net: bigint
  /** Their earliest trade among those read. */
  from: Moment
  to: string
}

/** Numbers accounts, so that one name shared by many entries is stored once. */
export function createAccountIndex() {
  const numbers = new Map<string, number>()
  const names: string[] = []
  return {
    numberOf(account: string): number {
      let id = numbers.get(account)
      if (id === undefined) {
        id = names.push(account) - 1
        numbers.set(account, id)
      }
      return id
    },
    nameOf: (id: number) => names[id]!,
  }
}

/**
 * Running totals for every two accounts matched in one trading pair. Trades are
 * added newest first and are not kept, so memory grows with accounts, not trades.
 */
export function createDealings(index = createAccountIndex()) {
  const entries = new Map<number, { out: Way | null; back: Way | null; from: Moment; to: string }>()
  return {
    add(seller: string, buyer: string, amount: bigint, operation: string, at: string) {
      if (seller === buyer) return
      const [a, b] = [index.numberOf(seller), index.numberOf(buyer)]
      const key = Math.min(a, b) * WIDTH + Math.max(a, b)
      const moment = { operation, at }
      let entry = entries.get(key)
      if (!entry) entries.set(key, (entry = { out: null, back: null, from: moment, to: at }))
      entry.from = moment
      const side = a < b ? 'out' : 'back'
      const way = (entry[side] ??= { trades: 0, volume: 0n, latest: moment })
      way.trades++
      way.volume += amount
    },
    get size() {
      return entries.size
    },
    /** Accounts matched at least five times each way that ended near even. Copies. */
    matches(): Dealing[] {
      const found: Dealing[] = []
      for (const [key, { out, back, from, to }] of entries) {
        if (!out || !back || out.trades < EACH_WAY || back.trades < EACH_WAY) continue
        const net = out.volume > back.volume ? out.volume - back.volume : back.volume - out.volume
        const total = out.volume + back.volume
        if (total === 0n || net * 100n > total * NET_LIMIT) continue
        const low = index.nameOf(Math.floor(key / WIDTH))
        const high = index.nameOf(key % WIDTH)
        // Named in a fixed order, whatever order the trades were read in.
        const [first, second, sold, bought] = low < high ? [low, high, out, back] : [high, low, back, out]
        found.push({ first, second, out: { ...sold }, back: { ...bought }, net, from, to })
      }
      return found.sort((x, y) => y.out.trades + y.back.trades - x.out.trades - x.back.trades || (x.first + x.second < y.first + y.second ? -1 : 1))
    },
  }
}
