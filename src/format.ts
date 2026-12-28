import { groupDigits } from '../shared/decimal.ts'

export function shareLabel(share: string | null, amount: string | null) {
  if (share === null) return 'n/a'
  return share === '0.00' && /[1-9]/.test(amount ?? '') ? '<0.01%' : `${share}%`
}

export const count = (value: number) => groupDigits(String(value))

export const plural = (value: number, noun: string) => `${count(value)} ${noun}${value === 1 ? '' : 's'}`

export function duration(seconds: number) {
  if (seconds < 90) return `${seconds} second${seconds === 1 ? '' : 's'}`
  if (seconds < 90 * 60) return `${Math.round(seconds / 60)} minutes`
  return `${Number((seconds / 3600).toFixed(1))} hours`
}

/** "27 December 2026", whatever the reader's own settings. */
export const longDate = (iso: string) =>
  new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
