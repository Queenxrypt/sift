/** The subset of Horizon response fields that SIFT reads. */
export interface HorizonPage<T> {
  _embedded: { records: T[] }
}

export interface HorizonFlags {
  auth_required: boolean
  auth_revocable: boolean
  auth_immutable: boolean
  auth_clawback_enabled: boolean
}

/** Supply fields are optional: a missing one is reported, not assumed zero. */
export interface HorizonAsset {
  asset_type: string
  asset_code: string
  asset_issuer: string
  contract_id?: string
  num_claimable_balances?: number
  num_liquidity_pools?: number
  num_contracts?: number
  accounts?: HorizonByAuthorization<number>
  balances?: HorizonByAuthorization<string>
  claimable_balances_amount?: string
  liquidity_pools_amount?: string
  contracts_amount?: string
  flags?: HorizonFlags
}

export interface HorizonByAuthorization<T> {
  authorized?: T
  authorized_to_maintain_liabilities?: T
  unauthorized?: T
}

export interface HorizonBalance {
  balance: string
  asset_code?: string
  asset_issuer?: string
  is_authorized?: boolean
  is_authorized_to_maintain_liabilities?: boolean
}

export interface HorizonPool {
  id: string
  reserves: { asset: string; amount: string }[]
}

export interface HorizonAccount {
  account_id: string
  balances: HorizonBalance[]
  signers: { weight: number }[]
  thresholds: { med_threshold: number }
  home_domain?: string
  last_modified_ledger?: number
  last_modified_time?: string
}
