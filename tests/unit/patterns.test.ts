import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatAmount, parseAmount, percentOf } from '../../shared/decimal.ts'
import type { HolderAnalysis, HolderScan } from '../../shared/holders.ts'
import type { Supply } from '../../shared/report.ts'
import { HorizonError, type HorizonGet } from '../../server/horizon/client.ts'
import { createLimiter } from '../../server/horizon/limiter.ts'
import type { ActivityEvidence } from '../../server/services/account/activity.ts'
import { findPassThroughs } from '../../server/services/patterns/accounts.ts'
import { analysePatterns, RULES } from '../../server/services/patterns/engine.ts'
import type { AccountEvidence, PatternInput } from '../../server/services/patterns/input.ts'
import { createPatternJob } from '../../server/services/patterns/job.ts'
import { findSpikes } from '../../server/services/patterns/trading.ts'
import { createDealings } from '../../server/services/trading/dealings.ts'
import type { OrderBookEvidence, PairEvidence, TradeRow } from '../../server/services/trading/job.ts'

const ISSUER = 'GAJMPX5NBOG6TQFPQGRABJEEB2YE7RFRLUKJDZAZGAD5GFX4J7TADAZ6'
const asset = { code: 'TEST', issuer: ISSUER }
const NOW = new Date('2026-12-26T12:00:00Z')
const at = (day: string, minutes = 0) => new Date(Date.parse(`${day}T10:00:00Z`) + minutes * 60_000).toISOString()
const units = (value: number) => parseAmount(value.toFixed(7))

const supplyWith = (trustlines: number, other: Partial<Record<string, number>> = {}): Supply => {
  const rows = { trustlines_authorized: trustlines, claimable_balances: 0, liquidity_pools: 0, contracts: 0, ...other }
  return {
    components: Object.entries(rows).map(([key, value]) => ({
      key, label: key, amount: value!.toFixed(7), share: null, count: 1, countUnit: '', sourceField: '',
    })),
    total: Object.values(rows).reduce<number>((sum, value) => sum + value!, 0).toFixed(7),
    denominator: Object.values(rows).reduce<number>((sum, value) => sum + value!, 0).toFixed(7),
    calculation: '',
  }
}

/** Holder analysis for the given balances, out of a supply of 1,000 unless stated. */
function holdersOf(balances: [string, number][], { complete = true, supply = 1000, max = '100.00' } = {}): PatternInput['holders'] {
  const top = balances.slice(0, 10).reduce((sum, [, value]) => sum + value, 0)
  const data = {
    concentration: [{
      top: 10, accounts: Math.min(10, balances.length), amount: top.toFixed(7),
      shareOfSupply: percentOf(top.toFixed(7), supply.toFixed(7)), shareOfTrustlines: null, maxShareOfSupply: max,
    }],
    holders: balances.map(([account, value]) => ({
      account, balance: value.toFixed(7), shareOfSupply: percentOf(value.toFixed(7), supply.toFixed(7)),
      rankConfirmed: true, authorization: 'authorized', cannotSign: false, activeSigners: 1, homeDomain: null, evidenceUrl: '',
    })),
    pools: { found: 0, largest: [] },
  } as unknown as HolderAnalysis
  return { data, complete, readAt: NOW.toISOString() }
}

let next = 1
type Row = ActivityEvidence['transfers'][number]
const move = (direction: 'in' | 'out', other: string | null, value: number, when: string, extra: Partial<Row> = {}): Row => ({
  operation: String(next++), at: when, kind: 'payment', direction, amount: units(value), counterparty: other, transaction: null, evidenceUrl: '', ...extra,
})

interface AccountSpec {
  rows?: Row[]
  balance?: number
  from?: string
  reachedStart?: boolean
  changes?: ActivityEvidence['assetChanges']
  creator?: string
  /** Balance left unexplained by the movements read. Null when not checked. */
  opening?: string | null
}
function accountOf(account: string, spec: AccountSpec = {}): AccountEvidence {
  const transfers = (spec.rows ?? []).toSorted((a, b) => (a.at < b.at ? 1 : -1))
  return {
    account,
    roles: ['Holder'],
    investigation: {
      account,
      historyStart: '2025-11-18',
      profile: { assetBalance: { balance: (spec.balance ?? 0).toFixed(7) } },
      activity: { impliedOpeningBalance: spec.opening ?? null },
      creation: spec.creator ? { creator: spec.creator, evidenceUrl: 'x/operations/77' } : null,
    } as unknown as AccountEvidence['investigation'],
    activity: {
      from: spec.from ?? '2025-11-17T00:00:00Z',
      to: NOW.toISOString(),
      reachedStart: spec.reachedStart ?? true,
      operations: transfers.length,
      transfers,
      assetChanges: spec.changes ?? [],
      netSince: (iso) => transfers.reduce((sum, row) => (row.at < iso ? sum : row.direction === 'in' ? sum + row.amount : sum - row.amount), 0n),
    },
  }
}

const trade = (seller: string | null, buyer: string | null, value: number, when = at('2026-12-20')): TradeRow => ({
  operation: String(next++), at: when, amount: units(value), seller, buyer,
})
const pairOf = (trades: TradeRow[], extra: Partial<PairEvidence> = {}): PairEvidence => ({
  code: 'XLM', evidenceUrl: 'pair', trades, tradesComplete: true, days: new Map(), daysComplete: true, dayUrl: (day) => day, ...extra,
})

