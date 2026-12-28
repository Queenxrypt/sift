import assert from 'node:assert/strict'
import { test } from 'node:test'
import { HorizonError, type HorizonGet } from '../../server/horizon/client.ts'
import { createLimiter } from '../../server/horizon/limiter.ts'
import type { HorizonAccount, HorizonEffect, HorizonOperation } from '../../server/horizon/types.ts'
import { createActivity } from '../../server/services/account/activity.ts'
import { createAccountJob } from '../../server/services/account/job.ts'
import { describeProfile } from '../../server/services/account/profile.ts'
import { balanceChanges, describeCall, describeChange, ledgerOf } from '../../server/services/account/records.ts'

const ISSUER = 'GAJMPX5NBOG6TQFPQGRABJEEB2YE7RFRLUKJDZAZGAD5GFX4J7TADAZ6'
const asset = { code: 'TEST', issuer: ISSUER }
const KEY = `TEST:${ISSUER}`
const TEST = { asset_type: 'credit_alphanum4', asset_code: 'TEST', asset_issuer: ISSUER }
const XLM = { asset_type: 'native' }
const LEDGER = 1n << 32n

/** Operation IDs carry their ledger, so test IDs do too. */
const idOf = (n: number) => String(BigInt(n) * LEDGER + 1n)
const timeOf = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 3_600_000).toISOString()

const operation = (n: number, fields: Partial<HorizonOperation>): HorizonOperation => ({
  id: idOf(n),
  paging_token: idOf(n),
  type: 'payment',
  created_at: timeOf(n),
  source_account: 'ME',
  transaction_hash: `hash${n}`,
  transaction_successful: true,
  ...fields,
})
const effect = (n: number, index: number, fields: Partial<HorizonEffect>): HorizonEffect => ({
  paging_token: `${idOf(n)}-${index}`,
  type: 'account_credited',
  created_at: timeOf(n),
  ...fields,
})

type Record_ = [HorizonOperation | null, HorizonEffect[]]
const pay = (n: number, other: string, amount: string, direction: 'in' | 'out' = 'in'): Record_ => [
  operation(n, { from: direction === 'in' ? other : 'ME', to: direction === 'in' ? 'ME' : other, amount, ...TEST }),
  [effect(n, 1, { type: direction === 'in' ? 'account_credited' : 'account_debited', amount, ...TEST })],
]

test('a payment names its counterparty and direction', () => {
  const [op, effects] = pay(1, 'YOU', '5.0000000', 'out')
  assert.deepEqual(balanceChanges(op!, effects, 'ME', KEY), {
    kind: 'payment',
    entries: [{ direction: 'out', amount: 50_000_000n, counterparty: 'YOU' }],
  })
})

const sold = (n: number, index: number, amount: string): HorizonEffect => {
  const fields: Partial<HorizonEffect> = {
    type: 'trade', seller: 'MAKER', sold_amount: amount, bought_amount: '9',
    sold_asset_type: TEST.asset_type, sold_asset_code: 'TEST', sold_asset_issuer: ISSUER, bought_asset_type: 'native',
  }
  return effect(n, index, fields)
}

test('a path payment is not counted again as the trades it used', () => {
  const op = operation(1, { type: 'path_payment_strict_send', from: 'ME', to: 'YOU' })
  const effects = [effect(1, 1, { type: 'account_debited', amount: '5', ...TEST }), sold(1, 2, '5')]
  const result = balanceChanges(op, effects, 'ME', KEY)!
  assert.equal(result.kind, 'path_payment')
  assert.deepEqual(result.entries, [{ direction: 'out', amount: 50_000_000n, counterparty: 'YOU' }])
})

test('a path payment of another asset does not report its trades as ours', () => {
  const op = operation(1, { type: 'path_payment_strict_send', from: 'ME', to: 'YOU' })
  const effects = [effect(1, 1, { type: 'account_debited', amount: '5', ...XLM }), sold(1, 2, '5')]
  assert.equal(balanceChanges(op, effects, 'ME', KEY), null)
})

test('sending to oneself through a path is a conversion', () => {
  const op = operation(1, { type: 'path_payment_strict_receive', from: 'ME', to: 'ME' })
  const result = balanceChanges(op, [effect(1, 1, { amount: '5', ...TEST })], 'ME', KEY)!
  assert.equal(result.kind, 'conversion')
  assert.equal(result.entries[0]!.counterparty, null)
})

