import { parseAmount } from '../../../shared/decimal.ts'
import type { Evidence, FindingItem } from '../../../shared/patterns.ts'
import { type AccountEvidence, accountEvidence, addsUp, coversRecent, day, minute, operationEvidence, type PatternInput, RECENT_DAYS, recentStart, supplyOf } from './input.ts'
import { amount, big, found, none, notChecked, number, type Outcome, type Rule, share, signed, times } from './rule.ts'

const HOUR = 3_600_000
const REPEATS = 5
const INTERACTIONS = 10
const PARTIES = 50
/** Parts of supply, as one in this many. */
const ONE_PERCENT = 100n
const TENTH_PERCENT = 1_000n
const HUNDREDTH_PERCENT = 10_000n
const SHARED_BY = 3

type Row = AccountEvidence['activity']['transfers'][number]

/** A transfer to or from one named account or contract, rather than a trade. */
const isDirect = (row: Row): row is Row & { counterparty: string } =>
  row.counterparty !== null && row.kind !== 'trade' && row.kind !== 'conversion'

const reaches = (value: bigint, supply: bigint, oneIn: bigint) => supply > 0n && value * oneIn >= supply
const short = (account: string) => `${account.slice(0, 4)}…${account.slice(-4)}`

const NO_ACCOUNTS = 'No account histories could be read.'

/** Shared wording for rules that use the account histories. */
function scope(input: PatternInput) {
  const partial = input.accounts.filter((entry) => !entry.activity.reachedStart).length
  // Reaching the start of Horizon's history covers a whole life only if the
  // account's creation is in it.
  const older = input.accounts.filter((entry) => entry.activity.reachedStart && !entry.investigation.creation).length
  const start = input.accounts.find((entry) => entry.investigation.historyStart)?.investigation.historyStart
  const limit = `Horizon’s history starts on ${start ?? 'a date it did not return'}`
  const unread = [
    ...(partial > 0 ? [`${times(partial, 'account')} ${partial === 1 ? 'has' : 'have'} older activity that was not read`] : []),
    ...(input.accountsFailed > 0 ? [`${times(input.accountsFailed, 'account')} could not be read`] : []),
  ]
  const dates = input.accounts.flatMap((entry) => (entry.activity.from ? [entry.activity.from, entry.activity.to!] : [])).sort()
  return {
    /** How far figures that older records can only raise are supported. */
    support:
      unread.length > 0
        ? { strength: 'moderate' as const, strengthReason: 'These records were read directly. Older ones may add more.' }
        : older > 0
          ? { strength: 'moderate' as const, strengthReason: `Everything Horizon keeps for these accounts was read. ${limit}, and ${times(older, 'account')} may be older.` }
          : { strength: 'strong' as const, strengthReason: 'Every account examined was read from its creation.' },
    /** A negative result, which is definite only for records that were read. */
    nothing: (detail: string): Outcome =>
      unread.length > 0
        ? notChecked(`Nothing found in the records read, but ${unread.join(' and ')}.`)
        : none(older > 0 ? `${detail} ${limit}, so earlier activity is not covered.` : detail),
    period: dates.length > 0 ? `${day(dates[0]!)} to ${day(dates.at(-1)!)}. Each account covers its own latest activity.` : 'No activity.',
    limitations: [
      `Covers ${times(input.accounts.length, 'account')} chosen from the largest holders, most active traders, the issuer and their shared contacts. Horizon has no reliable list of every transfer of an asset.`,
      ...(partial > 0 ? [`${times(partial, 'account')} had older activity that was not read.`] : []),
      ...(older > 0 ? [`${limit}. ${times(older, 'account')} had no creation record in it, so earlier activity may exist that Horizon no longer keeps.`] : []),
      ...(input.accountsFailed > 0 ? [`${times(input.accountsFailed, 'account')} could not be read.`] : []),
    ],
  }
}

