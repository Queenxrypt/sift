import { groupDigits, parseAmount } from '../../../shared/decimal.ts'
import type { Evidence, Finding, FindingCategory } from '../../../shared/patterns.ts'
import { accountEvidence, day, operationEvidence, supplyOf } from './input.ts'
import { amount, big, found, knownShare, none, notChecked, number, type Rule, times } from './rule.ts'
import { partialHolders } from './holders.ts'
import { unreadTrades } from './trading.ts'

const HOLDER_RANKS = 50
const TRADER_RANKS = 10
const MIN_FINDINGS = 3
/** A thousandth of supply. Rank alone can include very small balances. */
const MIN_HOLDING = 1_000n

/** Large holders that are also among the most active traders. */
export const holdersWhoTrade: Rule = {
  id: 'holders-who-trade',
  needsSupply: true,
  category: 'cross',
  title: 'Large holders that also trade actively',
  run(input) {
    if (!input.holders || !input.trading) return notChecked('Needs both the holder scan and the trading scan.')
    const rows = input.trading.pairs.flatMap((pair) => pair.trades)
    const counts = new Map<string, { trades: number; volume: bigint; largest: (typeof rows)[number] }>()
    for (const row of rows) {
      for (const account of new Set([row.seller, row.buyer])) {
        if (!account) continue
        const entry = counts.get(account) ?? { trades: 0, volume: 0n, largest: row }
        entry.trades++
        entry.volume += row.amount
        if (row.amount > entry.largest.amount) entry.largest = row
        counts.set(account, entry)
      }
    }
    const top = (order: (a: { trades: number; volume: bigint }, b: { trades: number; volume: bigint }) => number) =>
      [...counts].sort((a, b) => order(a[1], b[1]) || (a[0] < b[0] ? -1 : 1)).slice(0, TRADER_RANKS).map(([account]) => account)
    const active = new Set([...top((a, b) => b.trades - a.trades), ...top((a, b) => big(a.volume, b.volume))])
    const both = input.holders.data.holders.slice(0, HOLDER_RANKS).flatMap((holder, index) => (active.has(holder.account) && parseAmount(holder.balance) * MIN_HOLDING >= supplyOf(input) ? [{ holder, rank: index + 1, ...counts.get(holder.account)! }] : []))
    const complete = input.holders.complete && input.trading.complete
    const allTrades = input.trading.complete && input.trading.pairs.every((pair) => pair.tradesComplete)
    if (both.length === 0) {
      const unread = unreadTrades(input.trading.pairs)
      if (complete && unread) return notChecked(`No match in the trades read, but ${unread}.`)
      return complete ? none('None of the 50 largest accounts with at least 0.1% of supply is among the ten most active traders, by trades or volume.') : notChecked('A scan did not finish.')
    }
    return found({
      observed: `${times(both.length, 'account')} ${both.length === 1 ? 'is' : 'are'} among both the 50 largest holders and the ten most active traders, by trades or volume.`,
      interpretation: 'These accounts can affect both available supply and market activity. Market makers need stock to trade, so an overlap is often expected.',
      items: both.map(({ holder, rank, trades, volume, largest }) => ({
        accounts: [holder.account],
        text: `Holder ${rank}`,
        measurements: [
          { label: 'Balance', value: groupDigits(holder.balance) },
          { label: 'Share of supply', value: knownShare(holder.shareOfSupply) },
          { label: 'Trades read', value: number(trades) },
          { label: 'Volume read', value: amount(volume) },
        ],
        evidence: [accountEvidence(holder.account), operationEvidence(largest.operation, 'Its largest trade')],
      })),
      period: `Balances as read by ${day(input.holders.readAt)}, with trades from ${day(rows.reduce((min, row) => (row.at < min ? row.at : min), rows[0]!.at))}.`,
      method: 'Compare the 50 largest accounts with the ten most active by number of trades and the ten most active by volume. Holders need at least 0.1% of supply.',
      thresholdReason: 'Fifty and ten match the rankings elsewhere in this report, so each match can be checked. The 0.1% minimum leaves out high ranks with very small balances.',
      strength: input.holders.complete && allTrades ? 'strong' : 'limited',
      strengthReason: !input.holders.complete
        ? 'Balances were read directly, but other large holders may be missing.'
        : allTrades
          ? 'Every trustline, and every trade kept for the pairs examined, was read.'
          : 'Balances are exact, but activity is ranked on the trades read, which are up to 1,000 of the latest in each pair.',
      limitations: [
        ...(input.holders.complete ? [] : [partialHolders]),
        ...(input.trading.complete ? [] : ['The trading scan did not finish, so other active traders may be missing.']),
        'Only the 20 busiest pairs are examined.', 'Accounts that traded earlier, but not recently, can be missed.'],
      related: ['top-holders', 'trading-concentration'],
    })
  },
}

