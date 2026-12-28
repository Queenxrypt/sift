import type { AssetField, AssetId } from './assetId.ts'

export type CoverageStatus = 'complete' | 'partial' | 'unavailable' | 'not_applicable'

/** Recorded for every report section (TECHNICAL_SPEC section 7). */
export interface Coverage {
  status: CoverageStatus
  source: string
  endpoint: string
  /** Full request URL, usable as an evidence link. */
  url: string
  scope: string
  timeWindow: string
  pages: number
  records: number
  paginationComplete: boolean
  resourceLimits: string[]
  errors: string[]
  /** Failed attempts that were retried before the final outcome. */
  retries: number
  retrievedAt: string
  latestLedger: number | null
}

/** Each section carries its own coverage, so sections can fail independently. */
export interface Section<T> {
  data: T | null
  coverage: Coverage
  notes: string[]
}

export interface AssetFlags {
  authRequired: boolean
  authRevocable: boolean
  authImmutable: boolean
  authClawbackEnabled: boolean
}

export interface AssetOverview {
  assetType: string
  contractId: string | null
  flags: AssetFlags | null
}

export interface SupplyComponent {
  key: string
  label: string
  /** Exact decimal string. Null when Horizon did not return the figure. */
  amount: string | null
  share: string | null
  count: number | null
  countUnit: string
  sourceField: string
}

export interface Supply {
  components: SupplyComponent[]
  /** Sum of the figures returned. Null when Horizon returned none of them. */
  total: string | null
  /** What shares are divided by. Null unless every location was returned. */
  denominator: string | null
  calculation: string
}

export interface IssuerInfo {
  homeDomain: string | null
  lastModifiedAt: string | null
  lastModifiedLedger: number | null
}

/** Later milestones add sections here: holders, trading, wallets, patterns. */
export interface AssetReport {
  asset: AssetId
  overview: Section<AssetOverview>
  supply: Section<Supply>
  issuer: Section<IssuerInfo>
}

export type ApiErrorCode =
  | 'invalid_input'
  | 'issuer_not_found'
  | 'asset_not_found'
  | 'rate_limited'
  | 'timeout'
  | 'network'
  | 'upstream'
  | 'busy'
  | 'internal'

export interface ApiError {
  code: ApiErrorCode
  message: string
  fields?: Partial<Record<AssetField, string>>
  /** Request that supports the message, when there is one. */
  evidenceUrl?: string
}