/** The order-book view of some pairs, as the trading scan would give it. */
const bookOf = (pairs: PairEvidence[], sampled: OrderBookEvidence['matches'][number]['sampled'] = ['book_path']): OrderBookEvidence => ({
  trades: pairs.reduce((sum, pair) => sum + pair.trades.filter((row) => row.seller && row.buyer).length, 0),
  pairs: pairs.length,
  pages: 0,
  unread: pairs.filter((pair) => !pair.tradesComplete).map(({ code }) => ({ code, from: at('2026-12-20') })),
  matches: pairs.flatMap((pair) => {
    const dealings = createDealings()
    for (const row of pair.trades) if (row.seller && row.buyer) dealings.add(row.seller, row.buyer, row.amount, row.operation, row.at)
    return dealings.matches().map((match) => ({ ...match, code: pair.code, complete: pair.tradesComplete, readFrom: at('2026-12-20'), sampled }))
  }),
})

const input = (parts: Partial<PatternInput> = {}): PatternInput => ({
  asset, now: NOW, supply: supplyWith(1000), holders: null, trading: null, accounts: [], accountsFailed: 0,
  orderBook: parts.trading ? bookOf(parts.trading.pairs) : null, ...parts,
})
const outcome = (id: string, parts: Partial<PatternInput>) => {
  const { findings, checks } = analysePatterns(input(parts))
  return { finding: findings.find((one) => one.id === id), check: checks.find((one) => one.id === id)! }
}

test('with no data, no rule claims to have found nothing by looking', () => {
  const { findings, checks } = analysePatterns(input())
  assert.equal(findings.length, 0)
  assert.equal(checks.length, RULES.length)
  // Supply locations and recurring accounts need no scan. Every other rule does.
  assert.deepEqual(checks.filter((one) => one.outcome === 'none').map((one) => one.id).sort(), ['other-locations', 'recurring-accounts'])
})

test('every finding states its method, limits, period and evidence, in neutral words', () => {
  const busy = Array.from({ length: 12 }, (_, i) => move('out', 'GB', 20, at('2026-12-10', i)))
  const { findings } = analysePatterns(input({
    holders: holdersOf([['GA', 600], ['GB', 50]]),
    trading: { pairs: [pairOf(Array.from({ length: 120 }, (_, i) => trade('GA', `G${i % 30}`, i === 0 ? 100 : 1)))], complete: true },
    accounts: [accountOf('GA', { rows: busy, balance: 600 }), accountOf('GB')],
  }))
  assert.ok(findings.length >= 8)
  for (const finding of findings) {
    for (const text of [finding.observed, finding.interpretation, finding.period, finding.method, finding.thresholdReason, finding.strengthReason]) {
      assert.ok(text.length > 10, finding.id)
    }
    assert.ok(finding.limitations.length > 0, finding.id)
    assert.ok(finding.items.every((item) => item.evidence.length > 0 && item.measurements.length > 0), finding.id)
    assert.doesNotMatch(JSON.stringify(finding), /fraud|manipulat|launder|suspicious|scam|same owner/i)
  }
})

test('ten-holder concentration triggers at exactly half', () => {
  assert.equal(outcome('top-holders', { holders: holdersOf([['GA', 500]]) }).finding?.strength, 'strong')
  assert.equal(outcome('top-holders', { holders: holdersOf([['GA', 499.9999999]]) }).check.outcome, 'none')
})

test('an unfinished holder scan is not reported as nothing found', () => {
  assert.equal(outcome('top-holders', { holders: holdersOf([['GA', 300]], { complete: false }) }).check.outcome, 'not_checked')
  // Settled early when even all unseen balances could not reach half.
  assert.equal(outcome('top-holders', { holders: holdersOf([['GA', 300]], { complete: false, max: '41.00' }) }).check.outcome, 'none')
  assert.equal(outcome('top-holders', { holders: holdersOf([['GA', 600]], { complete: false }) }).finding?.strength, 'moderate')
})

test('contracts, pools and claimable balances are kept apart from accounts', () => {
  const { finding } = outcome('other-locations', { supply: supplyWith(700, { contracts: 250, liquidity_pools: 50 }) })
  assert.deepEqual(finding!.items.map((item) => item.text), ['contracts, all together'])
  assert.deepEqual(finding!.items[0]!.accounts, [])
})

test('a change in the top holders’ share is rebuilt from their transfers', () => {
  const holders = holdersOf([['GA', 200], ['GB', 100]])
  const recent = accountOf('GA', { balance: 200, rows: [move('in', 'GX', 80, at('2026-12-10')), move('in', 'GX', 500, at('2026-01-10'))] })
  const { finding } = outcome('holder-shift', { holders, accounts: [recent] })
  assert.match(finding!.observed, /80\.0000000 TEST more/)
  assert.equal(finding!.strength, 'limited')
  assert.match(finding!.limitations.join(' '), /1 of the ten accounts could not be read back/)
  // An account not read back 30 days gives no change at all, not a zero.
  const short = accountOf('GA', { balance: 200, reachedStart: false, from: at('2026-12-20') })
  assert.equal(outcome('holder-shift', { holders, accounts: [short] }).check.outcome, 'not_checked')
})