test('an offer filled by someone else counts, though it is not in the operations', () => {
  const result = balanceChanges(undefined, [sold(1, 1, '2'), sold(1, 2, '3')], 'ME', KEY)!
  assert.equal(result.kind, 'trade')
  assert.deepEqual(result.entries.map((entry) => [entry.direction, entry.amount, entry.counterparty]), [
    ['out', 20_000_000n, 'MAKER'],
    ['out', 30_000_000n, 'MAKER'],
  ])
})

test('pool deposits leave the account and withdrawals return', () => {
  const op = operation(1, { type: 'liquidity_pool_deposit' })
  const reserves = [{ asset: 'native', amount: '1' }, { asset: KEY, amount: '4' }]
  const put = balanceChanges(op, [effect(1, 1, { type: 'liquidity_pool_deposited', reserves_deposited: reserves })], 'ME', KEY)!
  const got = balanceChanges(op, [effect(1, 1, { type: 'liquidity_pool_withdrew', reserves_received: reserves })], 'ME', KEY)!
  assert.deepEqual([put.kind, put.entries[0]!.direction, got.entries[0]!.direction], ['pool', 'out', 'in'])
  assert.equal(put.entries.length, 1)
})

test('a contract call names each party, and ignores the contract’s own balance', () => {
  const op = operation(1, {
    type: 'invoke_host_function',
    asset_balance_changes: [
      { ...TEST, from: 'CONTRACT', to: 'ME', amount: '3' },
      { ...TEST, from: 'YOU', to: 'ME', amount: '4' },
      { ...TEST, from: 'CONTRACT', to: 'YOU', amount: '9' },
    ],
  })
  const effects = [
    effect(1, 1, { amount: '3', ...TEST }),
    effect(1, 2, { amount: '4', ...TEST }),
    effect(1, 3, { type: 'contract_debited', amount: '12', ...TEST }),
  ]
  const result = balanceChanges(op, effects, 'ME', KEY)!
  assert.equal(result.kind, 'contract')
  assert.deepEqual(result.entries.map((entry) => [entry.counterparty, entry.amount]), [
    ['CONTRACT', 30_000_000n],
    ['YOU', 40_000_000n],
  ])
  // If the two records disagree, the exact effects win and no party is named.
  op.asset_balance_changes!.pop()
  op.asset_balance_changes![0]!.amount = '2'
  assert.deepEqual(balanceChanges(op, effects, 'ME', KEY)!.entries.map((entry) => entry.counterparty), [null, null])
})

test('reads a contract call recorded on Mainnet', () => {
  const call = describeCall(
    operation(1, {
      type: 'invoke_host_function',
      parameters: [
        { type: 'Address', value: 'AAAAEgAAAAGN0li40oVrYwRFGIib1pAgVY49gTpWCtjXW79cHTYmJw==' },
        { type: 'Sym', value: 'AAAADwAAAA9saXF1aWRhdGVfYXNzZXQA' },
      ],
    }),
  )
  assert.match(call!.contract, /^C[A-Z2-7]{55}$/)
  assert.equal(call!.name, 'liquidate_asset')
  assert.equal(describeCall(operation(1, {})), null)
})

test('describes account changes', () => {
  assert.equal(describeChange(operation(1, { type: 'change_trust', limit: '0.0000000', ...TEST }), 'ME'), 'Removed trustline for TEST')
  assert.equal(
    describeChange(operation(1, { type: 'set_options', signer_key: 'KEY', signer_weight: 0, master_key_weight: 2 }), 'ME'),
    'Settings: removed signer KEY, set master key weight to 2',
  )
  assert.equal(describeChange(operation(1, { type: 'payment' }), 'ME'), null)
})

const accountRecord = (balance: string, extra: Partial<HorizonAccount> = {}): HorizonAccount => ({
  account_id: 'ME',
  balances: [
    { balance: '7', asset_type: 'credit_alphanum4', asset_code: 'AAA', asset_issuer: 'X' },
    { balance: '1', asset_type: 'native' },
    { balance: '2', asset_type: 'liquidity_pool_shares', liquidity_pool_id: 'pool1' },
    { balance, ...TEST, is_authorized: true },
  ],
  signers: [{ key: 'ME', type: 'ed25519_public_key', weight: 1 }],
  thresholds: { low_threshold: 0, med_threshold: 2, high_threshold: 2 },
  ...extra,
})

