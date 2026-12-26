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
  asset_type?: string
  limit?: string
  selling_liabilities?: string
  liquidity_pool_id?: string
  asset_code?: string
  asset_issuer?: string
  is_authorized?: boolean
  is_authorized_to_maintain_liabilities?: boolean
}

export interface HorizonPool {
  id: string
  reserves: { asset: string; amount: string }[]
}

export interface HorizonAssetRef {
  asset_type: string
  asset_code?: string
  asset_issuer?: string
}

export interface HorizonOffer {
  id: string
  paging_token: string
  selling: HorizonAssetRef
  buying: HorizonAssetRef
}

/** One side of a trade is an account's offer or a pool. */
export interface HorizonTrade {
  id: string
  paging_token: string
  ledger_close_time: string
  trade_type: string
  base_is_seller: boolean
  base_offer_id?: string
  base_account?: string
  base_amount: string
  base_asset_type: string
  base_asset_code?: string
  base_asset_issuer?: string
  counter_offer_id?: string
  counter_account?: string
  counter_amount: string
  counter_asset_type: string
  counter_asset_code?: string
  counter_asset_issuer?: string
}

export interface HorizonTradeDay {
  /** Start of the UTC day in milliseconds. */
  timestamp: string
  trade_count: string
  base_volume: string
  counter_volume: string
}

/** Only the fields present on "trade" and "liquidity_pool_trade" effects. */
export interface HorizonTradeEffect {
  type: string
  paging_token: string
  sold_asset_type?: string
  sold_asset_code?: string
  sold_asset_issuer?: string
  bought_asset_type?: string
  bought_asset_code?: string
  bought_asset_issuer?: string
  sold?: { asset: string }
  bought?: { asset: string }
}

/** Fields SIFT reads from any operation type. Most apply to only a few. */
export interface HorizonOperation {
  id: string
  paging_token: string
  type: string
  created_at: string
  source_account: string
  transaction_hash: string
  transaction_successful: boolean
  transaction?: { ledger?: number; memo?: string; operation_count?: number }
  from?: string
  to?: string
  account?: string
  into?: string
  funder?: string
  trustor?: string
  starting_balance?: string
  amount?: string
  asset_type?: string
  asset_code?: string
  asset_issuer?: string
  limit?: string
  claimants?: { destination: string }[]
  name?: string
  value?: string
  signer_key?: string
  signer_weight?: number
  master_key_weight?: number
  low_threshold?: number
  med_threshold?: number
  high_threshold?: number
  home_domain?: string
  set_flags_s?: string[]
  clear_flags_s?: string[]
  parameters?: { type: string; value: string }[]
  asset_balance_changes?: {
    asset_type?: string
    asset_code?: string
    asset_issuer?: string
    from?: string
    to?: string
    amount: string
  }[]
}

/** Fields SIFT reads from effects that change a balance. */
export interface HorizonEffect {
  paging_token: string
  type: string
  created_at: string
  amount?: string
  asset_type?: string
  asset_code?: string
  asset_issuer?: string
  seller?: string
  sold_amount?: string
  sold_asset_type?: string
  sold_asset_code?: string
  sold_asset_issuer?: string
  bought_amount?: string
  bought_asset_type?: string
  bought_asset_code?: string
  bought_asset_issuer?: string
  reserves_deposited?: { asset: string; amount: string }[]
  reserves_received?: { asset: string; amount: string }[]
}

export interface HorizonAccount {
  account_id: string
  balances: HorizonBalance[]
  signers: { weight: number; key?: string; type?: string }[]
  thresholds: { med_threshold: number; low_threshold?: number; high_threshold?: number }
  flags?: HorizonFlags
  data?: Record<string, string>
  sponsor?: string
  home_domain?: string
  last_modified_ledger?: number
  last_modified_time?: string
}
