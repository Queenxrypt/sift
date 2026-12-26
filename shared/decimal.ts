/**
 * Exact arithmetic for Stellar amounts. Amounts have at most 7 decimal places,
 * so they are held as BigInt counts of 0.0000001 and never as floats.
 */
const DECIMALS = 7
const SCALE = 10n ** BigInt(DECIMALS)

export function parseAmount(value: string): bigint {
  const match = /^(-?)(\d+)(?:\.(\d{1,7}))?$/.exec(value)
  if (!match) throw new Error(`Not a Stellar amount: ${JSON.stringify(value)}`)
  const units = BigInt(match[2]!) * SCALE + BigInt((match[3] ?? '').padEnd(DECIMALS, '0'))
  return match[1] ? -units : units
}

export function formatAmount(units: bigint): string {
  const abs = units < 0n ? -units : units
  const fraction = (abs % SCALE).toString().padStart(DECIMALS, '0')
  return `${units < 0n ? '-' : ''}${abs / SCALE}.${fraction}`
}

export function sumAmounts(values: string[]): string {
  return formatAmount(values.reduce((total, value) => total + parseAmount(value), 0n))
}

/** Percentage to two places, rounded half up. Null when the total is zero. */
export function percentOf(part: string, total: string): string | null {
  const denominator = parseAmount(total)
  if (denominator <= 0n) return null
  const hundredths = (parseAmount(part) * 20000n + denominator) / (denominator * 2n)
  return `${hundredths / 100n}.${(hundredths % 100n).toString().padStart(2, '0')}`
}

/** Adds thousands separators without converting to a number. */
export function groupDigits(value: string): string {
  const [whole = '', fraction] = value.split('.')
  const grouped = whole.replace(/\B(?=(\d{3})+$)/g, ',')
  return fraction === undefined ? grouped : `${grouped}.${fraction}`
}
