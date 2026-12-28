import { formatAmount, parseAmount } from '../../../shared/decimal.ts'
import type {
  AccountActivity,
  AccountChange,
  Direction,
  RepeatedTransfer,
  Transfer,
  TransferKind,
  VerifiedTransfer,
} from '../../../shared/account.ts'
import { HORIZON_URL } from '../../horizon/client.ts'
import type { HorizonEffect, HorizonOperation } from '../../horizon/types.ts'
import { createTally } from '../holders/tally.ts'
import { assetKeyOf } from '../trading/classify.ts'
import {
  balanceChanges,
  compareIds,
  describeCall,
  describeChange,
  flow,
  ledgerOf,
  operationIdOf,
  otherParty,
} from './records.ts'

const LISTED_TRANSFERS = 200
const LISTED_CHANGES = 50
const LISTED_COUNTERPARTIES = 25
const LISTED_LARGEST = 10
const LISTED_REPEATED = 10
/** The same amount, to or from the same party, at least this many times. */
export const REPEATED_AT_LEAST = 3
const DAILY_UP_TO_DAYS = 45

interface Flows {
  in: { count: number; amount: bigint }
  out: { count: number; amount: bigint }
}

const emptyFlows = (): Flows => ({ in: { count: 0, amount: 0n }, out: { count: 0, amount: 0n } })
const received = (flows: Flows) => flow(flows.in.count, flows.in.amount)
const sent = (flows: Flows) => flow(flows.out.count, flows.out.amount)
const evidence = (operation: string) => `${HORIZON_URL}/operations/${operation}`

function addTo(flows: Flows, direction: Direction, amount: bigint) {
  flows[direction].count++
  flows[direction].amount += amount
}

/** A change to this asset's trustline or authorization. */
export interface AssetChange {
  operation: string
  at: string
  type: string
  /** The account whose trustline changed. */
  holder: string
  removed: boolean
  /** True when the ledger records a new trustline, not a new limit on one. */
  created: boolean
}

/** Everything read, uncut, for rules that compare accounts. */
export interface ActivityEvidence {
  from: string | null
  to: string | null
  reachedStart: boolean
  operations: number
  /** Newest first. */
  transfers: (Omit<Transfer, 'amount'> & { amount: bigint })[]
  assetChanges: AssetChange[]
  /** Net change of the balance since a moment, up to when the balance was read. */
  netSince: (iso: string) => bigint
}

interface Party {
  flows: Flows
  interactions: number
  trades: number
  firstAt: string
  lastAt: string
  latest: string
}

/**
 * Joins an account's operations and effects, newest first, into activity.
 *
 * The two lists page at different speeds. An operation is counted only once
 * both have passed it, so every figure covers exactly the same period.
 */
