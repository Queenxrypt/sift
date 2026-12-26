import type { Job } from './jobs.ts'

export type TransferKind =
  | 'payment'
  | 'path_payment'
  | 'conversion'
  | 'trade'
  | 'pool'
  | 'claimable'
  | 'contract'
  | 'other'

export type Direction = 'in' | 'out'

export interface TrustlineBalance {
  code: string
  issuer: string | null
  balance: string
  limit: string | null
  authorized: boolean
  /** Promised to this account's own open sell offers. */
  committed: string
}

export interface AccountProfile {
  /** Null when the account holds no trustline for the asset. */
  assetBalance: TrustlineBalance | null
  /** This asset first, then XLM, then other assets by code. */
  balances: TrustlineBalance[]
  signers: { key: string; type: string; weight: number }[]
  thresholds: { low: number; medium: number; high: number }
  /** Signer weight is too low to authorize a payment. */
  cannotSign: boolean
  flags: { required: boolean; revocable: boolean; clawback: boolean; immutable: boolean }
  homeDomain: string | null
  sponsor: string | null
  dataEntries: number
  lastModifiedAt: string | null
  evidenceUrl: string
}

export interface AccountCreation {
  createdAt: string
  creator: string
  startingBalance: string
  evidenceUrl: string
}

export interface PoolMembership {
  id: string
  assets: string[]
  holdsAsset: boolean
  shares: string
  evidenceUrl: string
}

export interface Transfer {
  operation: string
  at: string
  kind: TransferKind
  direction: Direction
  amount: string
  /** Null when the record names no other party. */
  counterparty: string | null
  transaction: string | null
  evidenceUrl: string
}

export interface VerifiedTransfer extends Transfer {
  /** Read back from its transaction. Null until checked, or if that failed. */
  check: { successful: boolean; ledger: number | null; memo: string | null; operations: number } | null
}

export interface FlowTotal {
  count: number
  amount: string
}

export interface Counterparty {
  address: string
  type: 'account' | 'contract'
  /** Direct dealings in any asset: payments, account creation and merges. */
  interactions: number
  received: FlowTotal
  sent: FlowTotal
  /** Order-book trades of the asset that matched with this account. */
  trades: number
  firstAt: string
  lastAt: string
  evidenceUrl: string
}

export interface RepeatedTransfer {
  counterparty: string
  direction: Direction
  amount: string
  count: number
  firstAt: string
  lastAt: string
  evidence: string[]
}

export interface AccountChange {
  at: string
  type: string
  summary: string
  evidenceUrl: string
}

export interface AccountActivity {
  from: string | null
  to: string | null
  /** True when everything Horizon keeps for the account has been read. */
  reachedStart: boolean
  operations: number
  received: FlowTotal
  sent: FlowTotal
  kinds: { kind: TransferKind; received: FlowTotal; sent: FlowTotal }[]
  operationTypes: { type: string; count: number }[]
  timeline: {
    unit: 'day' | 'month'
    periods: { period: string; operations: number; received: FlowTotal; sent: FlowTotal }[]
  }
  counterparties: { total: number; listed: Counterparty[] }
  largest: VerifiedTransfer[]
  repeated: RepeatedTransfer[]
  /** Newest first, cut to a fixed length. */
  transfers: { total: number; listed: Transfer[] }
  changes: AccountChange[]
  contracts: { address: string; calls: number; functions: string[]; lastAt: string; evidenceUrl: string }[]
  /**
   * Current balance minus the net flow read. This is what the account held
   * before the period, so it should be zero once its whole life has been read.
   */
  impliedOpeningBalance: string | null
}

export interface AccountInvestigation {
  account: string
  isIssuer: boolean
  /** False when Horizon has no such account now. Null until read. */
  exists: boolean | null
  profile: AccountProfile | null
  creation: AccountCreation | null
  historyStart: string | null
  pools: PoolMembership[]
  activity: AccountActivity
}

export interface AccountProgress {
  requests: number
  operations: number
  effects: number
  oldest: string | null
}

export type AccountJob = Job<AccountProgress, AccountInvestigation>
