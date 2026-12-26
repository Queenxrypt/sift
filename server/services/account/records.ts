import { formatAmount, parseAmount } from '../../../shared/decimal.ts'
import type { Direction, TransferKind } from '../../../shared/account.ts'
import { encodeContractId } from '../../../shared/strkey.ts'
import type { HorizonEffect, HorizonOperation } from '../../horizon/types.ts'
import { assetKeyOf } from '../trading/classify.ts'

export interface Entry {
  direction: Direction
  amount: bigint
  counterparty: string | null
}

const sum = (entries: Entry[], direction: Direction) =>
  entries.reduce((total, entry) => (entry.direction === direction ? total + entry.amount : total), 0n)

export function kindOf(operation: HorizonOperation | undefined, onlyTrades: boolean): TransferKind {
  if (onlyTrades) return 'trade'
  const type = operation?.type ?? ''
  if (type === 'payment') return 'payment'
  if (type.startsWith('path_payment')) return operation!.from === operation!.to ? 'conversion' : 'path_payment'
  if (type.startsWith('liquidity_pool')) return 'pool'
  if (type.includes('claimable_balance')) return 'claimable'
  return type === 'invoke_host_function' ? 'contract' : 'other'
}

/** The other party to a transfer, when the operation names exactly one. */
export function otherParty(operation: HorizonOperation | undefined, account: string): string | null {
  if (!operation) return null
  let parties: (string | undefined)[] = []
  if (operation.type === 'payment' || operation.type.startsWith('path_payment') || operation.type === 'clawback') {
    parties = [operation.from, operation.to]
  } else if (operation.type === 'create_account') parties = [operation.funder, operation.account]
  else if (operation.type === 'account_merge') parties = [operation.account, operation.into]
  else if (operation.type === 'create_claimable_balance') {
    parties = [operation.source_account, ...(operation.claimants ?? []).map((item) => item.destination)]
  }
  const others = [...new Set(parties)].filter((party) => party && party !== account)
  return others.length === 1 ? others[0]! : null
}

/**
 * Works out how one operation changed an account's balance of an asset.
 *
 * Effects are exact, but a path payment appears in them twice: as a debit or
 * credit, and again as the trades it was routed through. Trades are therefore
 * counted only when the operation did not credit or debit the account directly.
 */
export function balanceChanges(
  operation: HorizonOperation | undefined,
  effects: HorizonEffect[],
  account: string,
  assetKey: string,
): { kind: TransferKind; entries: Entry[] } | null {
  const other = otherParty(operation, account)
  const direct: Entry[] = []
  const traded: Entry[] = []
  let anyDirect = false

  for (const effect of effects) {
    if (effect.type === 'account_credited' || effect.type === 'account_debited') {
      anyDirect = true
      if (effect.amount && effect.asset_type && assetKeyOf({ ...effect, asset_type: effect.asset_type }) === assetKey) {
        direct.push({
          direction: effect.type === 'account_credited' ? 'in' : 'out',
          amount: parseAmount(effect.amount),
          counterparty: other,
        })
      }
    } else if (effect.type === 'trade') {
      const sides = [
        ['out', effect.sold_amount, effect.sold_asset_type, effect.sold_asset_code, effect.sold_asset_issuer],
        ['in', effect.bought_amount, effect.bought_asset_type, effect.bought_asset_code, effect.bought_asset_issuer],
      ] as const
      for (const [direction, amount, type, code, issuer] of sides) {
        if (!amount || !type || assetKeyOf({ asset_type: type, asset_code: code, asset_issuer: issuer }) !== assetKey) continue
        traded.push({ direction, amount: parseAmount(amount), counterparty: effect.seller ?? null })
      }
    } else {
      // Pool deposits take reserves from the account. Withdrawals return them.
      const moved = effect.reserves_deposited ?? effect.reserves_received
      for (const reserve of moved ?? []) {
        if (reserve.asset !== assetKey) continue
        direct.push({
          direction: effect.reserves_deposited ? 'out' : 'in',
          amount: parseAmount(reserve.amount),
          counterparty: null,
        })
      }
    }
  }

  if (direct.length === 0) {
    return anyDirect || traded.length === 0 ? null : { kind: 'trade', entries: traded }
  }

  // Contract calls can pay several parties, which only the operation names.
  if (operation?.type === 'invoke_host_function') {
    const named = (operation.asset_balance_changes ?? []).flatMap((change): Entry[] => {
      if (!change.asset_type || assetKeyOf({ ...change, asset_type: change.asset_type }) !== assetKey) return []
      const amount = parseAmount(change.amount)
      const entries: Entry[] = []
      if (change.from === account) entries.push({ direction: 'out', amount, counterparty: change.to ?? null })
      if (change.to === account) entries.push({ direction: 'in', amount, counterparty: change.from ?? null })
      return entries
    })
    if (sum(named, 'in') === sum(direct, 'in') && sum(named, 'out') === sum(direct, 'out')) {
      return { kind: 'contract', entries: named }
    }
  }
  return { kind: kindOf(operation, false), entries: direct }
}