export function createActivity(account: string, assetKey: string) {
  const operations = new Map<string, HorizonOperation>()
  const effects = new Map<string, HorizonEffect[]>()
  const cursors = { operations: null as string | null, effects: null as string | null }
  const ended = { operations: false, effects: false }

  const totals = emptyFlows()
  const kinds = new Map<TransferKind, Flows>()
  const types = new Map<string, number>()
  const days = new Map<string, { operations: number; flows: Flows }>()
  const parties = new Map<string, Party>()
  const repeats = new Map<string, Omit<RepeatedTransfer, 'evidence'> & { evidence: string[] }>()
  const largest = createTally<Omit<VerifiedTransfer, 'amount'>>(LISTED_LARGEST)
  const contracts = new Map<string, { calls: number; functions: Set<string>; lastAt: string; latest: string }>()
  const transfers: ActivityEvidence['transfers'] = []
  const assetChanges: AssetChange[] = []
  const changes: AccountChange[] = []
  let transferCount = 0
  let operationCount = 0
  let from: string | null = null
  let to: string | null = null
  /** Net flow by ledger is needed only for ledgers after the balance was read. */
  let balanceLedger: number | null = null
  let netBeforeBalance = 0n

  function party(address: string, at: string, operation: string): Party {
    let entry = parties.get(address)
    if (!entry) {
      entry = { flows: emptyFlows(), interactions: 0, trades: 0, firstAt: at, lastAt: at, latest: operation }
      parties.set(address, entry)
    }
    // Records arrive newest first, so each one is the earliest so far.
    entry.firstAt = at
    return entry
  }

  function process(id: string) {
    const operation = operations.get(id)
    const changesFor = effects.get(id) ?? []
    operations.delete(id)
    effects.delete(id)
    const at = operation?.created_at ?? changesFor[0]!.created_at
    to ??= at
    from = at
    operationCount++

    const type = operation?.type ?? 'offer_filled'
    types.set(type, (types.get(type) ?? 0) + 1)
    const day = days.get(at.slice(0, 10)) ?? { operations: 0, flows: emptyFlows() }
    day.operations++
    days.set(at.slice(0, 10), day)

    const direct = otherParty(operation, account)
    if (direct) party(direct, at, id).interactions++

    if (operation) {
      const summary = describeChange(operation, account)
      if (summary && changes.length < LISTED_CHANGES) {
        changes.push({ at, type: operation.type, summary, evidenceUrl: evidence(id) })
      }
      const { type } = operation
      const concerns = type === 'change_trust' || type === 'allow_trust' || type === 'set_trust_line_flags' || type === 'clawback'
      if (concerns && operation.asset_type && assetKeyOf({ ...operation, asset_type: operation.asset_type }) === assetKey) {
        const holder = type === 'change_trust' ? operation.source_account : type === 'clawback' ? operation.from : operation.trustor
        assetChanges.push({
          operation: id,
          at,
          type,
          holder: holder ?? '',
          removed: type === 'change_trust' && operation.limit !== undefined && parseAmount(operation.limit) === 0n,
          created: changesFor.some(
            (effect) =>
              effect.type === 'trustline_created' &&
              effect.asset_type !== undefined &&
              assetKeyOf({ ...effect, asset_type: effect.asset_type }) === assetKey,
          ),
        })
      }
      const call = operation.source_account === account ? describeCall(operation) : null
      if (call) {
        const entry = contracts.get(call.contract) ?? { calls: 0, functions: new Set(), lastAt: at, latest: id }
        entry.calls++
        if (call.name) entry.functions.add(call.name)
        contracts.set(call.contract, entry)
      }
    }

    const moved = balanceChanges(operation, changesFor, account, assetKey)
    for (const { direction, amount, counterparty } of moved?.entries ?? []) {
      const kind = moved!.kind
      transferCount++
      addTo(totals, direction, amount)
      addTo(day.flows, direction, amount)
      const byKind = kinds.get(kind) ?? emptyFlows()
      addTo(byKind, direction, amount)
      kinds.set(kind, byKind)
      if (balanceLedger === null || ledgerOf(id) <= balanceLedger) {
        netBeforeBalance += direction === 'in' ? amount : -amount
      }

      const transfer = {
        operation: id,
        at,
        kind,
        direction,
        counterparty,
        transaction: operation?.transaction_hash ?? null,
        evidenceUrl: evidence(id),
      }
      const text = formatAmount(amount)
      transfers.push({ ...transfer, amount })
      largest.add(text, () => ({ ...transfer, check: null }))

      if (!counterparty || counterparty === account) continue
      const other = party(counterparty, at, id)
      if (kind === 'trade') {
        other.trades++
        continue
      }
      addTo(other.flows, direction, amount)
      if (!direct) other.interactions++
      const key = `${direction} ${counterparty} ${text}`
      const repeat = repeats.get(key) ?? { counterparty, direction, amount: text, count: 0, firstAt: at, lastAt: at, evidence: [] }
      repeat.count++
      repeat.firstAt = at
      if (repeat.evidence.length < REPEATED_AT_LEAST) repeat.evidence.push(evidence(id))
      repeats.set(key, repeat)
    }
  }

  /** Counts everything that both lists have now passed. */
  function settle() {
    const limits = (['operations', 'effects'] as const).filter((list) => !ended[list]).map((list) => cursors[list])
    if (limits.includes(null)) return
    // The operation at a cursor may have more effects on the next page.
    const boundary = limits.reduce((a, b) => (a === null || compareIds(b!, a) > 0 ? b : a), null)
    const ready = [...new Set([...operations.keys(), ...effects.keys()])]
      .filter((id) => boundary === null || compareIds(id, boundary) > 0)
      .sort((a, b) => compareIds(b, a))
    for (const id of ready) process(id)
  }

  return {
    largest: largest.largest,
    get reachedStart() {
      return ended.operations && ended.effects
    },
    get oldest() {
      return from
    },
    setBalanceLedger(ledger: number | null) {
      balanceLedger = ledger
    },
    /** The list to read next: whichever has gone back less far. */
    next(): 'operations' | 'effects' | null {
      if (ended.operations) return ended.effects ? null : 'effects'
      if (ended.effects || cursors.operations === null) return 'operations'
      if (cursors.effects === null) return 'effects'
      return compareIds(cursors.operations, cursors.effects) >= 0 ? 'operations' : 'effects'
    },
    addOperations(page: HorizonOperation[], last: boolean) {
      for (const item of page) {
        if (cursors.operations !== null && compareIds(item.id, cursors.operations) >= 0) continue
        operations.set(item.id, item)
      }
      cursors.operations = page.at(-1)?.id ?? cursors.operations
      ended.operations = last
      settle()
    },
    addEffects(page: HorizonEffect[], last: boolean) {
      for (const item of page) {
        const id = operationIdOf(item)
        const list = effects.get(id) ?? []
        list.push(item)
        effects.set(id, list)
      }
      const oldest = page.at(-1)
      if (oldest) cursors.effects = operationIdOf(oldest)
      ended.effects = last
      settle()
    },
    evidence: (): ActivityEvidence => ({
      from,
      to,
      reachedStart: ended.operations && ended.effects,
      operations: operationCount,
      transfers,
      assetChanges,
      netSince: (iso) =>
        transfers.reduce((net, item) => {
          const counted = item.at >= iso && (balanceLedger === null || ledgerOf(item.operation) <= balanceLedger)
          return counted ? net + (item.direction === 'in' ? item.amount : -item.amount) : net
        }, 0n),
    }),
    /** `balance` is the current balance, or null when that is not meaningful. */
    summary(balance: bigint | null): AccountActivity {
      const span = from && to ? (Date.parse(to) - Date.parse(from)) / 86_400_000 : 0
      const unit = span <= DAILY_UP_TO_DAYS ? 'day' : 'month'
      const periods = new Map<string, { operations: number; flows: Flows }>()
      for (const [day, value] of days) {
        const key = unit === 'day' ? day : day.slice(0, 7)
        const period = periods.get(key) ?? { operations: 0, flows: emptyFlows() }
        period.operations += value.operations
        for (const direction of ['in', 'out'] as const) {
          period.flows[direction].count += value.flows[direction].count
          period.flows[direction].amount += value.flows[direction].amount
        }
        periods.set(key, period)
      }
      return {
        from,
        to,
        reachedStart: ended.operations && ended.effects,
        operations: operationCount,
        received: received(totals),
        sent: sent(totals),
        kinds: [...kinds]
          .map(([kind, flows]) => ({ kind, received: received(flows), sent: sent(flows) }))
          .sort((a, b) => b.received.count + b.sent.count - a.received.count - a.sent.count),
        operationTypes: [...types].map(([type, count]) => ({ type, count })).sort((a, b) => b.count - a.count),
        timeline: {
          unit,
          periods: [...periods]
            .sort(([a], [b]) => (a < b ? 1 : -1))
            .map(([period, value]) => ({
              period,
              operations: value.operations,
              received: received(value.flows),
              sent: sent(value.flows),
            })),
        },
        counterparties: {
          total: parties.size,
          listed: [...parties]
            .sort(([, a], [, b]) => b.interactions - a.interactions || b.trades - a.trades)
            .slice(0, LISTED_COUNTERPARTIES)
            .map(([address, entry]) => ({
              address,
              type: address.startsWith('C') ? 'contract' : 'account',
              interactions: entry.interactions,
              received: received(entry.flows),
              sent: sent(entry.flows),
              trades: entry.trades,
              firstAt: entry.firstAt,
              lastAt: entry.lastAt,
              evidenceUrl: evidence(entry.latest),
            })),
        },
        largest: largest.largest.map(({ balance: amount, item }) => ({ ...item, amount: formatAmount(amount) })),
        repeated: [...repeats.values()]
          .filter((item) => item.count >= REPEATED_AT_LEAST)
          .sort((a, b) => b.count - a.count)
          .slice(0, LISTED_REPEATED),
        transfers: {
          total: transferCount,
          listed: transfers.slice(0, LISTED_TRANSFERS).map((item) => ({ ...item, amount: formatAmount(item.amount) })),
        },
        changes,
        contracts: [...contracts]
          .sort(([, a], [, b]) => b.calls - a.calls)
          .slice(0, LISTED_LARGEST)
          .map(([address, entry]) => ({
            address,
            calls: entry.calls,
            functions: [...entry.functions],
            lastAt: entry.lastAt,
            evidenceUrl: evidence(entry.latest),
          })),
        impliedOpeningBalance:
          balance === null || from === null ? null : formatAmount(balance - netBeforeBalance),
      }
    },
  }
}