const daysOf = (last: { trades: number; volume: number }, usual = { trades: 20, volume: 100 }) => {
  const days = new Map<string, { trades: number; volume: bigint }>()
  for (let i = 0; i < 28; i++) days.set(new Date(Date.UTC(2026, 9, 1 + i)).toISOString().slice(0, 10), { trades: usual.trades, volume: units(usual.volume) })
  days.set('2026-10-29', { trades: last.trades, volume: units(last.volume) })
  return days
}
test('a spike is measured against the 28 days before it', () => {
  const spikes = (days: ReturnType<typeof daysOf>) => findSpikes(pairOf([], { days })).map((one) => [one.day, one.tradeSpike, one.volumeSpike])
  assert.deepEqual(spikes(daysOf({ trades: 100, volume: 299 })), [['2026-10-29', true, false]])
  assert.deepEqual(spikes(daysOf({ trades: 99, volume: 300 })), [['2026-10-29', false, true]])
  assert.deepEqual(spikes(daysOf({ trades: 99, volume: 299 })), [])
  // Nine trades a day is too quiet for a multiple to mean much.
  assert.deepEqual(spikes(daysOf({ trades: 900, volume: 9000 }, { trades: 9, volume: 1 })), [])
  // Missing days count as zero, so a pair waking up has no baseline either.
  assert.deepEqual(spikes(new Map([['2026-01-01', { trades: 50, volume: 1n }], ['2026-06-01', { trades: 500, volume: 1n }]])), [])
})

test('a trade is large only next to enough others', () => {
  const others = Array.from({ length: 99 }, (_, i) => trade(`G${i}`, 'GB', 1))
  const run = (trades: TradeRow[], tradesComplete = true) => outcome('large-trades', { trading: { pairs: [pairOf(trades, { tradesComplete })], complete: true } })
  const { finding } = run([trade('GA', null, 11), ...others])
  assert.equal(finding!.items.length, 1)
  assert.deepEqual(finding!.items[0]!.accounts, ['GA'])
  assert.match(finding!.items[0]!.text, /sold to a liquidity pool/)
  assert.equal(run([trade('GA', null, 11), ...others], false).finding!.strength, 'limited')
  assert.equal(run([trade('GA', null, 10), ...others]).check.outcome, 'none')
  assert.equal(run([trade('GA', null, 50), ...others.slice(1)]).check.outcome, 'not_checked')
})

test('a trade between two leading accounts counts once', () => {
  const trades = [
    ...Array.from({ length: 60 }, () => trade('GA', 'GB', 1)),
    ...Array.from({ length: 60 }, (_, i) => trade(`GS${i % 30}`, null, 1)),
  ]
  const { finding } = outcome('trading-concentration', { trading: { pairs: [pairOf(trades)], complete: true } })
  // 60 for the first two, plus 2 for each of three more accounts.
  assert.match(finding!.observed, /66 trades of the 120 trades read, 55\.00%/)
})

test('back-and-forth trading needs both directions and little net change', () => {
  const both = (out: number, back: number, size = 1) => [
    ...Array.from({ length: out }, () => trade('GA', 'GB', 1)),
    ...Array.from({ length: back }, () => trade('GB', 'GA', size)),
  ]
  const run = (trades: TradeRow[]) => outcome('two-way-trading', { trading: { pairs: [pairOf(trades)], complete: true } })
  assert.deepEqual(run(both(5, 5)).finding!.items[0]!.accounts, ['GA', 'GB'])
  assert.equal(run(both(5, 4)).check.outcome, 'none')
  assert.equal(run(both(5, 5, 2)).check.outcome, 'none')
})

test('two-way matches say how much was read, and how the trades were made', () => {
  const trades = Array.from({ length: 10 }, (_, i) => trade(i % 2 ? 'GA' : 'GB', i % 2 ? 'GB' : 'GA', 1))
  const run = (tradesComplete: boolean, sampled: OrderBookEvidence['matches'][number]['sampled']) => {
    const pairs = [pairOf(trades, { tradesComplete })]
    return outcome('two-way-trading', { trading: { pairs, complete: true }, orderBook: bookOf(pairs, sampled) }).finding!
  }
  const whole = run(true, ['book_path', 'book_path'])
  assert.equal(whole.strength, 'strong')
  assert.match(whole.observed, /^In all the order-book history Horizon keeps/)
  assert.match(whole.interpretation, /path payments.*does not choose whose offer/)
  assert.match(JSON.stringify(whole.items[0]!.measurements), /2 of 2 sampled were path payments/)
  assert.doesNotMatch(JSON.stringify(whole), /traded with each other|trade back and forth/)

  // Older trades could widen the net change and undo a match.
  const part = run(false, ['offer'])
  assert.equal(part.strength, 'limited')
  assert.match(part.observed, /^In the order-book history read so far/)
  assert.match(part.limitations.join(' '), /XLM \(read back to 2026-12-20\)/)
  assert.doesNotMatch(part.interpretation, /were path payments/)
  assert.match(JSON.stringify(run(true, []).items[0]!.measurements), /Not looked up/)
})

test('all matches are listed, beyond the usual ten', () => {
  const trades = Array.from({ length: 130 }, (_, i) => trade(i % 2 ? `GA${i % 13}` : `GB${i % 13}`, i % 2 ? `GB${i % 13}` : `GA${i % 13}`, 1))
  const { finding } = outcome('two-way-trading', { trading: { pairs: [pairOf(trades)], complete: true } })
  assert.deepEqual([finding!.items.length, finding!.moreItems], [13, 0])
})