/** Reads the contract and function from a call's XDR-encoded parameters. */
export function describeCall(operation: HorizonOperation): { contract: string; name: string | null } | null {
  const [target, name] = operation.parameters ?? []
  if (target?.type !== 'Address') return null
  const address = Buffer.from(target.value, 'base64')
  // Value type 18 is an address, and address type 1 is a contract.
  if (address.length !== 40 || address.readUInt32BE(0) !== 18 || address.readUInt32BE(4) !== 1) return null
  let label: string | null = null
  if (name?.type === 'Sym') {
    const symbol = Buffer.from(name.value, 'base64')
    if (symbol.length >= 8) label = symbol.subarray(8, 8 + symbol.readUInt32BE(4)).toString('ascii')
  }
  return { contract: encodeContractId(address.subarray(8)), name: label }
}

const code = (item: { asset_type?: string; asset_code?: string }) =>
  item.asset_code ?? (item.asset_type === 'native' ? 'XLM' : 'pool shares')

/** Describes operations that change an account rather than move its assets. */
export function describeChange(operation: HorizonOperation, account: string): string | null {
  const own = operation.source_account === account
  switch (operation.type) {
    case 'create_account':
      return operation.account === account ? 'Account created' : `Created account ${operation.account}`
    case 'account_merge':
      return operation.account === account
        ? `Closed and merged into ${operation.into}`
        : `Received the XLM of closed account ${operation.account}`
    case 'change_trust': {
      if (!own) return null
      const removed = operation.limit !== undefined && parseAmount(operation.limit) === 0n
      return `${removed ? 'Removed' : 'Added or changed'} trustline for ${code(operation)}`
    }
    case 'set_options': {
      if (!own) return `Settings of ${operation.source_account} changed`
      const parts: string[] = []
      if (operation.signer_key) {
        parts.push(operation.signer_weight === 0 ? `removed signer ${operation.signer_key}` : `set signer ${operation.signer_key} to weight ${operation.signer_weight}`)
      }
      if (operation.master_key_weight !== undefined) parts.push(`set master key weight to ${operation.master_key_weight}`)
      if ([operation.low_threshold, operation.med_threshold, operation.high_threshold].some((value) => value !== undefined)) {
        parts.push('changed thresholds')
      }
      if (operation.home_domain !== undefined) parts.push(`set home domain to ${operation.home_domain || 'nothing'}`)
      if (operation.set_flags_s?.length) parts.push(`turned on ${operation.set_flags_s.join(', ')}`)
      if (operation.clear_flags_s?.length) parts.push(`turned off ${operation.clear_flags_s.join(', ')}`)
      return parts.length > 0 ? `Settings: ${parts.join(', ')}` : 'Settings changed'
    }
    case 'allow_trust':
    case 'set_trust_line_flags':
      return `Trustline authorization changed for ${code(operation)}${operation.trustor ? `, held by ${operation.trustor}` : ''}`
    case 'clawback':
      return `${operation.amount} ${code(operation)} clawed back from ${operation.from}`
    case 'manage_data':
      return `Data entry ${operation.name ?? ''} ${operation.value ? 'set' : 'removed'}`
    default:
      return null
  }
}

export const operationIdOf = (effect: HorizonEffect) => effect.paging_token.split('-')[0]!

/** Orders operation IDs, which are too large for numbers. */
export const compareIds = (a: string, b: string) =>
  a.length !== b.length ? a.length - b.length : a < b ? -1 : a > b ? 1 : 0

/** Horizon keeps the ledger number in the upper half of an operation ID. */
export const ledgerOf = (operation: string) => Number(BigInt(operation) >> 32n)

export const flow = (count: number, amount: bigint) => ({ count, amount: formatAmount(amount) })
