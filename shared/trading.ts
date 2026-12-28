import type { Job } from './jobs.ts'

/** Assets in more pools than this ask before starting, as they need many requests. */
export const AUTO_START_POOLS = 100

/**
 * How a trade came about. Path payments convert one asset to another on the way
 * to a recipient, so they are never counted as ordinary offer trades.
 */
export type TradeKind = 'offer' | 'book_path' | 'pool_path' | 'unchecked'

export type PairSource = 'offers' | 'pools' | 'accounts'

export interface KindTotal {
  kind: TradeKind
  trades: number
  volume: string
}

export interface PairActivity {
  /** "native" or CODE:ISSUER. */
  key: string
  code: string
  issuer: string | null
  sources: PairSource[]
  openOffers: number
  pools: number
  trades: number
  volume: string
  counterVolume: string
  trades30d: number
  volume30d: string
  firstTradeDay: string | null
  lastTradeAt: string | null
  /** Trades read one by one, newest first. Kinds are known only for these. */
  detail: { trades: number; from: string | null; complete: boolean; kinds: KindTotal[] }
  /** Order-book trades alone, which are read further back than the detail. */
  orderBook: { trades: number; from: string | null; complete: boolean }
  /** False when the totals cover only the trades read one by one. */
  totalsComplete: boolean
  evidenceUrl: string
}

export interface TradingAccount {
  account: string
  trades: number
  /** Trades filled by an offer this account had already placed. */
  asMaker: number
  volume: string
  evidenceUrl: string
}

export interface NotableTrade {
  id: string
  at: string
  pair: string
  amount: string
  counterAmount: string
  kind: TradeKind
  evidenceUrl: string
}

export interface DiscoverySource {
  source: PairSource
  label: string
  endpoint: string
  requests: number
  records: number
  pairs: number
  /** Pairs that no earlier source had found. */
  newPairs: number
  failed: number
  complete: boolean
}

/** How much of the order-book history was read, over every pair that traded. */
export interface OrderBookCoverage {
  trades: number
  pairs: number
  pairsComplete: number
  /** Extra pages read beyond the latest trades of each pair. */
  pages: number
  /** The most extra pages one scan, or one request for older trades, may read. */
  pagesPerRequest: number
  /** Pairs with older trades that were not read. Long lists are cut to 10. */
  unread: { code: string; from: string | null }[]
  /** Pairs whose older trades Horizon could not return. */
  failed: number
  /** True when no more can be kept, so older trades can no longer be read. */
  full: boolean
}

export interface TradingAnalysis {
  /** First day of trade history that Horizon keeps. */
  historyStart: string | null
  pairsFound: number
  pairsRead: number
  pairsTraded: number
  totals: { trades: number; volume: string; trades30d: number; volume30d: string }
  detail: { trades: number; kinds: KindTotal[]; accounts: number }
  orderBook: OrderBookCoverage
  /** Most traded first. Long lists are cut to the first 100. */
  pairs: PairActivity[]
  /** Codes of pairs with no trade in Horizon's history. */
  untraded: { count: number; examples: string[] }
  months: { month: string; trades: number; volume: string }[]
  accounts: TradingAccount[]
  largest: NotableTrade[]
  discovery: DiscoverySource[]
}

export interface TradingProgress {
  phase: 'finding' | 'reading' | 'older'
  pairsFound: number
  pairsRead: number
  requests: number
  /** The fewest still to make for the work found so far. */
  requestsLeft: number
  olderPages: number
}

export type TradingJob = Job<TradingProgress, TradingAnalysis>