test('says when the amounts behind a pattern are tiny', () => {
  const trades = [...Array.from({ length: 5 }, () => trade('GA', 'GB', 1)), ...Array.from({ length: 5 }, () => trade('GB', 'GA', 1))]
  const trading = { pairs: [pairOf(trades)], complete: true }
  assert.match(outcome('two-way-trading', { trading, supply: supplyWith(1_000_000) }).finding!.observed, /very small: 10\.0000000 in all/)
  assert.doesNotMatch(outcome('two-way-trading', { trading }).finding!.observed, /very small/)
})

test('a transfer seen from both of its accounts is counted once', () => {
  const out = move('out', 'GB', 10, at('2026-12-01'))
  const accounts = [accountOf('GA', { rows: [out] }), accountOf('GB', { rows: [{ ...out, direction: 'in', counterparty: 'GA' }] })]
  const { finding } = outcome('large-transfers', { accounts })
  assert.equal(finding!.items.length, 1)
  assert.deepEqual(finding!.items[0]!.accounts, ['GA', 'GB'])
  assert.equal(outcome('large-transfers', { accounts: [accountOf('GA', { rows: [move('out', 'GB', 9.9999999, at('2026-12-01'))] })] }).check.outcome, 'none')
})

test('issuer payments are described as issuance and redemption', () => {
  const rows = [move('in', ISSUER, 50, at('2026-12-01')), move('out', ISSUER, 40, at('2026-12-02'))]
  const { finding } = outcome('large-transfers', { accounts: [accountOf('GA', { rows })] })
  assert.match(finding!.items[0]!.text, /Issued/)
  assert.match(finding!.items[1]!.text, /Redeemed/)
})

test('trades and conversions are never treated as transfers', () => {
  const rows = Array.from({ length: 12 }, (_, i) => move('out', 'GB', 20, at('2026-12-01', i), { kind: i % 2 ? 'trade' : 'conversion' }))
  const accounts = [accountOf('GA', { rows })]
  for (const id of ['large-transfers', 'repeated-transfers', 'repeated-interactions', 'rapid-movement']) {
    assert.equal(outcome(id, { accounts }).check.outcome, 'none', id)
  }
})

test('identical transfers need five, and frequent dealings ten', () => {
  const same = (count: number) => [accountOf('GA', { rows: Array.from({ length: count }, (_, i) => move('out', 'GB', 1, at('2026-12-01', i))) })]
  assert.equal(outcome('repeated-transfers', { accounts: same(4) }).check.outcome, 'none')
  assert.equal(outcome('repeated-transfers', { accounts: same(5) }).finding!.items[0]!.evidence.length, 2)
  assert.equal(outcome('repeated-interactions', { accounts: same(9) }).check.outcome, 'none')
  assert.ok(outcome('repeated-interactions', { accounts: same(10) }).finding)
})

test('passing on needs 90% within an hour, and uses each unit once', () => {
  const newest = (...rows: Row[]) => rows.toSorted((a, b) => (a.at < b.at ? 1 : -1))
  const day = '2026-12-01'
  const count = (...rows: Row[]) => findPassThroughs(newest(...rows), 1n).length
  assert.equal(count(move('in', 'GX', 100, at(day)), move('out', 'GY', 90, at(day, 60))), 1)
  assert.equal(count(move('in', 'GX', 100, at(day)), move('out', 'GY', 89, at(day, 5))), 0)
  assert.equal(count(move('in', 'GX', 100, at(day)), move('out', 'GY', 100, at(day, 61))), 0)
  assert.equal(count(move('out', 'GY', 100, at(day)), move('in', 'GX', 100, at(day, 5))), 0)
  // One payment out cannot explain two receipts.
  assert.equal(count(move('in', 'GX', 100, at(day)), move('in', 'GX', 100, at(day, 1)), move('out', 'GY', 100, at(day, 2))), 1)
  // Both sides of one contract call are a swap, not a movement.
  assert.equal(count(move('in', 'CX', 100, at(day), { operation: '9' }), move('out', 'CX', 100, at(day), { operation: '9' })), 0)
})

test('30-day flows are minimums when the history is short', () => {
  const rows = [move('out', 'GB', 30, at('2026-12-20'))]
  assert.equal(outcome('large-flows', { accounts: [accountOf('GA', { rows })] }).finding!.strength, 'strong')
  const { finding } = outcome('large-flows', { accounts: [accountOf('GA', { rows, reachedStart: false, from: at('2026-12-19') })] })
  assert.equal(finding!.strength, 'moderate')
  assert.match(finding!.items[0]!.text, /minimums/)
  assert.equal(outcome('large-flows', { accounts: [accountOf('GA', { rows: [move('out', 'GB', 30, at('2026-10-01'))] })] }).check.outcome, 'none')
})

test('hubs are counted by different addresses, not transfers', () => {
  const rows = (parties: number) => Array.from({ length: 100 }, (_, i) => move('in', `G${i % parties}`, 1, at('2026-12-01', i)))
  assert.equal(outcome('many-counterparties', { accounts: [accountOf('GA', { rows: rows(49) })] }).check.outcome, 'none')
  assert.equal(outcome('many-counterparties', { accounts: [accountOf('GA', { rows: rows(50) })] }).finding!.items[0]!.measurements[0]!.value, '50')
})

