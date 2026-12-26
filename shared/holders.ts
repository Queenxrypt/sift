import type { ApiError, Section } from './report.ts'

/** Horizon's maximum page size for /accounts, verified against Mainnet. */
export const PAGE_SIZE = 200

/** Scans up to this many requests start on their own. Larger ones ask first. */
export const AUTO_START_REQUESTS = 60

export const estimateRequests = (trustlines: number) => Math.ceil(trustlines / PAGE_SIZE)

export interface Holder {
  account: string
  balance: string
  shareOfSupply: string | null
  /** True when no account still unscanned could outrank this one. */
  rankConfirmed: boolean
  authorization: 'authorized' | 'maintain_liabilities' | 'unauthorized'
  /** Signer weight is too low to authorize a payment. */
  cannotSign: boolean
  activeSigners: number
  homeDomain: string | null
  evidenceUrl: string
}

export interface PoolHolding {
  id: string
  pairedWith: string
  balance: string
  shareOfSupply: string | null
  evidenceUrl: string
}

export interface Concentration {
  top: number
  /** Fewer than `top` when the asset has fewer positive balances. */
  accounts: number
  amount: string
  shareOfSupply: string | null
  shareOfTrustlines: string | null
  /** Highest possible share, given the balance not yet scanned. */
  maxShareOfSupply: string | null
}

export interface DistributionBand {
  label: string
  accounts: number
  amount: string
  shareOfTrustlines: string | null
}

export interface ReconciliationRow {
  location: string
  found: string | null
  foundCount: number | null
  reported: string | null
  reportedCount: number | null
  difference: string | null
  status: 'match' | 'difference' | 'incomplete' | 'total_only'
}

export interface HolderAnalysis {
  trustlinesFound: number
  positiveHolders: number
  zeroBalances: number
  duplicatesSkipped: number
  denominators: { supply: string; trustlines: string | null }
  concentration: Concentration[]
  holders: Holder[]
  distribution: DistributionBand[]
  pools: { found: number; largest: PoolHolding[] }
  reconciliation: ReconciliationRow[]
  /** Change in Horizon's own trustline total while the scan ran. */
  movementDuringScan: string | null
}

export interface ScanProgress {
  trustlinesFound: number
  trustlinesExpected: number | null
  percent: number | null
  requests: number
  concurrency: number
  secondsRemaining: number | null
}

export type HolderScan =
  | { state: 'not_started' }
  | {
      state: 'running' | 'paused' | 'finished'
      pauseReason: 'user' | 'idle' | 'errors' | null
      progress: ScanProgress
      section: Section<HolderAnalysis>
    }

export type HolderScanResult = { ok: true; scan: HolderScan } | { ok: false; error: ApiError }