test('a profile lists this asset first and detects a locked account', () => {
  const profile = describeProfile(accountRecord('5'), asset)
  assert.deepEqual(profile.balances.map((line) => line.code), ['TEST', 'XLM', 'AAA'])
  assert.equal(profile.cannotSign, true)
  assert.equal(profile.assetBalance!.balance, '5')
})

interface World {
  records?: Record_[]
  balance?: string
  account?: HorizonAccount | null
  ledger?: number
  /** How many effects pages time out before any is answered. */
  timeouts?: number
  fail?: (path: string, params: Record<string, string>) => HorizonError | null | false
}

function harness(world: World) {
  const records = (world.records ?? []).toSorted((a, b) => {
    const [x, y] = [a, b].map(([op, effects]) => BigInt(op?.id ?? effects[0]!.paging_token.split('-')[0]!))
    return y! > x! ? 1 : -1
  })
  const operations = records.flatMap(([op]) => op ?? [])
  const effects = records.flatMap(([, list]) => list.toReversed())
  const requested: string[] = []
  const limits: number[] = []
  const token = (value: string) => {
    const [id = '0', index = '0'] = value.split('-')
    return BigInt(id) * 1000n + BigInt(index)
  }
  let timeouts = world.timeouts ?? 0
  const get: HorizonGet = async (path, params = {}) => {
    if (path.endsWith('/effects') && timeouts > 0 && timeouts--) throw new HorizonError('timeout', 'Late.', path, 2)
    limits.push(Number(params.limit))
    requested.push(`${path}?${params.cursor ?? ''}${params.order === 'asc' ? 'asc' : ''}`)
    const failure = world.fail?.(path, params)
    if (failure) throw failure
    const page = (items: { paging_token: string }[]) => {
      const list = params.order === 'asc' ? items.toReversed() : items
      const rest = params.cursor ? list.filter((item) => token(item.paging_token) < token(params.cursor!)) : list
      return { _embedded: { records: rest.slice(0, Number(params.limit)) } }
    }
    let body: unknown
    if (path === '/') body = { history_elder_ledger: 3 }
    else if (path.startsWith('/ledgers')) body = { closed_at: '2025-11-17T00:00:00Z' }
    else if (path.endsWith('/operations')) body = page(operations)
    else if (path.endsWith('/effects')) body = page(effects)
    else if (path === '/liquidity_pools') {
      body = { _embedded: { records: [{ id: 'pool1', reserves: [{ asset: 'native' }, { asset: KEY }] }] } }
    } else if (path.startsWith('/operations/')) {
      const found = operations.find((op) => op.id === path.split('/')[2])
      body = { transaction_hash: 'looked-up', transaction_successful: true, ...found, transaction: { ledger: 5, memo: 'hi', operation_count: 2 } }
    } else if (world.account === null) throw new HorizonError('not_found', 'Horizon has no such record.', path, 0)
    else body = world.account ?? accountRecord(world.balance ?? '0')
    return { body: body as never, url: path, retries: 0, retrievedAt: '2026-12-26T00:00:00.000Z', latestLedger: world.ledger ?? 1_000_000 }
  }
  const job = createAccountJob({ get, limiter: createLimiter({ cooldownMs: 0 }), asset, account: 'ME', recoveryMs: [] })
  return { job, requested, limits }
}

async function run(world: World) {
  const { job, requested } = harness(world)
  job.start()
  await job.settled()
  const snapshot = job.snapshot()
  return { job, requested, snapshot, data: snapshot.section.data!, activity: snapshot.section.data!.activity, coverage: snapshot.section.coverage }
}

const created: Record_ = [operation(1, { type: 'create_account', account: 'ME', funder: 'FUNDER', starting_balance: '2' }), [effect(1, 1, { type: 'account_created' })]]

