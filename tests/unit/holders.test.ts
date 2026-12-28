import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatAmount, sumAmounts } from '../../shared/decimal.ts'
import type { HolderScan } from '../../shared/holders.ts'
import type { Supply } from '../../shared/report.ts'
import { createHorizonClient, HorizonError, type HorizonGet } from '../../server/horizon/client.ts'
import { createLimiter } from '../../server/horizon/limiter.ts'
import type { HorizonAccount } from '../../server/horizon/types.ts'
import { splitKeySpace } from '../../server/services/holders/ranges.ts'
import { createScan, describeAccount, nextPageSize } from '../../server/services/holders/scan.ts'
import { createTally } from '../../server/services/holders/tally.ts'
import { analyseHolders } from '../../server/services/holders/analysis.ts'
import { analyseSupply } from '../../server/services/supply.ts'

const asset = { code: 'TEST', issuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN' }
const assetKey = `${asset.code}:${asset.issuer}`
const CHARS = '234567ABCDEFGHIJKLMNOPQRSTUVWXYZ'

/** Distinct keys spread over the whole key space. Synthetic, for tests only. */
function keyFor(index: number): string {
  let rest = (index * 2_654_435_761) % 2 ** 32
  let key = `G${'ABCD'[rest % 4]}`
  for (rest = Math.floor(rest / 4); key.length < 8; rest = Math.floor(rest / 32)) key += CHARS[rest % 32]
  return key.padEnd(56, 'A')
}

function account(id: string, balance: string, extra: Partial<HorizonAccount> = {}): HorizonAccount {
  return {
    account_id: id,
    balances: [
      { balance: '999.0000000' },
      { balance, asset_code: asset.code, asset_issuer: asset.issuer, is_authorized: true },
    ],
    signers: [{ weight: 1 }],
    thresholds: { med_threshold: 0 },
    ...extra,
  }
}

function supplyOf(trustlines: string, count: number, contracts = '0.0000000'): Supply {
  return analyseSupply({
    asset_type: 'credit_alphanum4',
    asset_code: asset.code,
    asset_issuer: asset.issuer,
    accounts: { authorized: count, authorized_to_maintain_liabilities: 0, unauthorized: 0 },
    balances: { authorized: trustlines, authorized_to_maintain_liabilities: '0', unauthorized: '0' },
    claimable_balances_amount: '0',
    liquidity_pools_amount: '0',
    contracts_amount: contracts,
  }).supply
}

interface World {
  /** Size in bytes that each account adds to a page. */
  weight?: number

  accounts: HorizonAccount[]
  pools?: { id: string; reserves: { asset: string; amount: string }[] }[]
  /** Runs before each page. Throw here to fail the request. */
  before?: (path: string, cursor: string) => void | Promise<void>
  /** Repeats this many already-delivered accounts at the start of each page. */
  overlap?: number
  contracts?: string
  reported?: string
}

/** Pages the way Horizon does: ascending keys strictly above the cursor. */
function harness(world: World, options: { idleMs?: number; recoveryMs?: number[] } = {}) {
  const sorted = world.accounts.toSorted((a, b) => (a.account_id < b.account_id ? -1 : 1))
  const total = sumAmounts(sorted.map((item) => item.balances[1]!.balance))
  const requested: string[] = []
  const limits: number[] = []
  const get: HorizonGet = async (path, params = {}) => {
    const cursor = params.cursor ?? ''
    await world.before?.(path, cursor)
    requested.push(`${path}?${cursor}`)
    limits.push(Number(params.limit))
    const limit = Number(params.limit)
    let records: unknown[]
    if (path === '/accounts') {
      assert.equal(params.asset, assetKey)
      const at = sorted.findIndex((item) => item.account_id > cursor)
      const from = at === -1 ? sorted.length : Math.max(0, at - (world.overlap ?? 0))
      records = sorted.slice(from, from + limit)
    } else {
      records = (world.pools ?? []).filter((pool) => pool.id > cursor).slice(0, limit)
    }
    return {
      body: { _embedded: { records } } as never,
      url: path,
      retries: 0,
      retrievedAt: '2026-12-26T12:00:00.000Z',
      latestLedger: 1,
      size: records.length * (world.weight ?? 0),
    }
  }
  const supply = supplyOf(world.reported ?? total, sorted.length, world.contracts)
  const scan = createScan({
    get,
    limiter: createLimiter({ cooldownMs: 0 }),
    asset,
    readSupply: async () => supply,
    recoveryMs: [],
    ...options,
  })
  return { scan, total, requested, limits }
}

const many = (length: number) =>
  Array.from({ length }, (_, i) => account(keyFor(i), i % 5 === 0 ? '0.0000000' : `${i}.0000001`))

function dataOf(snapshot: HolderScan) {
  assert.ok(snapshot.state !== 'not_started' && snapshot.section.data)
  return snapshot.section.data
}

async function finish(world: World) {
  const { scan: pending, ...rest } = harness(world)
  const scan = await pending
  scan.start()
  await scan.settled()
  const snapshot = scan.snapshot()
  return { scan, snapshot, data: dataOf(snapshot), ...rest }
}

test('key ranges cover the key space in order without gaps', () => {
  for (const trustlines of [0, 50_000, 3_000_000]) {
    const ranges = splitKeySpace(trustlines)
    ranges.forEach((range, i) => {
      assert.equal(range.end, ranges[i + 1]?.cursor ?? null)
      assert.ok(range.end === null || range.cursor < range.end)
    })
    assert.equal(ranges[0]!.cursor, 'GA2')
  }
  assert.equal(splitKeySpace(3_000_000).length, 128)
})

test('reads every page, past 5,000 holders, and counts each account once', async () => {
  const accounts = many(12_345)
  assert.equal(new Set(accounts.map((item) => item.account_id)).size, 12_345)
  const { snapshot, data, total } = await finish({ accounts })
  assert.equal(snapshot.state, 'finished')
  assert.equal(data.trustlinesFound, 12_345)
  assert.equal(data.zeroBalances, 2_469)
  assert.equal(data.positiveHolders, 9_876)
  assert.equal(data.reconciliation[0]!.found, total)
  assert.equal(data.reconciliation[0]!.status, 'match')
  assert.ok(snapshot.state === 'finished' && snapshot.section.coverage.status === 'complete')
  assert.equal(data.holders.length, 50)
  assert.equal(data.holders[0]!.balance, '12344.0000001')
})

test('skips repeated records instead of counting them twice', async () => {
  const { data, total } = await finish({ accounts: many(3_000), overlap: 7 })
  assert.ok(data.duplicatesSkipped > 0)
  assert.equal(data.trustlinesFound, 3_000)
  assert.equal(data.reconciliation[0]!.found, total)
})

test('concentration uses exact sums and both denominators', async () => {
  // 100 accounts of 1 to 100. Total 5,050, plus 5,050 held by contracts.
  const accounts = Array.from({ length: 100 }, (_, i) => account(keyFor(i), `${i + 1}.0000000`))
  const { data } = await finish({ accounts, contracts: '5050.0000000' })
  const summary = data.concentration.map((row) => [row.amount, row.shareOfSupply, row.shareOfTrustlines])
  assert.deepEqual(summary, [
    ['955.0000000', '9.46', '18.91'],
    ['1810.0000000', '17.92', '35.84'],
    ['3775.0000000', '37.38', '74.75'],
  ])
  assert.equal(data.holders[0]!.shareOfSupply, '0.99')
  assert.ok(data.holders.every((holder) => holder.rankConfirmed))
})

test('an asset with few holders reports how many were available', async () => {
  const { data } = await finish({ accounts: [account(keyFor(1), '5'), account(keyFor(2), '0')] })
  assert.equal(data.concentration[2]!.accounts, 1)
  assert.equal(data.concentration[2]!.shareOfSupply, '100.00')
})

test('an asset with no holders finishes empty without dividing by zero', async () => {
  const { snapshot, data } = await finish({ accounts: [] })
  assert.equal(snapshot.state, 'finished')
  assert.equal(data.holders.length, 0)
  assert.equal(data.concentration[0]!.shareOfSupply, null)
})

test('shows a mismatch against Horizon exactly', async () => {
  const { data } = await finish({ accounts: [account(keyFor(1), '10')], reported: '10.0000003' })
  assert.equal(data.reconciliation[0]!.status, 'difference')
  assert.equal(data.reconciliation[0]!.difference, '-0.0000003')
})

test('a pause keeps partial results and resume continues without repeats', async () => {
  let pages = 0
  const world: World = { accounts: many(9_000), before: () => void (++pages === 15 && scan.pause()) }
  const { scan: pending, requested, total } = harness(world)
  const scan = await pending
  scan.start()
  await scan.settled()

  const partial = scan.snapshot()
  const found = dataOf(partial).trustlinesFound
  assert.equal(partial.state, 'paused')
  assert.ok(partial.state === 'paused' && partial.section.coverage.status === 'partial')
  assert.ok(found > 0 && found < 9_000)
  assert.equal(dataOf(partial).reconciliation[0]!.status, 'incomplete')

  scan.start()
  await scan.settled()
  assert.equal(scan.state, 'finished')
  assert.equal(dataOf(scan.snapshot()).trustlinesFound, 9_000)
  assert.equal(dataOf(scan.snapshot()).reconciliation[0]!.found, total)
  assert.equal(new Set(requested).size, requested.length)
})

test('settles only the ranks that unread balances cannot change', async () => {
  // One account holds most of the supply. The last key range always fails.
  const big = account(`GA3${'A'.repeat(53)}`, '1000')
  const small = account(`GA4${'A'.repeat(53)}`, '1')
  const unread = account(`GD3${'A'.repeat(53)}`, '20')
  const { snapshot, data } = await finish({
    accounts: [big, small, unread],
    before: (_path, cursor) => {
      if (cursor.startsWith('GD')) throw new HorizonError('upstream', 'Horizon returned HTTP 503.', '', 2)
    },
  })
  assert.ok(snapshot.state === 'paused' && snapshot.pauseReason === 'errors')
  assert.match(snapshot.section.coverage.errors.join(' '), /1 key ranges.*503/)
  assert.deepEqual(data.holders.map((holder) => holder.rankConfirmed), [true, false])
  assert.equal(data.concentration[0]!.shareOfSupply, '98.04')
  assert.equal(data.concentration[0]!.maxShareOfSupply, '100.00')
})

test('stops after repeated failures and can recover', async () => {
  let down = true
  const { scan: pending } = harness({
    accounts: many(2_000),
    before: () => {
      if (down) throw new HorizonError('network', 'Could not connect to Horizon.', '', 2)
    },
  })
  const scan = await pending
  scan.start()
  await scan.settled()
  assert.equal(scan.state, 'paused')
  down = false
  scan.start()
  await scan.settled()
  assert.equal(scan.state, 'finished')
  assert.equal(dataOf(scan.snapshot()).trustlinesFound, 2_000)
})

test('an outage part-way changes nothing in the result', async () => {
  const whole = await finish({ accounts: many(3_000), pools: [] })
  for (const from of [0, 7, 25]) {
    let calls = 0
    const { scan: pending, requested } = harness({
      accounts: many(3_000),
      pools: [],
      before: () => {
        const call = calls++
        if (call >= from && call < from + 12) throw new HorizonError('network', 'Could not connect to Horizon.', '', 2)
      },
    }, { recoveryMs: [1, 1, 1, 1, 1, 1, 1, 1] })
    const scan = await pending
    scan.start()
    await scan.settled()
    const snapshot = scan.snapshot()
    assert.ok(snapshot.state === 'finished')
    assert.deepEqual(dataOf(snapshot), whole.data)
    assert.deepEqual([snapshot.section.coverage.status, snapshot.section.coverage.errors], ['complete', []])
    assert.equal(new Set(requested).size, requested.length)
  }
})

test('an unreadable amount never causes earlier records to be recounted', async () => {
  const accounts = Array.from({ length: 5 }, (_, i) => account(`GA${CHARS[i]}`.padEnd(56, 'A'), '1'))
  const { scan: pending } = harness({ accounts, reported: '5' })
  accounts[3]!.balances[1]!.balance = 'broken'
  const scan = await pending
  scan.start()
  await scan.settled()
  assert.equal(scan.state, 'paused')
  assert.equal(dataOf(scan.snapshot()).trustlinesFound, 3)
})

test('pauses when nobody is watching', async () => {
  const { scan: pending } = harness(
    { accounts: many(9_000), before: () => new Promise((resolve) => setTimeout(resolve, 5)) },
    { idleMs: 10 },
  )
  const scan = await pending
  scan.start()
  await scan.settled()
  const snapshot = scan.snapshot()
  assert.ok(snapshot.state === 'paused' && snapshot.pauseReason === 'idle')
})

test('lists pools separately from accounts', async () => {
  const { data } = await finish({
    accounts: [account(keyFor(1), '10')],
    pools: [
      { id: 'aa', reserves: [{ asset: 'native', amount: '1' }, { asset: assetKey, amount: '3' }] },
      { id: 'bb', reserves: [{ asset: assetKey, amount: '4' }, { asset: 'EURC:GX', amount: '1' }] },
    ],
  })
  assert.deepEqual(data.pools.largest.map((pool) => [pool.id, pool.pairedWith, pool.balance]), [
    ['bb', 'EURC', '4.0000000'],
    ['aa', 'XLM', '3.0000000'],
  ])
  assert.equal(data.holders.length, 1)
})

test('describes account controls from signers and authorization', () => {
  const describe = (extra: Partial<HorizonAccount>) =>
    describeAccount(account(keyFor(1), '1', extra), asset)!.holder()
  assert.equal(describe({}).cannotSign, false)
  assert.equal(describe({ signers: [{ weight: 0 }] }).cannotSign, true)
  assert.equal(
    describe({ signers: [{ weight: 1 }, { weight: 1 }], thresholds: { med_threshold: 3 } }).cannotSign,
    true,
  )
  assert.equal(describeAccount(account(keyFor(1), '1', { balances: [{ balance: '5' }] }), asset), null)
})

test('tally ranks by exact balance and groups by size', () => {
  const tally = createTally<string>(2)
  tally.add('9007199254740993.0000001', () => 'a')
  tally.add('9007199254740993.0000002', () => 'b')
  tally.add('0.5', () => 'c')
  tally.add('1', () => 'd')
  tally.add('10', () => 'e')
  assert.deepEqual(tally.largest.map((entry) => entry.item), ['b', 'a'])
  assert.deepEqual([0, 1, 2].map((i) => tally.bands[i]?.count), [1, 1, 1])
  assert.equal(formatAmount(tally.sum), '18014398509481997.5000003')
})

test('the limiter bounds requests, slows on failure and recovers', async () => {
  const limiter = createLimiter({ start: 4, max: 5, cooldownMs: 0 })
  let active = 0
  let peak = 0
  await Promise.all(
    Array.from({ length: 60 }, async () => {
      await limiter.acquire()
      peak = Math.max(peak, ++active)
      await new Promise((resolve) => setImmediate(resolve))
      active--
      limiter.release(true)
    }),
  )
  assert.equal(peak, 5)
  await limiter.acquire()
  limiter.release(false)
  assert.equal(limiter.limit, 2)
})

test('a page that arrives after client retries slows the scan', async () => {
  let calls = 0
  const get = createHorizonClient({
    backoffMs: 1,
    limitBackoffMs: 1,
    fetch: async () =>
      ++calls === 1
        ? new Response('', { status: 429 })
        : new Response(JSON.stringify({ _embedded: { records: [] } })),
  })
  const limiter = createLimiter({ start: 4, cooldownMs: 60_000 })
  const scan = await createScan({ get, limiter, asset, readSupply: async () => supplyOf('0', 0) })
  scan.start()
  await scan.settled()
  const snapshot = scan.snapshot()
  assert.ok(snapshot.state === 'finished' && snapshot.section.coverage.retries === 1)
  assert.ok(limiter.limit < 4)
})

test('shares of supply are withheld when a supply location is missing', async () => {
  const supply = { ...supplyOf('100.0000000', 1), denominator: null }
  const tally = createTally<never>(50)
  tally.add('100.0000000', () => ({ account: 'GA' }) as never)
  const data = analyseHolders({
    accounts: tally, pools: createTally<never>(50), accountsComplete: false, poolsComplete: true,
    duplicatesSkipped: 0, startSupply: supply, latestSupply: supply,
  })
  assert.equal(data.denominators.supply, null)
  assert.deepEqual([data.concentration[0]!.shareOfSupply, data.concentration[0]!.maxShareOfSupply, data.holders[0]!.shareOfSupply], [null, null, null])
  // Trustline totals were all returned, so that share still stands.
  assert.equal(data.concentration[0]!.shareOfTrustlines, '100.00')
})

test('pages shrink for large accounts, and still read every one once', async () => {
  assert.deepEqual([1_000, 30_000, 140_000, 400_000].map((each) => nextPageSize(each * 50, 50)), [200, 50, 50, 20])
  for (const [weight, sizes] of [[1_000, [50, 200]], [140_000, [50]], [400_000, [20, 50]]] as const) {
    // Counts that end a range exactly on a page boundary are the risky ones.
    for (const count of [50, 200, 1_000, 1_237]) {
      const { data, total, limits, snapshot } = await finish({ accounts: many(count), weight })
      assert.equal(data.trustlinesFound, count, `${weight} ${count}`)
      assert.equal(data.reconciliation[0]!.found, total)
      assert.ok(snapshot.state === 'finished' && snapshot.section.coverage.status === 'complete')
      assert.ok(limits.every((limit) => limit === 200 || (sizes as readonly number[]).includes(limit)))
    }
  }
  const { limits } = await finish({ accounts: many(5_000), weight: 400_000 })
  assert.ok(limits.filter((limit) => limit === 20).length > 200)
})

test('a page that times out is asked for again in a smaller size', async () => {
  let failures = 0
  const world: World = { accounts: many(2_000), weight: 1_000 }
  const { scan: pending, limits, total } = harness({ ...world, before: (path, cursor) => {
    if (path === '/accounts' && cursor.length > 3 && failures < 1 && ++failures) throw new HorizonError('timeout', 'Late.', '', 2)
  } })
  const scan = await pending
  scan.start()
  await scan.settled()
  assert.equal(dataOf(scan.snapshot()).reconciliation[0]!.found, total)
  assert.equal(scan.state, 'finished')
  assert.ok(limits.filter((limit) => limit === 50).length > 4)
})

test('a record that could not be read keeps the scan from being complete', async () => {
  const accounts = [account(keyFor(1), '5'), account(keyFor(2), '3')]
  const { scan: pending } = harness({ accounts, reported: '8' })
  accounts[1]!.balances[1]!.asset_code = 'OTHER'
  const scan = await pending
  scan.start()
  await scan.settled()
  const snapshot = scan.snapshot()
  assert.ok(snapshot.state === 'finished' && snapshot.section.coverage.status === 'partial')
  assert.match(snapshot.section.coverage.errors.join(' '), /1 records did not show a balance/)
  const data = dataOf(snapshot)
  assert.equal(data.reconciliation[0]!.status, 'incomplete')
  // Three units are unaccounted for, which cannot displace the holder of five.
  assert.deepEqual([data.holders[0]!.rankConfirmed, data.concentration[0]!.maxShareOfSupply], [true, '100.00'])
})