test('a balance change needs doubling or halving, and some size', () => {
  const run = (balance: number, change: number) => outcome('balance-changes', {
    accounts: [accountOf('GA', { balance, rows: [move(change > 0 ? 'in' : 'out', 'GX', Math.abs(change), at('2026-12-10'))] })],
  })
  assert.ok(run(20, 10).finding)
  assert.equal(run(20, 9).check.outcome, 'none')
  assert.ok(run(10, -10).finding)
  assert.equal(run(0.5, 0.4).check.outcome, 'none')
})

test('reports new large holders and issuer controls', () => {
  const change = (type: string, holder: string, when: string, created = false) => ({ operation: String(next++), at: when, type, holder, removed: false, created })
  const fresh = accountOf('GA', { balance: 5, creator: 'GX', changes: [change('change_trust', 'GA', at('2026-12-10'), true)], rows: [move('in', 'GX', 5, at('2026-12-11'))] })
  assert.match(outcome('trustline-changes', { accounts: [fresh] }).finding!.items[0]!.text, /First trustline opened/)
  // Only a new limit: the account already held the asset.
  const older = accountOf('GA', { balance: 5, changes: [change('change_trust', 'GA', at('2026-12-10'))], rows: [move('in', 'GX', 5, at('2026-03-01'))] })
  assert.equal(outcome('trustline-changes', { accounts: [older] }).check.outcome, 'none')
  const issuer = accountOf(ISSUER, { changes: [change('clawback', 'GB', at('2026-12-01')), change('set_trust_line_flags', 'GC', at('2026-12-02'))] })
  assert.equal(outcome('trustline-changes', { accounts: [issuer] }).finding!.items.length, 2)
})

test('links examined accounts by transfers, shared contacts and creator', () => {
  const pay = (other: string) => move('out', other, 1, at('2026-12-01'))
  const accounts = [
    accountOf('GA', { rows: [pay('GB'), pay('GHUB')], creator: 'GMAKER' }),
    accountOf('GB', { rows: [pay('GHUB')], creator: 'GMAKER' }),
    accountOf('GC', { rows: [pay('GHUB'), pay(ISSUER)] }),
    accountOf('GD', { rows: [pay(ISSUER)] }),
    accountOf(ISSUER),
  ]
  const texts = outcome('account-links', { accounts }).finding!.items.map((item) => [item.accounts[0], item.text.split('.')[0]])
  assert.deepEqual(texts, [
    ['GA', 'Direct transfers'],
    ['GHUB', 'The first account dealt directly with 3 accounts examined'],
    ['GMAKER', 'The first account created 2 accounts examined'],
  ])
})

test('connects holders with trading, ignoring very small balances', () => {
  const trading = { pairs: [pairOf([trade('GA', 'GB', 5), trade('GA', 'GC', 1)])], complete: true }
  const { finding } = outcome('holders-who-trade', { holders: holdersOf([['GA', 300], ['GB', 0.5], ['GZ', 0.1]]), trading })
  assert.deepEqual(finding!.items.map((item) => item.accounts), [['GA']])
  assert.equal(outcome('holders-who-trade', { holders: holdersOf([['GA', 300]]) }).check.outcome, 'not_checked')
})

test('builds a trail for accounts named by separate kinds of finding', () => {
  const accounts = [accountOf('GA', { balance: 600, rows: Array.from({ length: 12 }, (_, i) => move('out', 'GB', 20, at('2026-12-10', i))) }), accountOf('GB')]
  const { findings } = analysePatterns(input({ holders: holdersOf([['GA', 600]]), accounts }))
  const trail = findings.find((one) => one.id === 'recurring-accounts')!
  const first = trail.items[0]!
  assert.equal(first.accounts[0], 'GA')
  assert.equal(first.evidence.length, Number(first.measurements[0]!.value))
  assert.ok(trail.related.includes('top-holders') && trail.related.includes('large-transfers'))
  assert.equal(findings[0]!.category, 'cross')
  // GB is named only by transfer findings.
  assert.ok(!trail.items.some((item) => item.accounts.includes('GB')))
})

test('the same input always gives the same result', () => {
  const parts = input({ holders: holdersOf([['GA', 600]]), accounts: [accountOf('GA', { rows: [move('out', 'GB', 20, at('2026-12-10'))] })] })
  assert.deepEqual(analysePatterns(parts), analysePatterns(parts))
})

// Regression: a CLPX report denied two-way trading that Horizon's older trades showed.
test('an incomplete trade history is never a definite "nothing found"', () => {
  const quiet = Array.from({ length: 120 }, (_, i) => trade(`GS${i % 30}`, `GB${i % 29}`, 1))
  const check = (id: string, extra: Partial<PairEvidence>, complete = true) =>
    outcome(id, { holders: holdersOf([['GA', 300]]), trading: { pairs: [pairOf(quiet, extra)], complete } }).check
  for (const id of ['two-way-trading', 'large-trades', 'trading-concentration', 'holders-who-trade']) {
    assert.equal(check(id, {}).outcome, 'none', id)
    const older = check(id, { tradesComplete: false })
    assert.equal(older.outcome, 'not_checked', id)
    assert.match(older.detail, /in the trades read, but 1 pair has older trades that were not read/, id)
    assert.doesNotMatch(older.detail, /No two accounts/, id)
    assert.equal(check(id, {}, false).outcome, 'not_checked', id)
  }
  assert.equal(check('activity-spikes', {}).outcome, 'none')
  assert.equal(check('activity-spikes', { daysComplete: false }).outcome, 'not_checked')
})

