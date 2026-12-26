import { formatAmount, parseAmount } from '../../../shared/decimal.ts'

export interface Ranked<T> {
  balance: bigint
  item: T
}

/**
 * Running totals for a scan. Memory stays constant however many records are
 * added: only the largest `keep` are retained individually.
 */
export function createTally<T>(keep: number) {
  const largest: Ranked<T>[] = []
  /** Index 0 is below 1 unit. Index n is a whole part with n digits. */
  const bands: { count: number; sum: bigint }[] = []
  let count = 0
  let zero = 0
  let sum = 0n

  return {
    add(balance: string, item: () => T) {
      const units = parseAmount(balance)
      count++
      if (units === 0n) {
        zero++
        return
      }
      sum += units

      const whole = units / 10_000_000n
      const index = whole === 0n ? 0 : whole.toString().length
      const band = (bands[index] ??= { count: 0, sum: 0n })
      band.count++
      band.sum += units

      if (largest.length === keep && units <= largest[keep - 1]!.balance) return
      const at = largest.findIndex((entry) => entry.balance < units)
      largest.splice(at === -1 ? largest.length : at, 0, { balance: units, item: item() })
      if (largest.length > keep) largest.pop()
    },
    largest: largest as readonly Ranked<T>[],
    bands: bands as readonly ({ count: number; sum: bigint } | undefined)[],
    get count() {
      return count
    },
    get zero() {
      return zero
    },
    get sum() {
      return sum
    },
    get total() {
      return formatAmount(sum)
    },
  }
}

export type Tally<T> = ReturnType<typeof createTally<T>>