/** Transfer and account rules read the same histories, so they count as one source. */
const sourceOf = (category: FindingCategory) => (category === 'accounts' ? 'transfers' : category)

/** Accounts named by several other findings, with the trail that names them. */
export const recurringAccounts: Rule = {
  id: 'recurring-accounts',
  category: 'cross',
  title: 'Accounts that appear in several findings',
  run(input, earlier: Finding[]) {
    const seen = new Map<string, { findings: Finding[]; evidence: Evidence[] }>()
    for (const finding of earlier) {
      for (const item of finding.items) {
        for (const account of item.accounts) {
          if (account === input.asset.issuer || !account.startsWith('G')) continue
          const entry = seen.get(account) ?? { findings: [], evidence: [] }
          if (!entry.findings.includes(finding)) {
            entry.findings.push(finding)
            const proof = item.evidence.find((one) => one.kind === 'operation') ?? item.evidence[0]
            if (proof) entry.evidence.push({ ...proof, label: finding.title })
          }
          seen.set(account, entry)
        }
      }
    }
    const recurring = [...seen]
      .filter(([, entry]) => entry.findings.length >= MIN_FINDINGS && new Set(entry.findings.map((one) => sourceOf(one.category))).size >= 2)
      .sort((a, b) => b[1].findings.length - a[1].findings.length || (a[0] < b[0] ? -1 : 1))
    if (recurring.length === 0) return none('No account appeared in three or more findings from at least two sources.')
    const roles = new Map(input.accounts.map((entry) => [entry.account, entry.roles]))
    const balances = new Map(input.holders?.data.holders.map((holder) => [holder.account, holder.balance]))
    const used = [...new Set(recurring.flatMap(([, entry]) => entry.findings))]
    return found({
      observed: `${times(recurring.length, 'account')} appeared in three or more findings, from at least two separate sources.`,
      interpretation: 'These accounts are the best starting points for a closer look, because separate records lead to them. Large, busy services appear often for ordinary reasons.',
      items: recurring.map(([account, entry]) => ({
        accounts: [account],
        text: roles.get(account)?.join(', ') ?? 'Named by the findings below',
        measurements: [
          { label: 'Findings', value: String(entry.findings.length) },
          ...(parseAmount(balances.get(account) ?? '0') > 0n ? [{ label: 'Balance', value: groupDigits(balances.get(account)!) }] : []),
        ],
        evidence: entry.evidence,
      })),
      period: 'The periods of the findings listed.',
      method: 'Count the findings that name each account among their listed items. Triggers at three or more, from at least two of these sources: holder balances, trades, and account histories. A match between holders and trades counts as its own source. The issuer and contracts are left out.',
      thresholdReason: 'Findings from one source often share records. Requiring two means that different records point to the same account.',
      strength: used.some((one) => one.strength === 'limited') ? 'limited' : used.some((one) => one.strength === 'moderate') ? 'moderate' : 'strong',
      strengthReason: 'As strong as the weakest finding it draws on.',
      limitations: ['A count of findings is not a risk score. Accounts examined more closely have more chances to appear.'],
      related: used.map((one) => one.id),
    })
  },
}