/** Each direct transfer once, although both of its accounts may have been read. */
function uniqueTransfers(input: PatternInput) {
  const seen = new Map<string, Row & { from: string; to: string }>()
  for (const { account, activity } of input.accounts) {
    for (const row of activity.transfers) {
      if (!isDirect(row)) continue
      const [from, to] = row.direction === 'in' ? [row.counterparty, account] : [account, row.counterparty]
      const key = `${row.operation} ${from} ${to} ${row.amount}`
      if (!seen.has(key)) seen.set(key, { ...row, from, to })
    }
  }
  return [...seen.values()]
}

export const largeTransfers: Rule = {
  id: 'large-transfers',
  needsSupply: true,
  category: 'transfers',
  title: 'Transfers of at least 1% of supply',
  run(input) {
    if (input.accounts.length === 0) return notChecked(NO_ACCOUNTS)
    const { support, nothing, period, limitations } = scope(input)
    const supply = supplyOf(input)
    const large = uniqueTransfers(input).filter((row) => reaches(row.amount, supply, ONE_PERCENT))
    if (large.length === 0) return nothing('No single transfer in the histories read reached 1% of supply.')
    large.sort((a, b) => big(a.amount, b.amount) || (a.operation < b.operation ? -1 : 1))
    const { issuer } = input.asset
    return found({
      observed: `${times(large.length, 'transfer')} moved at least 1% of today’s supply each.`,
      interpretation: 'Movements this large can shift where supply sits. Issuance, redemption, custody moves and exchange transfers are common reasons.',
      items: large.map((row) => ({
        accounts: [row.from, row.to],
        text: `${minute(row.at)}. ${row.from === issuer ? 'Issued: new supply sent by the issuer' : row.to === issuer ? 'Redeemed: returned to the issuer, which removes it from supply' : 'The first account sent to the second'}`,
        measurements: [
          { label: 'Amount', value: amount(row.amount) },
          { label: 'Compared with supply today', value: share(row.amount, supply) },
        ],
        evidence: [operationEvidence(row.operation, 'Transfer')],
      })),
      period,
      method: 'Compare each direct transfer with today’s total supply. Triggers at 1% or more. Trades and conversions are left out.',
      thresholdReason: 'At 1%, a hundred such transfers would move the whole supply.',
      ...support,
      limitations: [...limitations, 'Supply may have been different when a transfer took place.'],
    })
  },
}

export const repeatedTransfers: Rule = {
  id: 'repeated-transfers',
  category: 'transfers',
  title: 'The same amount sent repeatedly between two accounts',
  run(input) {
    if (input.accounts.length === 0) return notChecked(NO_ACCOUNTS)
    const { support, nothing, period, limitations } = scope(input)
    const groups = Map.groupBy(uniqueTransfers(input), (row) => `${row.from} ${row.to} ${row.amount}`)
    const repeated = [...groups.values()].filter((rows) => rows.length >= REPEATS)
    if (repeated.length === 0) return nothing('No amount was sent five or more times between the same two accounts in the histories read.')
    repeated.sort((a, b) => big(a[0]!.amount * BigInt(a.length), b[0]!.amount * BigInt(b.length)) || b.length - a.length)
    return found({
      observed: `${times(repeated.length, 'set')} of identical transfers repeated five or more times.`,
      interpretation: 'Exact repetition usually means an automatic or scheduled process, such as payouts, subscriptions or rewards.',
      items: repeated.map((rows) => {
        const ordered = rows.toSorted((a, b) => (a.at < b.at ? 1 : -1))
        return {
          accounts: [ordered[0]!.from, ordered[0]!.to],
          text: `The first account sent to the second, ${day(ordered.at(-1)!.at)} to ${day(ordered[0]!.at)}`,
          measurements: [
            { label: 'Amount each time', value: amount(ordered[0]!.amount) },
            { label: 'Times sent', value: number(rows.length) },
            { label: 'Total', value: amount(ordered[0]!.amount * BigInt(rows.length)) },
          ],
          evidence: [operationEvidence(ordered[0]!.operation, 'Latest'), operationEvidence(ordered.at(-1)!.operation, 'Earliest read')],
        }
      }),
      period,
      method: 'Group direct transfers by sender, recipient and exact amount. Triggers at five or more. Largest total first.',
      thresholdReason: 'Amounts have seven decimal places, so five exact matches are unlikely to be chance except for round numbers.',
      ...support,
      limitations,
    })
  },
}

