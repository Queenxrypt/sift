import { estimateRequests } from '../../../shared/holders.ts'

/** A slice of the account key space: keys above `cursor` and below `end`. */
export interface KeyRange {
  cursor: string
  end: string | null
}

/** Base32 characters in the order Horizon sorts them (ASCII). */
const SORTED = '234567ABCDEFGHIJKLMNOPQRSTUVWXYZ'

/**
 * Splits the key space so that ranges can be read in parallel. The second
 * character of an account key is always A to D, and the rest are close to
 * uniform. Horizon accepts a bare prefix as a cursor.
 */
export function splitKeySpace(trustlines: number): KeyRange[] {
  const requests = estimateRequests(trustlines)
  const perLetter = requests < 40 ? 1 : requests < 2000 ? 4 : 32
  const starts = [...'ABCD'].flatMap((letter) =>
    Array.from({ length: perLetter }, (_, i) => `G${letter}${SORTED[(i * 32) / perLetter]}`),
  )
  return starts.map((cursor, i) => ({ cursor, end: starts[i + 1] ?? null }))
}
