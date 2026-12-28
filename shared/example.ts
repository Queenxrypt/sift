import type { AccountJob } from './account.ts'
import type { AssetId } from './assetId.ts'
import type { HolderScan } from './holders.ts'
import type { PatternJob } from './patterns.ts'
import type { AssetReport } from './report.ts'
import type { TradingJob } from './trading.ts'

/** What the landing page needs to know before the report itself is loaded. */
export interface ExampleSummary {
  asset: AssetId
  /** When the investigation finished. Each section also states its own times. */
  capturedAt: string
}

/** A finished investigation, saved exactly as SIFT's own API returned it. */
export interface ExampleReport extends ExampleSummary {
  report: AssetReport
  holders: HolderScan
  trading: TradingJob
  patterns: PatternJob
  /** Accounts saved in a second file, which is loaded when one is opened. */
  accounts: string[]
}

export type ExampleAccounts = Record<string, AccountJob>