interface PassThrough {
  received: Row & { counterparty: string }
  sent: (Row & { counterparty: string })[]
  forwarded: bigint
}

/** Matches receipts with what left within an hour. Each unit sent is used once. */
export function findPassThroughs(rows: Row[], least: bigint): PassThrough[] {
  const direct = rows.filter(isDirect).toReversed()
  const left = new Map(direct.filter((row) => row.direction === 'out').map((row) => [row, row.amount]))
  const matches: PassThrough[] = []
  direct.forEach((received, index) => {
    if (received.direction !== 'in' || received.amount < least) return
    const until = Date.parse(received.at) + HOUR
    const used: [Row & { counterparty: string }, bigint][] = []
    let forwarded = 0n
    for (const row of direct.slice(index + 1)) {
      if (Date.parse(row.at) > until || forwarded >= received.amount) break
      const available = left.get(row) ?? 0n
      if (row.operation === received.operation || available === 0n) continue
      const part = available < received.amount - forwarded ? available : received.amount - forwarded
      used.push([row, part])
      forwarded += part
    }
    if (forwarded * 100n < received.amount * 90n) return
    for (const [row, part] of used) left.set(row, left.get(row)! - part)
    matches.push({ received, sent: used.map(([row]) => row), forwarded })
  })
  return matches
}

export const rapidMovement: Rule = {
  id: 'rapid-movement',
  needsSupply: true,
  category: 'transfers',
  title: 'Funds passed on within an hour',
  run(input) {
    if (input.accounts.length === 0) return notChecked(NO_ACCOUNTS)
    const { support, nothing, period, limitations } = scope(input)
    const supply = supplyOf(input)
    const least = supply / HUNDREDTH_PERCENT || 1n
    const accounts = input.accounts
      // What reaches the issuer leaves supply, so it cannot be passed on.
      .filter((entry) => entry.account !== input.asset.issuer)
      .map((entry) => ({ entry, matches: findPassThroughs(entry.activity.transfers, least) }))
      .filter(({ matches }) => matches.length > 0)
      .map((item) => ({ ...item, total: item.matches.reduce((sum, match) => sum + match.forwarded, 0n) }))
      .sort((a, b) => big(a.total, b.total))
    if (accounts.length === 0) return nothing('No account examined received 0.01% of supply or more and sent 90% of it on within an hour.')
    return found({
      observed: `${times(accounts.length, 'account')} received ${input.asset.code} and sent at least 90% of the amount on within an hour.`,
      interpretation: 'These accounts act as a step on a route more than as a place to hold. Exchange deposits, payment processors and bridges work this way.',
      items: accounts.map(({ entry, matches, total }) => {
        const largest = matches.toSorted((a, b) => big(a.received.amount, b.received.amount))[0]!
        const last = largest.sent.at(-1)!
        const minutes = Math.round((Date.parse(last.at) - Date.parse(largest.received.at)) / 60_000)
        return {
          accounts: [entry.account, largest.received.counterparty, largest.sent[0]!.counterparty],
          text: 'The first account passed funds on. In its largest case they came from the second and went to the third',
          measurements: [
            { label: 'Times', value: number(matches.length) },
            { label: 'Total passed on', value: amount(total) },
            { label: 'Largest received', value: amount(largest.received.amount) },
            { label: 'Largest passed on after', value: minutes < 1 ? 'under a minute' : times(minutes, 'minute') },
          ],
          evidence: [
            operationEvidence(largest.received.operation, 'Received'),
            ...largest.sent.slice(0, 3).map((row) => operationEvidence(row.operation, 'Sent on')),
          ],
        }
      }),
      period,
      method: 'For each receipt of at least 0.01% of supply, add what the account sent in the next hour. Each unit sent is matched once. Triggers at 90% or more.',
      thresholdReason: 'Ninety percent allows for fees and small remainders. One hour separates passing on from ordinary spending. The minimum leaves out trivial amounts.',
      ...support,
      limitations: [...limitations, 'Units of an asset are interchangeable, so this matches amounts and timing, not particular tokens.'],
    })
  },
}

