import { formatAmount, groupDigits, parseAmount, percentOf } from '../../../shared/decimal.ts'
import type {
  Concentration,
  DistributionBand,
  Holder,
  HolderAnalysis,
  PoolHolding,
  ReconciliationRow,
} from '../../../shared/holders.ts'
import type { Supply } from '../../../shared/report.ts'
import type { Tally } from './tally.ts'

export type HolderRecord = Omit<Holder, 'balance' | 'shareOfSupply' | 'rankConfirmed'>
export type PoolRecord = Omit<PoolHolding, 'balance' | 'shareOfSupply'>

const LARGEST_POOLS = 5

const share = (part: bigint, total: string | null) =>
  total === null ? null : percentOf(formatAmount(part), total)

/** Horizon's trustline figures, combined across authorization states. */
export function trustlineTotals(supply: Supply): { amount: string | null; count: number | null } {
  const rows = supply.components.filter((row) => row.key.startsWith('trustlines_'))
  const amounts = rows.flatMap((row) => row.amount ?? [])
  const counts = rows.flatMap((row) => row.count ?? [])
  return {
    amount:
      amounts.length === rows.length
        ? formatAmount(amounts.reduce((sum, value) => sum + parseAmount(value), 0n))
        : null,
    count: counts.length === rows.length ? counts.reduce((sum, value) => sum + value, 0) : null,
  }
}

function bandLabel(index: number): string {
  if (index === 0) return 'Below 1'
  const from = groupDigits((10n ** BigInt(index - 1)).toString())
  return `${from} to under ${groupDigits((10n ** BigInt(index)).toString())}`
}

function reconcile(
  location: string,
  tally: Tally<unknown>,
  reported: string | null,
  reportedCount: number | null,
  complete: boolean,
): ReconciliationRow {
  const difference = reported === null ? null : tally.sum - parseAmount(reported)
  return {
    location,
    found: tally.total,
    foundCount: tally.count,
    reported,
    reportedCount,
    difference: difference === null ? null : formatAmount(difference),
    status: !complete || difference === null ? 'incomplete' : difference === 0n ? 'match' : 'difference',
  }
}

export interface AnalysisInput {
  accounts: Tally<HolderRecord>
  pools: Tally<PoolRecord>
  accountsComplete: boolean
  poolsComplete: boolean
  duplicatesSkipped: number
  startSupply: Supply
  latestSupply: Supply
}

export function analyseHolders(input: AnalysisInput): HolderAnalysis {
  const { accounts, pools, accountsComplete, latestSupply } = input
  const supply = latestSupply.denominator
  const trustlines = trustlineTotals(latestSupply)
  const startTrustlines = trustlineTotals(input.startSupply)
  const component = (key: string) => latestSupply.components.find((row) => row.key === key)

  // No unseen account can hold more than the balance that is still unseen. This
  // settles the top ranks early, and caps how high concentration could go.
  let unseen: bigint | null = accountsComplete ? 0n : null
  if (!accountsComplete && trustlines.amount !== null) {
    const rest = parseAmount(trustlines.amount) - accounts.sum
    unseen = rest > 0n ? rest : 0n
  }

  const concentration: Concentration[] = [10, 20, 50].map((top) => {
    const group = accounts.largest.slice(0, top)
    const amount = group.reduce((sum, entry) => sum + entry.balance, 0n)
    return {
      top,
      accounts: group.length,
      amount: formatAmount(amount),
      shareOfSupply: share(amount, supply),
      shareOfTrustlines: share(amount, trustlines.amount),
      maxShareOfSupply: unseen === null ? null : share(amount + unseen, supply),
    }
  })

  const distribution: DistributionBand[] = []
  accounts.bands.forEach((band, index) => {
    if (!band) return
    distribution.push({
      label: bandLabel(index),
      accounts: band.count,
      amount: formatAmount(band.sum),
      shareOfTrustlines: share(band.sum, accounts.total),
    })
  })

  const totalOnly = (key: string, location: string): ReconciliationRow => ({
    location,
    found: null,
    foundCount: null,
    reported: component(key)?.amount ?? null,
    reportedCount: component(key)?.count ?? null,
    difference: null,
    status: 'total_only',
  })

  return {
    trustlinesFound: accounts.count,
    positiveHolders: accounts.count - accounts.zero,
    zeroBalances: accounts.zero,
    duplicatesSkipped: input.duplicatesSkipped,
    denominators: { supply, trustlines: trustlines.amount },
    concentration,
    holders: accounts.largest.map(({ balance, item }) => ({
      ...item,
      balance: formatAmount(balance),
      shareOfSupply: share(balance, supply),
      rankConfirmed: accountsComplete || (unseen !== null && balance > unseen),
    })),
    distribution,
    pools: {
      found: pools.count,
      largest: pools.largest.slice(0, LARGEST_POOLS).map(({ balance, item }) => ({
        ...item,
        balance: formatAmount(balance),
        shareOfSupply: share(balance, supply),
      })),
    },
    reconciliation: [
      reconcile('Account trustlines', accounts, trustlines.amount, trustlines.count, accountsComplete),
      reconcile(
        'Liquidity pools',
        pools,
        component('liquidity_pools')?.amount ?? null,
        component('liquidity_pools')?.count ?? null,
        input.poolsComplete,
      ),
      totalOnly('claimable_balances', 'Claimable balances'),
      totalOnly('contracts', 'Contracts'),
    ],
    movementDuringScan:
      trustlines.amount === null || startTrustlines.amount === null
        ? null
        : formatAmount(parseAmount(trustlines.amount) - parseAmount(startTrustlines.amount)),
  }
}
