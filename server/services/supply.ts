import { percentOf, sumAmounts } from '../../shared/decimal.ts'
import type { Supply, SupplyComponent } from '../../shared/report.ts'
import type { HorizonAsset } from '../horizon/types.ts'

/** Keeps every balance location separate, then sums only what was returned. */
export function analyseSupply(record: HorizonAsset): { supply: Supply; missing: string[] } {
  const { balances, accounts } = record
  const rows: Omit<SupplyComponent, 'share'>[] = [
    {
      key: 'trustlines_authorized',
      label: 'Trustlines, authorized',
      amount: balances?.authorized ?? null,
      count: accounts?.authorized ?? null,
      countUnit: 'trustlines',
      sourceField: 'balances.authorized',
    },
    {
      key: 'trustlines_maintain',
      label: 'Trustlines, limited to maintaining liabilities',
      amount: balances?.authorized_to_maintain_liabilities ?? null,
      count: accounts?.authorized_to_maintain_liabilities ?? null,
      countUnit: 'trustlines',
      sourceField: 'balances.authorized_to_maintain_liabilities',
    },
    {
      key: 'trustlines_unauthorized',
      label: 'Trustlines, unauthorized',
      amount: balances?.unauthorized ?? null,
      count: accounts?.unauthorized ?? null,
      countUnit: 'trustlines',
      sourceField: 'balances.unauthorized',
    },
    {
      key: 'claimable_balances',
      label: 'Claimable balances',
      amount: record.claimable_balances_amount ?? null,
      count: record.num_claimable_balances ?? null,
      countUnit: 'claimable balances',
      sourceField: 'claimable_balances_amount',
    },
    {
      key: 'liquidity_pools',
      label: 'Liquidity pools',
      amount: record.liquidity_pools_amount ?? null,
      count: record.num_liquidity_pools ?? null,
      countUnit: 'pools',
      sourceField: 'liquidity_pools_amount',
    },
    {
      key: 'contracts',
      label: 'Contracts',
      amount: record.contracts_amount ?? null,
      count: record.num_contracts ?? null,
      countUnit: 'contracts',
      sourceField: 'contracts_amount',
    },
  ]

  const amounts = rows.flatMap((row) => row.amount ?? [])
  const total = amounts.length > 0 ? sumAmounts(amounts) : null
  // A sum with a part missing would make every share too high.
  const denominator = amounts.length === rows.length ? total : null
  return {
    supply: {
      components: rows.map((row) => ({
        ...row,
        share: row.amount === null || denominator === null ? null : percentOf(row.amount, denominator),
      })),
      total,
      denominator,
      calculation: denominator === null
        ? 'Horizon did not return every balance location, so the full supply is unknown. Shares of supply cannot be calculated from the locations that were returned, as every share would be too high.'
        : 'Total is the exact sum of the balance locations listed. Each share is that location divided by this total, rounded to two decimal places.',
    },
    missing: rows.filter((row) => row.amount === null).map((row) => row.sourceField),
  }
}