export const repeatedInteractions: Rule = {
  id: 'repeated-interactions',
  category: 'transfers',
  title: 'Accounts that transfer to each other often',
  run(input) {
    if (input.accounts.length === 0) return notChecked(NO_ACCOUNTS)
    const { support, nothing, period, limitations } = scope(input)
    const groups = Map.groupBy(uniqueTransfers(input), (row) => [row.from, row.to].sort().join(' '))
    const frequent = [...groups].filter(([, rows]) => rows.length >= INTERACTIONS)
    if (frequent.length === 0) return nothing('No two accounts had ten or more direct transfers in the histories read.')
    frequent.sort(([a, x], [b, y]) => y.length - x.length || (a < b ? -1 : 1))
    return found({
      observed: `${times(frequent.length, 'pair')} of accounts had ten or more direct transfers of ${input.asset.code}.`,
      interpretation: 'A lasting relationship exists between these addresses. It may be a customer and a service, or two parts of one service. The records do not say which.',
      items: frequent.map(([key, rows]) => {
        const [first, second] = key.split(' ') as [string, string]
        const ordered = rows.toSorted((a, b) => (a.at < b.at ? 1 : -1))
        const sum = (from: string) => rows.reduce((total, row) => (row.from === from ? total + row.amount : total), 0n)
        const sent = rows.filter((row) => row.from === first).length
        return {
          accounts: [first, second],
          text: `${sent > 0 && sent < rows.length ? 'Transfers in both directions' : 'Transfers in one direction'}, ${day(ordered.at(-1)!.at)} to ${day(ordered[0]!.at)}`,
          measurements: [
            { label: 'First to second', value: `${amount(sum(first))} in ${times(sent, 'transfer')}` },
            { label: 'Second to first', value: `${amount(sum(second))} in ${times(rows.length - sent, 'transfer')}` },
          ],
          evidence: [operationEvidence(ordered[0]!.operation, 'Latest'), operationEvidence(ordered.at(-1)!.operation, 'Earliest read')],
        }
      }),
      period,
      method: 'Count direct transfers of the asset between each two addresses. Triggers at ten or more. Trades are left out, as the network matches those.',
      thresholdReason: 'Ten is double the level for identical transfers, because here the amounts may differ.',
      ...support,
      limitations,
    })
  },
}