const HISTORY_RULES = ['large-transfers', 'repeated-transfers', 'rapid-movement', 'repeated-interactions', 'many-counterparties', 'trustline-changes', 'account-links']

test('an incomplete account history is never a definite "nothing found"', () => {
  const run = (id: string, spec: AccountSpec, accountsFailed = 0) =>
    outcome(id, { accounts: [accountOf('GA', spec), accountOf('GB', { creator: 'GX' })], accountsFailed }).check
  for (const id of HISTORY_RULES) {
    assert.equal(run(id, { creator: 'GY' }).outcome, 'none', id)
    const short = run(id, { reachedStart: false, from: at('2026-12-20') })
    assert.equal(short.outcome, 'not_checked', id)
    assert.match(short.detail, /1 account has older activity that was not read/, id)
    assert.equal(run(id, { creator: 'GY' }, 1).outcome, 'not_checked', id)
    // Everything Horizon keeps was read, but the account is older than that.
    assert.match(run(id, {}).detail, /history starts on 2025-11-18/, id)
  }
  for (const id of ['large-flows', 'balance-changes']) {
    assert.equal(run(id, { creator: 'GY' }).outcome, 'none', id)
    assert.equal(run(id, { reachedStart: false, from: at('2026-12-20') }).outcome, 'not_checked', id)
    assert.equal(run(id, { creator: 'GY' }, 1).outcome, 'not_checked', id)
  }
})

test('accounts older than Horizon’s history are not described as fully read', () => {
  const rows = [move('out', 'GB', 20, at('2026-12-10'))]
  const run = (spec: AccountSpec) => outcome('large-transfers', { accounts: [accountOf('GA', { rows, ...spec })] }).finding!
  const older = run({})
  assert.equal(older.strength, 'moderate')
  assert.doesNotMatch(older.strengthReason, /full history|from its creation/)
  assert.match(older.limitations.join(' '), /starts on 2025-11-18/)
  assert.equal(run({ creator: 'GX' }).strength, 'strong')
  assert.equal(run({ creator: 'GX', reachedStart: false }).strength, 'moderate')
})

test('a new limit on an existing trustline is not a new trustline', () => {
  const run = (created: boolean, creator?: string) => outcome('trustline-changes', {
    accounts: [accountOf('GA', { balance: 500, creator, changes: [{ operation: '1', at: at('2026-12-20'), type: 'change_trust', holder: 'GA', removed: false, created }] })],
  })
  assert.equal(run(false).finding, undefined)
  assert.equal(run(false, 'GX').finding, undefined)
  assert.match(run(true, 'GX').finding!.items[0]!.text, /^First trustline opened/)
  // Records before Horizon's history could hold an earlier one, so "first" is not claimed.
  assert.match(run(true).finding!.items[0]!.text, /^Trustline opened/)
})

test('rules that need supply are not checked without it', () => {
  const unknown: Supply = { ...supplyWith(0), total: null, denominator: null, components: supplyWith(0).components.map((row) => ({ ...row, amount: null })) }
  const parts = {
    supply: unknown, holders: holdersOf([['GA', 600]]), accounts: [accountOf('GA', { creator: 'GX' })],
    trading: { pairs: [pairOf([trade('GA', 'GB', 5)])], complete: true },
  }
  for (const id of ['top-holders', 'large-holder', 'other-locations', 'holder-shift', 'large-transfers', 'rapid-movement', 'large-flows', 'balance-changes', 'trustline-changes', 'holders-who-trade']) {
    assert.equal(outcome(id, parts).check.outcome, 'not_checked', id)
    // Known balances of 1,000 with one location missing are not a base for shares.
    assert.equal(outcome(id, { ...parts, supply: { ...supplyWith(1000), denominator: null } }).check.outcome, 'not_checked', id)
  }
})

test('says when missing supply left part of a rule out', () => {
  const issuer = accountOf(ISSUER, { changes: [{ operation: '1', at: at('2026-12-01'), type: 'clawback', holder: 'GB', removed: false, created: false }] })
  const { finding } = outcome('trustline-changes', { accounts: [issuer], supply: { ...supplyWith(1000), denominator: null } })
  assert.match(finding!.limitations.join(' '), /new large holders could not be recognised/)
})

