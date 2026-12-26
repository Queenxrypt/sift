import { groupDigits } from '../shared/decimal.ts'

export function shareLabel(share: string | null, amount: string | null) {
  if (share === null) return 'n/a'
  return share === '0.00' && /[1-9]/.test(amount ?? '') ? '<0.01%' : `${share}%`
}

export const count = (value: number) => groupDigits(String(value))

export const plural = (value: number, noun: string) => `${count(value)} ${noun}${value === 1 ? '' : 's'}`

export function duration(seconds: number) {
  return seconds < 90 ? `${seconds} seconds` : `${Math.round(seconds / 60)} minutes`
}