export const largeFlows: Rule = {
  id: 'large-flows',
  needsSupply: true,
  category: 'transfers',
  title: 'Large inflows or outflows in the last 30 days',
  run(input) {
    if (input.accounts.length === 0) return notChecked(NO_ACCOUNTS)
    const { limitations } = scope(input)
    const supply = supplyOf(input)
    const start = recentStart(input)
    const rows = input.accounts.map((entry) => {
      const recent = entry.activity.transfers.filter((row) => row.at >= start)
      const sum = (direction: string) => recent.reduce((total, row) => (row.direction === direction ? total + row.amount : total), 0n)
      return { entry, recent, received: sum('in'), sent: sum('out'), covered: coversRecent(entry, start) }
    })
    const large = rows.filter((row) => reaches(row.received, supply, ONE_PERCENT) || reaches(row.sent, supply, ONE_PERCENT))
    const uncovered = rows.filter((row) => !row.covered).length
    if (large.length === 0) {
      const missing = uncovered + input.accountsFailed
      return missing === 0 ? none('No account examined received or sent 1% of supply in 30 days.') : notChecked(`None found, but ${times(missing, 'account')} could not be read back 30 days.`)
    }
    large.sort((a, b) => big(a.received + a.sent, b.received + b.sent))
    const covered = large.every((row) => row.covered)
    return found({
      observed: `${times(large.length, 'account')} received or sent at least 1% of supply within 30 days.`,
      interpretation: 'These accounts handled a material share of supply recently, so changes in their behaviour matter most. For the issuer, sent means issued and received means redeemed.',
      items: large.map(({ entry, recent, received, sent, covered: full }) => {
        const biggest = recent.toSorted((a, b) => big(a.amount, b.amount) || (a.operation < b.operation ? -1 : 1))[0]!
        return {
          accounts: [entry.account],
          text: `${entry.roles.join(', ')}${full ? '' : `. Read back only to ${day(entry.activity.from!)}, so these are minimums`}`,
          measurements: [
            { label: 'Received', value: `${amount(received)}, ${share(received, supply)}` },
            { label: 'Sent', value: `${amount(sent)}, ${share(sent, supply)}` },
            { label: 'Net', value: signed(received - sent) },
          ],
          evidence: [operationEvidence(biggest.operation, 'Largest movement'), accountEvidence(entry.account)],
        }
      }),
      period: `Last ${RECENT_DAYS} days, from ${day(start)}.`,
      method: 'Add everything each account received and sent, including trades and pools. Triggers when either reaches 1% of supply.',
      thresholdReason: 'The same 1% used for a single transfer, so an account cannot pass unnoticed by splitting one.',
      strength: covered ? 'strong' : 'moderate',
      strengthReason: covered ? 'All activity of these accounts in the period was read.' : 'Older activity in the period could only raise these totals.',
      limitations: [...limitations, 'The same funds count again each time they move, so totals can exceed what an account ever held.'],
    })
  },
}

export const manyCounterparties: Rule = {
  id: 'many-counterparties',
  category: 'accounts',
  title: 'Accounts that deal with many others',
  run(input) {
    if (input.accounts.length === 0) return notChecked(NO_ACCOUNTS)
    const { support, nothing, period, limitations } = scope(input)
    const wide = input.accounts.flatMap((entry) => {
      const rows = entry.activity.transfers.filter(isDirect)
      const from = new Set(rows.filter((row) => row.direction === 'in').map((row) => row.counterparty))
      const to = new Set(rows.filter((row) => row.direction === 'out').map((row) => row.counterparty))
      const all = new Set([...from, ...to])
      return all.size >= PARTIES ? [{ entry, rows, from, to, all }] : []
    })
    if (wide.length === 0) return nothing('No account examined had direct transfers with 50 or more others.')
    wide.sort((a, b) => b.all.size - a.all.size)
    return found({
      observed: `${times(wide.length, 'account')} had direct transfers of ${input.asset.code} with 50 or more other addresses.`,
      interpretation: 'These are hubs, through which many others are linked. Exchanges, issuers, payment services and distributors look like this.',
      items: wide.map(({ entry, rows, from, to, all }) => ({
        accounts: [entry.account],
        text: `${entry.roles.join(', ')}. Read from ${day(entry.activity.from!)}`,
        measurements: [
          { label: 'Other addresses', value: String(all.size) },
          { label: 'Addresses it received from', value: String(from.size) },
          { label: 'Addresses it sent to', value: String(to.size) },
          { label: 'Transfers', value: number(rows.length) },
        ],
        evidence: [operationEvidence(rows[0]!.operation, 'Latest transfer'), accountEvidence(entry.account)],
      })),
      period,
      method: 'Count the different addresses each account sent the asset to or received it from directly. Triggers at 50 or more.',
      thresholdReason: 'Fifty separate counterparties is more than personal use normally needs. It marks a service, not wrongdoing.',
      ...support,
      limitations,
    })
  },
}