test('sums flows exactly and reconciles a whole life to zero', async () => {
  const { snapshot, data, activity, coverage } = await run({
    records: [created, pay(2, 'A', '922337203685.4775807'), pay(3, 'B', '0.0000001'), pay(4, 'A', '0.0000003', 'out')],
    balance: '922337203685.4775805',
  })
  assert.equal(snapshot.state, 'finished')
  assert.equal(coverage.status, 'complete')
  assert.deepEqual(activity.received, { count: 2, amount: '922337203685.4775808' })
  assert.deepEqual(activity.sent, { count: 1, amount: '0.0000003' })
  assert.equal(activity.impliedOpeningBalance, '0.0000000')
  assert.deepEqual([data.creation!.creator, data.creation!.startingBalance, data.historyStart], ['FUNDER', '2', '2025-11-17'])
  assert.equal(data.pools[0]!.holdsAsset, true)
})

test('a missing movement shows up as an unexplained balance', async () => {
  const { activity } = await run({ records: [created, pay(2, 'A', '5')], balance: '8' })
  assert.equal(activity.impliedOpeningBalance, '3.0000000')
})

test('movements after the balance was read do not disturb the check', async () => {
  const { activity } = await run({ records: [created, pay(2, 'A', '5'), pay(9, 'A', '1')], balance: '5', ledger: 8 })
  assert.equal(activity.impliedOpeningBalance, '0.0000000')
  assert.equal(activity.received.count, 2)
})

test('ranks counterparties and shows both directions', async () => {
  const { activity } = await run({
    records: [pay(2, 'A', '5'), pay(3, 'B', '1'), pay(4, 'A', '2', 'out'), [null, [sold(5, 1, '1')]]],
  })
  const [first, second, third] = activity.counterparties.listed
  assert.deepEqual([first!.address, first!.interactions, first!.received.amount, first!.sent.amount], ['A', 2, '5.0000000', '2.0000000'])
  assert.deepEqual([first!.firstAt, first!.lastAt], [timeOf(2), timeOf(4)])
  assert.equal(second!.address, 'B')
  // Matched on the order book, so not a direct dealing.
  assert.deepEqual([third!.address, third!.interactions, third!.trades], ['MAKER', 0, 1])
})

test('reports a transfer as repeated only from the third time', async () => {
  const { activity } = await run({
    records: [pay(2, 'A', '5'), pay(3, 'A', '5'), pay(4, 'A', '5'), pay(5, 'B', '5'), pay(6, 'B', '5'), pay(7, 'B', '6'), pay(8, 'A', '5', 'out')],
  })
  assert.equal(activity.repeated.length, 1)
  assert.deepEqual([activity.repeated[0]!.counterparty, activity.repeated[0]!.count, activity.repeated[0]!.evidence.length], ['A', 3, 3])
})

test('checks the largest transfers against their transactions', async () => {
  const { activity } = await run({ records: [pay(2, 'A', '5'), pay(3, 'B', '9'), [null, [sold(4, 1, '7')]]] })
  assert.deepEqual(activity.largest.map((row) => row.amount), ['9.0000000', '7.0000000', '5.0000000'])
  assert.deepEqual(activity.largest[0]!.check, { successful: true, ledger: 5, memo: 'hi', operations: 2 })
  // A filled offer has no transaction hash until it is looked up.
  assert.equal(activity.largest[1]!.transaction, 'looked-up')
})

test('leaves a transfer unchecked when its transaction cannot be read', async () => {
  const { snapshot, activity, coverage } = await run({
    records: [pay(2, 'A', '5')],
    fail: (path) => path.startsWith('/operations/') && new HorizonError('upstream', 'HTTP 503', path, 2),
  })
  assert.equal(snapshot.state, 'finished')
  assert.equal(activity.largest[0]!.check, null)
  assert.equal(coverage.status, 'partial')
  assert.match(coverage.errors.join(' '), /could not be checked/)
})