// The job: which accounts it reads, and how it checks what it cites.
const HOLDER = 'GHOLDER'
function jobWith(options: { failAccount?: boolean; failVerify?: boolean; limited?: boolean; slowMs?: number; idleMs?: number; down?: (call: number) => boolean; recoveryMs?: number[] } = {}) {
  const requested: string[] = []
  const TEST = { asset_type: 'credit_alphanum4', asset_code: 'TEST', asset_issuer: ISSUER }
  const id = String((60_000_000n << 32n) + 1n)
  const when = at('2026-12-20')
  const get: HorizonGet = async (path, params = {}) => {
    requested.push(path)
    if (options.down?.(requested.length)) throw new HorizonError('network', 'Could not connect to Horizon.', path, 2)
    if (options.limited) throw new HorizonError('rate_limited', 'Wait.', path, 0)
    if (options.slowMs) await new Promise((resolve) => setTimeout(resolve, options.slowMs))
    if (options.failAccount && path.startsWith(`/accounts/${HOLDER}`)) throw new HorizonError('timeout', 'No response.', path, 2)
    if (options.failVerify && path.startsWith('/operations/')) throw new HorizonError('upstream', 'HTTP 503', path, 2)
    const list = (records: unknown[]) => ({ _embedded: { records: params.cursor ? [] : records } })
    const own = path.startsWith(`/accounts/${HOLDER}`)
    let body: unknown
    if (path === '/') body = { history_elder_ledger: 3 }
    else if (path.startsWith('/ledgers')) body = { closed_at: '2025-11-17T00:00:00Z' }
    else if (path.endsWith('/operations')) body = list(own ? [{ id, paging_token: id, type: 'payment', created_at: when, source_account: HOLDER, transaction_hash: 'h', transaction_successful: true, from: HOLDER, to: 'GOTHER', amount: '100', ...TEST }] : [])
    else if (path.endsWith('/effects')) body = list(own ? [{ paging_token: `${id}-1`, type: 'account_debited', created_at: when, amount: '100', ...TEST }] : [])
    else if (path.startsWith('/operations/')) body = { transaction_hash: 'verified-hash', transaction_successful: true, created_at: when }
    else body = { account_id: path.split('/')[2], balances: [{ balance: '600', ...TEST, is_authorized: true }], signers: [], thresholds: { low_threshold: 0, med_threshold: 0, high_threshold: 0 } }
    return { body: body as never, url: path, retries: 0, retrievedAt: NOW.toISOString(), latestLedger: 61_000_000 }
  }
  const holders = { state: 'finished', pauseReason: null, progress: {}, section: { data: holdersOf([[HOLDER, 600]])!.data, coverage: { status: 'complete', retrievedAt: NOW.toISOString() }, notes: [] } } as unknown as HolderScan
  const job = createPatternJob({ get, limiter: createLimiter({ cooldownMs: 0 }), asset, supply: supplyWith(1000), holders, trading: null, now: NOW, idleMs: options.idleMs, recoveryMs: options.recoveryMs ?? [] })
  return { job, requested, options }
}

test('reads the accounts the scans point to, then checks every cited operation', async () => {
  const { job, requested } = jobWith()
  assert.equal(job.snapshot().section.data, null)
  job.start()
  await job.settled()
  const { state, section } = job.snapshot()
  assert.equal(state, 'finished')
  assert.deepEqual(section.data!.accounts.map((one) => one.roles), [['Issuer'], ['Holder 1']])
  assert.deepEqual(section.data!.inputs, { holders: 'complete', trading: 'missing', orderBookPages: 0 })
  const evidence = section.data!.findings.find((one) => one.id === 'large-transfers')!.items[0]!.evidence[0]!
  assert.deepEqual(evidence.check, { transaction: 'verified-hash', successful: true, at: at('2026-12-20') })
  assert.deepEqual(section.data!.verification, { cited: 1, verified: 1, failed: 0 })
  // Cited by several findings, but looked up once.
  assert.equal(requested.filter((path) => path.startsWith('/operations/')).length, 1)
  assert.equal(section.coverage.status, 'partial')
})

test('a rate limit pauses the analysis, and resuming loses no account', async () => {
  const { job, options } = jobWith({ limited: true })
  job.start()
  await job.settled()
  assert.equal(job.snapshot().state, 'paused')
  options.limited = false
  job.start()
  await job.settled()
  const { state, section } = job.snapshot()
  assert.equal(state, 'finished')
  assert.ok(section.data!.accounts.every((one) => one.read))
})

test('an outage drops no account and no evidence, and one recovery serves them all', async () => {
  const whole = jobWith()
  whole.job.start()
  await whole.job.settled()
  const expected = whole.job.snapshot().section.data!
  for (let from = 1; from <= whole.requested.length; from++) {
    const { job, requested } = jobWith({ down: (call) => call >= from && call < from + 14, recoveryMs: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1] })
    job.start()
    await job.settled()
    const { state, section } = job.snapshot()
    assert.equal(state, 'finished', String(from))
    assert.deepEqual(section.data, expected, String(from))
    assert.deepEqual(section.coverage.errors, [])
    assert.ok(requested.length < whole.requested.length + 14 + 12, String(requested.length))
  }

  // Past the last try it pauses, and resuming still finds everything.
  let down = true
  const stuck = jobWith({ down: () => down, recoveryMs: [1, 1] })
  stuck.job.start()
  await stuck.job.settled()
  const paused = stuck.job.snapshot()
  assert.ok(paused.state === 'paused' && paused.pauseReason === 'errors')
  down = false
  stuck.job.start()
  await stuck.job.settled()
  assert.deepEqual(stuck.job.snapshot().section.data, expected)
})

test('a long account history is read in full while the report is watched', async () => {
  const { job } = jobWith({ slowMs: 40, idleMs: 60 })
  job.start()
  const watching = setInterval(() => job.snapshot(), 10)
  await job.settled()
  clearInterval(watching)
  const { state, section } = job.snapshot()
  assert.equal(state, 'finished')
  assert.equal(section.data!.findings.some((one) => one.id === 'large-transfers'), true)
  assert.ok(section.data!.accounts.every((one) => one.reachedStart))
})