export const balanceChanges: Rule = {
  id: 'balance-changes',
  needsSupply: true,
  category: 'accounts',
  title: 'Balances that at least doubled or halved in 30 days',
  run(input) {
    if (input.accounts.length === 0) return notChecked(NO_ACCOUNTS)
    const { limitations } = scope(input)
    const supply = supplyOf(input)
    const start = recentStart(input)
    const tested = input.accounts.filter((entry) => entry.account !== input.asset.issuer && entry.investigation.profile && coversRecent(entry, start))
    if (tested.length === 0) return notChecked('No account examined could be read back 30 days.')
    const unexplained = new Set(tested.filter((entry) => addsUp(entry) === false))
    const changed = tested.flatMap((entry) => {
      const now = parseAmount(entry.investigation.profile!.assetBalance?.balance ?? '0')
      const change = entry.activity.netSince(start)
      const before = now - change
      const size = change < 0n ? -change : change
      const jumped = now >= before * 2n || now * 2n <= before
      return before >= 0n && reaches(size, supply, TENTH_PERCENT) && jumped ? [{ entry, now, before, change, size }] : []
    })
    if (changed.length === 0) {
      const detail = `None of ${times(tested.length, 'account')} doubled or halved with a change of 0.1% of supply or more.`
      const missing = input.accountsFailed + input.accounts.filter((entry) => entry.account !== input.asset.issuer && !coversRecent(entry, start)).length
      const gaps = [
        ...(missing > 0 ? [`Another ${times(missing, 'account')} could not be read back 30 days.`] : []),
        ...(unexplained.size > 0 ? [`The movements read for ${times(unexplained.size, 'account')} do not add up to ${unexplained.size === 1 ? 'its' : 'their'} balance, so a change could be missed.`] : []),
      ]
      return gaps.length === 0 ? none(detail) : notChecked([detail, ...gaps].join(' '))
    }
    const doubtful = changed.filter(({ entry }) => unexplained.has(entry)).length
    changed.sort((a, b) => big(a.size, b.size))
    return found({
      observed: `${times(changed.length, 'account')} at least doubled or halved ${changed.length === 1 ? 'its' : 'their'} ${input.asset.code} balance, by 0.1% of supply or more.`,
      interpretation: 'A large holder building up or winding down can change concentration. New custody arrangements and treasury moves also cause this.',
      items: changed.map(({ entry, now, before, change }) => {
        const biggest = entry.activity.transfers
          .filter((row) => row.at >= start && row.direction === (change > 0n ? 'in' : 'out'))
          .toSorted((a, b) => big(a.amount, b.amount) || (a.operation < b.operation ? -1 : 1))[0]!
        return {
          accounts: [entry.account],
          text: `${entry.roles.join(', ')}. ${before === 0n ? 'Started from zero' : change > 0n ? 'Increased' : 'Decreased'}${unexplained.has(entry) ? '. Its movements do not add up to its balance, so this change is approximate' : ''}`,
          measurements: [
            { label: `On ${day(start)}`, value: amount(before) },
            { label: 'Now', value: amount(now) },
            { label: 'Change', value: `${signed(change)}, ${share(change < 0n ? -change : change, supply)} of supply` },
          ],
          evidence: [operationEvidence(biggest.operation, 'Largest movement'), accountEvidence(entry.account)],
        }
      }),
      period: `Last ${RECENT_DAYS} days, from ${day(start)}.`,
      method: 'Rebuild the earlier balance from the current one and every movement since. Triggers when it doubled or halved and the change is at least 0.1% of supply.',
      thresholdReason: 'Doubling or halving is a change of position, not routine use. The 0.1% minimum leaves out small accounts.',
      strength: doubtful > 0 ? 'limited' : 'strong',
      strengthReason: doubtful > 0
        ? `The movements read for ${times(doubtful, 'account')} do not add up to ${doubtful === 1 ? 'its' : 'their'} current balance, so some may be missing.`
        : 'Every movement of these accounts in the period was read.',
      limitations: [
        ...limitations,
        ...(unexplained.size > doubtful ? [`The movements read for ${times(unexplained.size - doubtful, 'other account')} do not add up to ${unexplained.size - doubtful === 1 ? 'its' : 'their'} balance, so a change there could be missed.`] : []),
      ],
    })
  },
}

