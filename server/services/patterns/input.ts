import type { AccountInvestigation } from '../../../shared/account.ts'
import type { AssetId } from '../../../shared/assetId.ts'
import type { HolderAnalysis } from '../../../shared/holders.ts'
import type { Evidence } from '../../../shared/patterns.ts'
import type { Supply } from '../../../shared/report.ts'
import { parseAmount } from '../../../shared/decimal.ts'
import { HORIZON_URL } from '../../horizon/client.ts'
import type { ActivityEvidence } from '../account/activity.ts'
import type { OrderBookEvidence, PairEvidence } from '../trading/job.ts'

export const RECENT_DAYS = 30

export interface AccountEvidence {
  account: string
  roles: string[]
  investigation: AccountInvestigation
  activity: ActivityEvidence
}

/** Everything the rules may use. Rules make no requests of their own. */
export interface PatternInput {
  asset: AssetId
  now: Date
  supply: Supply
  holders: { data: HolderAnalysis; complete: boolean; readAt: string } | null
  trading: { pairs: PairEvidence[]; complete: boolean } | null
  /** Order-book history of every pair, from the same scan. */
  orderBook: OrderBookEvidence | null
  accounts: AccountEvidence[]
  accountsFailed: number
}

/** Zero unless supply is complete. Rules that divide by it set `needsSupply`. */
export const supplyOf = (input: PatternInput) => parseAmount(input.supply.denominator ?? '0')

export const recentStart = (input: PatternInput) =>
  new Date(input.now.getTime() - RECENT_DAYS * 86_400_000).toISOString()

/** True when the account's history was read back to the start of the recent period. */
export const coversRecent = (entry: AccountEvidence, start: string) =>
  entry.activity.reachedStart || (entry.activity.from !== null && entry.activity.from <= start)

/**
 * False when the movements read cannot explain the account's current balance, so
 * some are missing. Null when that cannot be checked, as for the issuer.
 */
export function addsUp({ investigation, activity }: AccountEvidence): boolean | null {
  const opening = investigation.activity.impliedOpeningBalance
  if (opening === null) return null
  const before = parseAmount(opening)
  if (before < 0n) return false
  // An account read from its creation started with none.
  return !(activity.reachedStart && investigation.creation) || before === 0n
}

export const operationEvidence = (operation: string, label: string): Evidence => ({
  kind: 'operation',
  label,
  url: `${HORIZON_URL}/operations/${operation}`,
  operation,
  check: null,
})

export const accountEvidence = (account: string, label = 'Account record'): Evidence => ({
  kind: 'account',
  label,
  url: `${HORIZON_URL}/accounts/${account}`,
})

export const day = (iso: string) => iso.slice(0, 10)
export const minute = (iso: string) => `${iso.slice(0, 16).replace('T', ' ')} UTC`