test('discloses accounts and evidence that could not be read', async () => {
  const lost = jobWith({ failAccount: true })
  lost.job.start()
  await lost.job.settled()
  const first = lost.job.snapshot()
  assert.equal(first.state, 'finished')
  assert.match(first.section.coverage.errors.join(' '), /1 account histories could not be read/)
  assert.equal(first.section.data!.accounts[1]!.read, false)

  const unchecked = jobWith({ failVerify: true })
  unchecked.job.start()
  await unchecked.job.settled()
  const { section } = unchecked.job.snapshot()
  assert.deepEqual(section.data!.verification, { cited: 1, verified: 0, failed: 1 })
  assert.equal(section.data!.findings.find((one) => one.id === 'large-transfers')!.items[0]!.evidence[0]!.check, null)
  assert.equal(formatAmount(units(1)), '1.0000000')
})

test('a partial holder scan never settles how the largest holders changed', () => {
  const quiet = { accounts: [accountOf('GA', { balance: 600 })] }
  const partial = holdersOf([['GA', 600]], { complete: false })
  assert.equal(outcome('holder-shift', { ...quiet, holders: holdersOf([['GA', 600]]) }).check.outcome, 'none')
  const nothing = outcome('holder-shift', { ...quiet, holders: partial }).check
  assert.equal(nothing.outcome, 'not_checked')
  assert.match(nothing.detail, /holder scan did not finish/)

  const moved = { accounts: [accountOf('GA', { balance: 600, rows: [move('in', 'GB', 100, at('2026-12-20'))] })] }
  const { finding } = outcome('holder-shift', { ...moved, holders: partial })
  assert.match(finding!.observed, /1 of the ten largest accounts read so far/)
  assert.match(finding!.limitations.join(' '), /holder scan did not finish/)
  assert.match(outcome('holder-shift', { ...moved, holders: holdersOf([['GA', 600]]) }).finding!.observed, /today’s ten largest accounts/)
})

test('ranks that unread accounts cannot change count as settled', () => {
  const ten = Array.from({ length: 10 }, (_, i): [string, number] => [`G${i}`, 90 - i])
  const accounts = ten.map(([name, balance]) => accountOf(name, { balance }))
  assert.equal(outcome('holder-shift', { accounts, holders: holdersOf(ten, { complete: false }) }).check.outcome, 'none')
})

test('holders who trade: strength, reason and limits agree', () => {
  const trades = [trade('GA', 'GB', 10)]
  const run = (complete: boolean, tradesComplete: boolean) =>
    outcome('holders-who-trade', { holders: holdersOf([['GA', 600]], { complete }), trading: { pairs: [pairOf(trades, { tradesComplete })], complete: true } }).finding!
  const full = run(true, true)
  assert.equal(full.strength, 'strong')
  assert.match(full.strengthReason, /Every trustline, and every trade/)
  const sample = run(true, false)
  assert.deepEqual([sample.strength, /up to 1,000/.test(sample.strengthReason)], ['limited', true])
  const partial = run(false, true)
  assert.equal(partial.strength, 'limited')
  assert.match(partial.limitations.join(' '), /holder scan did not finish/)
})

test('movements that do not add up to the balance weaken what they show', () => {
  const rows = [move('in', 'GB', 80, at('2026-12-20'))]
  const change = (opening: string | null, extra = {}) => outcome('balance-changes', { accounts: [accountOf('GA', { rows, balance: 100, opening, ...extra })] })
  assert.equal(change('20.0000000').finding!.strength, 'strong')
  assert.equal(change(null).finding!.strength, 'strong')
  // More was received than the account can explain, or a new account began with some.
  for (const finding of [change('-5.0000000').finding!, change('20.0000000', { creator: 'GC' }).finding!]) {
    assert.equal(finding.strength, 'limited')
    assert.match(finding.strengthReason, /do not add up/)
  }
  const still = outcome('balance-changes', { accounts: [accountOf('GA', { balance: 100, opening: '-5.0000000' })] }).check
  assert.deepEqual([still.outcome, /do not add up/.test(still.detail)], ['not_checked', true])

  const shift = (opening: string) => outcome('holder-shift', { holders: holdersOf([['GA', 100]]), accounts: [accountOf('GA', { rows, balance: 100, opening })] })
  assert.doesNotMatch(shift('20.0000000').finding!.limitations.join(' '), /do not add up/)
  assert.match(shift('-5.0000000').finding!.limitations.join(' '), /do not add up/)
})

test('pausing the analysis pauses the histories inside it, and nothing is read twice', async () => {
  const straight = jobWith()
  straight.job.start()
  await straight.job.settled()
  const expected = straight.job.snapshot().section.data!

  const { job, requested } = jobWith({ slowMs: 15 })
  let pauses = 0
  while (job.state !== 'finished') {
    job.start()
    if (pauses++ < 6) setTimeout(job.pause, 5 + pauses * 7)
    const from = Date.now()
    await job.settled()
    if (job.state === 'paused') assert.ok(Date.now() - from < 1000)
  }
  const { section } = job.snapshot()
  assert.deepEqual(section.data!.findings, expected.findings)
  assert.deepEqual(section.coverage.errors, [])
  assert.ok(section.data!.accounts.every((one) => one.read))
  // Each inner history kept its place, so finished pages were not asked for again.
  assert.ok(requested.length <= straight.requested.length + 6 * 12, `${requested.length} against ${straight.requested.length}`)
})
