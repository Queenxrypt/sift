import { formatAmount, groupDigits, percentOf } from '../../../shared/decimal.ts'
import type { Finding, FindingCategory } from '../../../shared/patterns.ts'
import type { PatternInput } from './input.ts'

const LISTED_ITEMS = 10

/** What a rule reports. Its identity and item limit are added by the engine. */
export type Draft = Omit<Finding, 'id' | 'category' | 'title' | 'moreItems' | 'related'> & {
  related?: string[]
  /** Overrides the length of `items` when a rule has already cut its list. */
  totalItems?: number
  /** Lists more than the usual ten items. */
  listed?: number
}

export type Outcome =
  | { outcome: 'found'; draft: Draft }
  | { outcome: 'none' | 'not_checked'; detail: string }

export interface Rule {
  id: string
  category: FindingCategory
  title: string
  /** Not run unless every supply location was returned, as shares would be wrong. */
  needsSupply?: boolean
  /** Pure: the same input always gives the same outcome. */
  run: (input: PatternInput, earlier: Finding[]) => Outcome
}

export const found = (draft: Draft): Outcome => ({ outcome: 'found', draft })
export const none = (detail: string): Outcome => ({ outcome: 'none', detail })
export const notChecked = (detail: string): Outcome => ({ outcome: 'not_checked', detail })

export function toFinding(rule: Rule, draft: Draft): Finding {
  const { totalItems = draft.items.length, related = [], listed = LISTED_ITEMS, ...rest } = draft
  const items = draft.items.slice(0, listed)
  return { ...rest, id: rule.id, category: rule.category, title: rule.title, items, moreItems: totalItems - items.length, related }
}

/** A share worked out elsewhere, which may be unknown. */
export const knownShare = (value: string | null) => (value === null ? 'n/a' : `${value}%`)

/** Exact comparison: is part at least this percentage of total? */
export const shareAtLeast = (part: bigint, total: bigint, percent: bigint) => total > 0n && part * 100n >= total * percent

export const share = (part: bigint, total: bigint) => {
  const value = percentOf(formatAmount(part), formatAmount(total))
  return value === null ? 'n/a' : value === '0.00' && part > 0n ? 'under 0.01%' : `${value}%`
}

export const amount = (units: bigint) => groupDigits(formatAmount(units))
export const signed = (units: bigint) => `${units > 0n ? '+' : ''}${amount(units)}`
export const times = (count: number, one = 'time') => `${groupDigits(String(count))} ${count === 1 ? one : `${one}s`}`
export const number = (count: number) => groupDigits(String(count))

/** Says so when a pattern is real but moves next to nothing. */
export const scaleNote = (moved: bigint, supply: bigint) =>
  supply > 0n && moved * 10_000n < supply
    ? ` The amounts are very small: ${amount(moved)} in all, under 0.01% of supply.`
    : ''
export const big = (a: bigint, b: bigint) => (a < b ? 1 : a > b ? -1 : 0)