export const trustlineChanges: Rule = {
  id: 'trustline-changes',
  category: 'accounts',
  title: 'Trustline and authorization changes',
  run(input) {
    if (input.accounts.length === 0) return notChecked(NO_ACCOUNTS)
    const { support, nothing, period, limitations } = scope(input)
    const supply = supplyOf(input)
    const start = recentStart(input)
    const items: FindingItem[] = []
    for (const { account, activity, investigation } of input.accounts) {
      const lines = activity.assetChanges.filter((change) => change.type === 'change_trust' && change.holder === account)
      const balance = parseAmount(investigation.profile?.assetBalance?.balance ?? '0')
      // A new line and a new limit are the same operation, so its effect decides.
      const first = lines.at(-1)
      if (first?.created && activity.reachedStart && first.at >= start && reaches(balance, supply, TENTH_PERCENT)) {
        items.push({
          accounts: [account],
          text: `${investigation.creation ? 'First trustline' : 'Trustline'} opened ${minute(first.at)}, and already a large holder`,
          measurements: [
            { label: 'Balance now', value: amount(balance) },
            { label: 'Share of supply', value: share(balance, supply) },
          ],
          evidence: [operationEvidence(first.operation, 'Trustline opened')],
        })
      }
      const removed = lines.filter((change) => change.removed)
      if (removed.length >= 2) {
        items.push({
          accounts: [account],
          text: 'Closed its trustline more than once',
          measurements: [{ label: 'Times closed', value: number(removed.length) }],
          evidence: removed.slice(0, 3).map((change) => operationEvidence(change.operation, `Closed ${day(change.at)}`)),
        })
      }
    }
    const issuer = input.accounts.find((entry) => entry.account === input.asset.issuer)
    const labels: Record<string, string> = { clawback: 'Issuer clawed back balances', allow_trust: 'Issuer changed holders’ authorization', set_trust_line_flags: 'Issuer changed holders’ authorization' }
    const controls = Map.groupBy(
      (issuer?.activity.assetChanges ?? []).filter((change) => labels[change.type]),
      (change) => labels[change.type]!,
    )
    for (const [text, changes] of controls) {
      items.push({
        accounts: [input.asset.issuer],
        text,
        measurements: [
          { label: 'Operations', value: number(changes.length) },
          { label: 'Accounts affected', value: String(new Set(changes.map((change) => change.holder)).size) },
        ],
        evidence: changes.slice(0, 3).map((change) => operationEvidence(change.operation, `${day(change.at)}, ${short(change.holder)}`)),
      })
    }
    const noSupply = input.supply.denominator === null ? ['Supply figures were missing or incomplete, so new large holders could not be recognised.'] : []
    if (items.length === 0 && noSupply[0]) return notChecked(noSupply[0])
    if (items.length === 0) return nothing('No new large holder, repeated closing, clawback or authorization change was found.')
    return found({
      observed: `${times(items.length, 'notable change')} to who can hold ${input.asset.code} or how.`,
      interpretation: 'These show who has just become able to hold the asset, or where the issuer used its controls. Regulated assets approve holders as routine.',
      items,
      period,
      method: 'Reports a trustline opened within 30 days, with none earlier in the records, that now holds at least 0.1% of supply, a trustline closed twice or more, and any clawback or authorization change by the issuer.',
      thresholdReason: 'Issuer controls are always reported because they override holders. The other levels leave out routine wallet housekeeping.',
      ...support,
      limitations: [...limitations, ...noSupply],
    })
  },
}