test('pages both lists over the same period, then reads older records without repeats', async () => {
  // Three effects for each operation, so the effects list pages far more slowly.
  const records = Array.from({ length: 2_500 }, (_, i): Record_ => [
    operation(i + 1, { from: 'A', to: 'ME', ...TEST, amount: '1' }),
    [effect(i + 1, 1, { amount: '1', ...TEST }), effect(i + 1, 2, { type: 'x' }), effect(i + 1, 3, { type: 'y' })],
  ])
  const { job, requested, activity, coverage } = await run({ records, balance: '2500' })
  assert.equal(activity.reachedStart, false)
  assert.equal(coverage.status, 'partial')
  assert.match(coverage.resourceLimits.join(' '), /Older activity exists/)
  assert.ok(activity.operations > 300 && activity.operations < 1_000)
  // Every counted operation has all of its effects, even across a page break.
  assert.equal(activity.received.count, activity.operations)
  assert.equal(activity.impliedOpeningBalance, `${2_500 - activity.operations}.0000000`)

  for (let i = 0; i < 4 && !job.snapshot().section.data!.activity.reachedStart; i++) {
    job.readOlder()
    await job.settled()
  }
  const after = job.snapshot().section.data!.activity
  assert.deepEqual([after.operations, after.received.count, after.impliedOpeningBalance], [2_500, 2_500, '0.0000000'])
  const pages = requested.filter((path) => /ME\/(operations|effects)/.test(path))
  assert.equal(new Set(pages).size, pages.length)
  assert.equal(after.transfers.listed.length, 200)
  assert.equal(after.transfers.total, 2_500)
})

test('an account with no recorded history finishes empty', async () => {
  const { snapshot, data, activity, coverage } = await run({
    balance: '4',
    fail: (path) => /ME\/(operations|effects)/.test(path) && new HorizonError('not_found', 'Horizon has no such record.', path, 0),
  })
  assert.equal(snapshot.state, 'finished')
  assert.equal(activity.operations, 0)
  assert.equal(activity.reachedStart, true)
  assert.equal(data.creation, null)
  assert.deepEqual(coverage.errors, [])
})

test('a closed account still shows its history', async () => {
  const { data, activity } = await run({ account: null, records: [pay(2, 'A', '5')] })
  assert.equal(data.exists, false)
  assert.equal(activity.received.count, 1)
  assert.equal(activity.impliedOpeningBalance, null)
})

test('a failure part-way keeps what was read and resumes', async () => {
  let down = true
  const { job } = harness({
    records: Array.from({ length: 500 }, (_, i) => pay(i + 1, 'A', '1')),
    balance: '500',
    fail: (path, params) => down && path.endsWith('/effects') && Boolean(params.cursor) && new HorizonError('timeout', 'Horizon did not respond.', path, 2),
  })
  job.start()
  await job.settled()
  const stopped = job.snapshot()
  assert.ok(stopped.state === 'paused' && stopped.pauseReason === 'errors')
  assert.ok(stopped.section.data!.activity.operations > 0)
  down = false
  job.start()
  await job.settled()
  const activity = job.snapshot().section.data!.activity
  assert.deepEqual([activity.received.count, activity.impliedOpeningBalance], [500, '0.0000000'])
})

test('groups a long period by month', async () => {
  const { activity } = await run({ records: [pay(2, 'A', '5'), pay(24 * 70, 'A', '5')] })
  assert.equal(activity.timeline.unit, 'month')
  assert.deepEqual(activity.timeline.periods.map((row) => row.period), ['2026-03', '2026-01'])
  assert.equal(ledgerOf(idOf(77)), 77)
})

test('tells a new trustline from a new limit by its effect', () => {
  const activity = createActivity('ME', KEY)
  const change = (n: number) => operation(n, { type: 'change_trust', trustor: 'ME', limit: '100', ...TEST })
  activity.addOperations([change(3), change(2), change(1)], true)
  activity.addEffects([
    effect(3, 1, { type: 'trustline_updated', ...TEST }),
    // Another asset's trustline does not count.
    effect(2, 1, { type: 'trustline_created', ...TEST, asset_code: 'OTHER' }),
    effect(1, 1, { type: 'trustline_created', ...TEST }),
  ], true)
  assert.deepEqual(activity.evidence().assetChanges.map((one) => one.created), [false, false, true])
})

test('history that times out is read in smaller pages, to the same totals', async () => {
  const records = [created, ...Array.from({ length: 449 }, (_, i) => pay(i + 2, 'A', '1'))]
  const whole = await run({ records, balance: '451' })
  const { job, limits } = harness({ records, balance: '451', timeouts: 1 })
  job.start()
  await job.settled()
  const { state, section } = job.snapshot()
  assert.equal(state, 'finished')
  assert.ok(limits.includes(50))
  assert.deepEqual(section.data!.activity, whole.activity)
  assert.equal(section.data!.activity.reachedStart, true)
})
