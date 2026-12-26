import type { TradeKind } from '../../../shared/trading.ts'
import type { HorizonAssetRef, HorizonTrade, HorizonTradeEffect } from '../../horizon/types.ts'

/**
 * When a trade leaves no resting offer behind, Horizon reports the taker's
 * offer ID as 2^62 plus the operation ID. Verified against Mainnet records.
 */
const SYNTHETIC_OFFER = 1n << 62n

export const assetKeyOf = (ref: HorizonAssetRef) =>
  ref.asset_type === 'native' ? 'native' : `${ref.asset_code}:${ref.asset_issuer}`

export const operationIdOf = (trade: HorizonTrade) => trade.id.split('-')[0]!

/**
 * Classifies a trade from its own record where that is conclusive.
 * - Only path payments can trade with a liquidity pool (CAP-38).
 * - A real taker offer ID means an offer operation left an offer behind.
 * - A synthetic one could be either, so the operation must be looked up.
 */
export function classifyTrade(trade: HorizonTrade): TradeKind {
  if (trade.trade_type === 'liquidity_pool') return 'pool_path'
  const taker = trade.base_is_seller ? trade.counter_offer_id : trade.base_offer_id
  return taker && BigInt(taker) < SYNTHETIC_OFFER ? 'offer' : 'unchecked'
}

export function kindFromOperation(type: string): TradeKind {
  if (type.startsWith('path_payment')) return 'book_path'
  return type.includes('offer') ? 'offer' : 'unchecked'
}

/** The other asset, when one side of an exchange is the asset of interest. */
export function counterpart(assetKey: string, one: string, other: string): string | null {
  if (one === other) return null
  return one === assetKey ? other : other === assetKey ? one : null
}

/** The two assets exchanged, or null when the effect is not a trade. */
export function exchangeOf(effect: HorizonTradeEffect): [string, string] | null {
  // Pool trades name each asset in one string. Order-book trades split the fields.
  if (effect.sold && effect.bought) return [effect.sold.asset, effect.bought.asset]
  if (!effect.sold_asset_type || !effect.bought_asset_type) return null
  return [
    assetKeyOf({ asset_type: effect.sold_asset_type, asset_code: effect.sold_asset_code, asset_issuer: effect.sold_asset_issuer }),
    assetKeyOf({ asset_type: effect.bought_asset_type, asset_code: effect.bought_asset_code, asset_issuer: effect.bought_asset_issuer }),
  ]
}