export const accountLinks: Rule = {
  id: 'account-links',
  category: 'accounts',
  title: 'Links between the accounts examined',
  run(input) {
    if (input.accounts.length < 2) return notChecked('Needs at least two account histories.')
    const { support, nothing, period, limitations } = scope(input)
    const { issuer } = input.asset
    const roles = new Map(input.accounts.map((entry) => [entry.account, entry.roles.join(', ')]))
    const transfers = uniqueTransfers(input)
    const items: FindingItem[] = []

    const between = Map.groupBy(
      transfers.filter((row) => roles.has(row.from) && roles.has(row.to) && row.from !== issuer && row.to !== issuer),
      (row) => [row.from, row.to].sort().join(' '),
    )
    for (const [key, rows] of [...between].sort(([, a], [, b]) => b.length - a.length).slice(0, 5)) {
      const pair = key.split(' ')
      items.push({
        accounts: pair,
        text: `Direct transfers. ${pair.map((account) => roles.get(account)).join(' and ')}`,
        measurements: [
          { label: 'Transfers', value: number(rows.length) },
          { label: 'Total', value: amount(rows.reduce((sum, row) => sum + row.amount, 0n)) },
        ],
        evidence: rows.slice(0, 2).map((row) => operationEvidence(row.operation, day(row.at))),
      })
    }

    for (const { address, links } of sharedContacts(input).slice(0, 5)) {
      items.push({
        accounts: [address, ...links.map((link) => link.account)].slice(0, 5),
        text: `The first ${address.startsWith('C') ? 'address, a smart contract,' : 'account'} dealt directly with ${times(links.length, 'account')} examined`,
        measurements: [{ label: 'Total moved', value: amount(links.reduce((sum, link) => sum + link.total, 0n)) }],
        evidence: links.slice(0, 3).map((link) => operationEvidence(link.latest, `With ${short(link.account)}`)),
      })
    }

    const creators = Map.groupBy(
      input.accounts.filter((entry) => entry.investigation.creation),
      (entry) => entry.investigation.creation!.creator,
    )
    for (const [creator, created] of creators) {
      if (created.length < 2) continue
      items.push({
        accounts: [creator, ...created.map((entry) => entry.account)].slice(0, 5),
        text: `The first account created ${times(created.length, 'account')} examined. Wallets and exchanges create accounts for many unrelated users`,
        measurements: [{ label: 'Accounts created', value: String(created.length) }],
        evidence: created.slice(0, 3).map((entry): Evidence =>
          operationEvidence(entry.investigation.creation!.evidenceUrl.split('/').at(-1)!, `Created ${short(entry.account)}`)),
      })
    }

    if (items.length === 0) return nothing('No direct transfers, shared contacts or shared creators were found among them.')
    return found({
      observed: `${times(items.length, 'link')} on the ledger between the large holders and active traders examined.`,
      interpretation: 'Links show where to look next when following funds. They are transactions, and do not show who controls an account.',
      items,
      period,
      method: 'Reports direct transfers between two examined accounts, an address that dealt with three or more of them, and an account that created two or more. The issuer is left out, as every holder can deal with it.',
      thresholdReason: 'Any direct link is a fact worth following. Three shared dealings are needed because two can share a popular service by chance.',
      ...support,
      limitations,
    })
  },
}

/** Addresses outside the set that dealt directly with several accounts in it. */
export function sharedContacts(input: Pick<PatternInput, 'accounts' | 'asset'>, atLeast = SHARED_BY) {
  const contacts = new Map<string, Map<string, { total: bigint; latest: string }>>()
  const examined = new Set(input.accounts.map((entry) => entry.account))
  for (const { account, activity } of input.accounts) {
    if (account === input.asset.issuer) continue
    for (const row of activity.transfers) {
      if (!isDirect(row) || row.counterparty === input.asset.issuer || row.counterparty === account) continue
      const links = contacts.get(row.counterparty) ?? new Map<string, { total: bigint; latest: string }>()
      const link = links.get(account) ?? { total: 0n, latest: row.operation }
      link.total += row.amount
      links.set(account, link)
      contacts.set(row.counterparty, links)
    }
  }
  return [...contacts]
    .filter(([address, links]) => links.size >= atLeast && !examined.has(address))
    .map(([address, links]) => ({ address, links: [...links].map(([account, link]) => ({ account, ...link })) }))
    .sort((a, b) => b.links.length - a.links.length || (a.address < b.address ? -1 : 1))
}
