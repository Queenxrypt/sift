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

export interface HorizonAccount {
  account_id: string
  balances: HorizonBalance[]
  signers: { weight: number }[]
  thresholds: { med_threshold: number }
  home_domain?: string
  last_modified_ledger?: number
  last_modified_time?: string
}
