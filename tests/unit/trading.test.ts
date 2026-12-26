import assert from 'node:assert/strict'
import { test } from 'node:test'
import { HorizonError, type HorizonGet } from '../../server/horizon/client.ts'
import { createLimiter } from '../../server/horizon/limiter.ts'
import type { HorizonTrade } from '../../server/horizon/types.ts'
import { assetKeyOf, classifyTrade, counterpart, kindFromOperation } from '../../server/services/trading/classify.ts'
import { createTradingJob } from '../../server/services/trading/job.ts'
import { createStats, thirtyDayStart } from '../../server/services/trading/stats.ts'

const ISSUER = 'GAJMPX5NBOG6TQFPQGRABJEEB2YE7RFRLUKJDZAZGAD5GFX4J7TADAZ6'
const asset = { code: 'TEST', issuer: ISSUER }
const TEST = `TEST:${ISSUER}`
const EURC = `EURC:${ISSUER}`
const LONG = `LONGCODE:${ISSUER}`
const NOW = new Date('2026-12-26T12:00:00Z')

const ref = (key: string) => {
  const [code = '', issuer] = key.split(':')
  return key === 'native'
    ? { asset_type: 'native' }
    : { asset_type: code.length > 4 ? 'credit_alphanum12' : 'credit_alphanum4', asset_code: code, asset_issuer: issuer }
}

interface TradeSpec {
  op: number
  counter: string
  base?: string
  amount?: string
  day?: string
  pool?: boolean
  /** A real taker offer ID, as when part of an offer stays open. */
  takerOffer?: string
  taker?: string
  maker?: string
}

/** Trade records in the shape Horizon returns. Synthetic, for tests only. */
function trade(spec: TradeSpec): HorizonTrade {
  const side = (name: 'base' | 'counter', key: string) =>
    Object.fromEntries(Object.entries(ref(key)).map(([field, value]) => [`${name}_${field}`, value]))
  return {
    id: `${spec.op}-0`,
    paging_token: `${spec.op}-0`,
    ledger_close_time: `${spec.day ?? '2026-12-20'}T10:00:00Z`,
    trade_type: spec.pool ? 'liquidity_pool' : 'orderbook',
    base_is_seller: false,
    base_offer_id: spec.takerOffer ?? String((1n << 62n) + BigInt(spec.op)),
    base_account: spec.taker ?? 'TAKER',
    base_amount: spec.amount ?? '1.0000000',
    counter_amount: '2.0000000',
    ...(spec.pool ? {} : { counter_offer_id: '5', counter_account: spec.maker ?? 'MAKER' }),
    ...side('base', spec.base ?? TEST),
    ...side('counter', spec.counter),
  } as HorizonTrade
}

const poolEffect = (id: string, sold: string, bought: string) => ({
  paging_token: id,
  type: 'liquidity_pool_trade',
  sold: { asset: sold },
  bought: { asset: bought },
})

interface World {
  selling?: string[]
  buying?: string[]
  pools?: string[]
  trades?: HorizonTrade[]
  days?: { day: string; count: number; volume: string }[]
  effects?: Record<string, { paging_token: string }[]>
  operations?: Record<string, string>
  fail?: (path: string, params: Record<string, string>) => boolean
  missing?: (path: string, params: Record<string, string>) => boolean
}

function harness(world: World) {
  const requested: string[] = []
  const get: HorizonGet = async (path, params = {}) => {
    requested.push(path)
    if (world.fail?.(path, params)) throw new HorizonError('upstream', 'Horizon returned HTTP 503.', path, 2)
    if (world.missing?.(path, params)) throw new HorizonError('not_found', 'Horizon has no such record.', path, 0)
    const limit = Number(params.limit)
    const list = (records: unknown[]) => ({ _embedded: { records } })
    let body: unknown
    const [, root, id, leaf] = path.split('/')
    if (path === '/') body = { history_elder_ledger: 7 }
    else if (root === 'ledgers') body = { closed_at: '2025-11-17T16:25:00Z' }
    else if (root === 'offers') {
      const side = params.selling ? (world.selling ?? []) : (world.buying ?? [])
      const from = params.cursor ? Number(params.cursor) : 0
      body = list(
        side.slice(from, from + limit).map((key, i) => ({
          id: String(from + i + 1),
          paging_token: String(from + i + 1),
          selling: ref(params.selling ? TEST : key),
          buying: ref(params.selling ? key : TEST),
        })),
      )
    } else if (root === 'liquidity_pools') {
      body = list((world.pools ?? []).map((key, i) => ({ id: `p${i}`, reserves: [{ asset: key }, { asset: TEST }] })))
    } else if (root === 'trades') {
      assert.equal(params.base_asset_code, 'TEST')
      assert.equal(params.order, 'desc')
      const key = assetKeyOf({ asset_type: params.counter_asset_type!, asset_code: params.counter_asset_code, asset_issuer: params.counter_asset_issuer })
      const before = params.cursor ? Number(params.cursor.split('-')[0]) : Infinity
      const matches = (world.trades ?? [])
        .filter((item) => assetKeyOf({ asset_type: item.counter_asset_type, asset_code: item.counter_asset_code, asset_issuer: item.counter_asset_issuer }) === key)
        .filter((item) => Number(item.id.split('-')[0]) < before)
        .toSorted((a, b) => Number(b.id.split('-')[0]) - Number(a.id.split('-')[0]))
      body = list(matches.slice(0, limit))
    } else if (root === 'trade_aggregations') {
      const before = params.end_time ? Number(params.end_time) : Infinity
      body = list(
        (world.days ?? [])
          .map((row) => ({ timestamp: String(Date.parse(row.day)), trade_count: String(row.count), base_volume: row.volume, counter_volume: '1' }))
          .filter((row) => Number(row.timestamp) < before)
          .toSorted((a, b) => Number(b.timestamp) - Number(a.timestamp))
          .slice(0, limit),
      )
    } else if (root === 'accounts') {
      assert.equal(leaf, 'effects')
      const before = params.cursor ? Number(params.cursor) : Infinity
      body = list((world.effects?.[id!] ?? []).filter((item) => Number(item.paging_token) < before).slice(0, limit))
    } else if (root === 'operations') body = { type: world.operations?.[id!] ?? 'path_payment_strict_send' }
    else assert.fail(path)
    return { body: body as never, url: path, retries: 0, retrievedAt: NOW.toISOString(), latestLedger: 9 }
  }
  const job = createTradingJob({ get, limiter: createLimiter({ cooldownMs: 0 }), asset, now: NOW })
  return { job, requested }
}

async function run(world: World) {
  const { job, requested } = harness(world)
  job.start()
  await job.settled()
  const snapshot = job.snapshot()
  assert.ok(snapshot.section.data)
  return { job, snapshot, data: snapshot.section.data, coverage: snapshot.section.coverage, requested }
}

const kindsOf = (rows: { kind: string; trades: number }[]) =>
  Object.fromEntries(rows.filter((row) => row.trades > 0).map((row) => [row.kind, row.trades]))

test('classifies a trade only where its own record is conclusive', () => {
  assert.equal(classifyTrade(trade({ op: 1, counter: 'native', pool: true })), 'pool_path')
  assert.equal(classifyTrade(trade({ op: 1, counter: 'native', takerOffer: '1871943155' })), 'offer')
  assert.equal(classifyTrade(trade({ op: 1, counter: 'native' })), 'unchecked')
  assert.equal(kindFromOperation('path_payment_strict_receive'), 'book_path')
  assert.equal(kindFromOperation('manage_buy_offer'), 'offer')
  assert.equal(kindFromOperation('create_passive_sell_offer'), 'offer')
  assert.equal(kindFromOperation('something_new'), 'unchecked')
})

test('finds the other side of an exchange', () => {
  assert.equal(counterpart(TEST, TEST, 'native'), 'native')
  assert.equal(counterpart(TEST, EURC, TEST), EURC)
  assert.equal(counterpart(TEST, EURC, 'native'), null)
  assert.equal(counterpart(TEST, `TEST:OTHER`, 'native'), null)
})

test('merges pairs from offers, pools and account history', async () => {
  const { snapshot, data } = await run({
    selling: ['native', 'native'],
    buying: [LONG],
    pools: ['native'],
    trades: [trade({ op: 10, counter: 'native', pool: true }), trade({ op: 4, counter: EURC, pool: true })],
    // EURC has no offers or pool today. Only the taker's own history shows it.
    effects: { TAKER: [poolEffect('9', EURC, TEST)] },
  })
  assert.equal(snapshot.state, 'finished')
  assert.equal(data.pairsFound, 3)
  assert.equal(data.pairsTraded, 2)
  const xlm = data.pairs.find((pair) => pair.key === 'native')!
  assert.deepEqual([xlm.openOffers, xlm.pools, xlm.sources.toSorted()], [2, 1, ['offers', 'pools']])
  assert.deepEqual(data.pairs.find((pair) => pair.key === EURC)!.sources, ['accounts'])
  assert.deepEqual(data.untraded, { count: 1, examples: ['LONGCODE'] })
  assert.equal(data.discovery.find((row) => row.source === 'accounts')!.newPairs, 1)
  assert.equal(data.historyStart, '2025-11-17')
})

test('follows offer pages to the end', async () => {
  const buying = Array.from({ length: 450 }, (_, i) => `C${i}:${ISSUER}`)
  const { data } = await run({ buying })
  assert.equal(data.pairsFound, 450)
  assert.equal(data.discovery[0]!.records, 450)
})

test('keeps path payments apart from offers', async () => {
  const { data, requested } = await run({
    pools: ['native', EURC],
    trades: [
      trade({ op: 1, counter: 'native', pool: true, amount: '5' }),
      trade({ op: 2, counter: 'native', amount: '7' }),
      trade({ op: 3, counter: 'native', amount: '11' }),
      trade({ op: 5, counter: 'native', amount: '13', takerOffer: '99' }),
      // The same path payment enters through one pair and leaves by another.
      trade({ op: 2, counter: EURC, amount: '7' }),
    ],
    operations: { 2: 'path_payment_strict_send', 3: 'manage_sell_offer' },
  })
  assert.deepEqual(kindsOf(data.detail.kinds), { offer: 2, book_path: 2, pool_path: 1 })
  assert.equal(data.detail.kinds.find((row) => row.kind === 'offer')!.volume, '24.0000000')
  assert.equal(data.detail.kinds.find((row) => row.kind === 'book_path')!.volume, '14.0000000')
  assert.equal(requested.filter((path) => path === '/operations/2').length, 1)
  assert.equal(data.largest[0]!.kind, 'offer')
})

test('leaves a trade unchecked when its operation cannot be read', async () => {
  const { snapshot, data, coverage } = await run({
    pools: ['native'],
    trades: [trade({ op: 2, counter: 'native' })],
    fail: (path) => path.startsWith('/operations'),
  })
  assert.equal(snapshot.state, 'finished')
  assert.deepEqual(kindsOf(data.detail.kinds), { unchecked: 1 })
  assert.match(coverage.errors.join(' '), /1 operations could not be checked/)
})

test('sums volume exactly and separates the last 30 days', async () => {
  const { data } = await run({
    pools: ['native'],
    trades: [
      trade({ op: 3, counter: 'native', pool: true, amount: '922337203685.4775807', day: '2026-12-26' }),
      trade({ op: 2, counter: 'native', pool: true, amount: '0.0000001', day: '2026-11-27' }),
      trade({ op: 1, counter: 'native', pool: true, amount: '0.1', day: '2026-11-26' }),
    ],
  })
  assert.equal(data.totals.volume, '922337203685.5775808')
  assert.equal(data.totals.trades30d, 2)
  assert.equal(data.totals.volume30d, '922337203685.4775808')
  assert.deepEqual(data.months.map((row) => [row.month, row.trades]), [['2026-12', 1], ['2026-11', 2]])
  assert.equal(data.pairs[0]!.counterVolume, '6.0000000')
  assert.equal(thirtyDayStart(NOW), '2026-11-27')
})

test('counts makers and takers', async () => {
  const { data } = await run({
    pools: ['native'],
    trades: [
      trade({ op: 1, counter: 'native', taker: 'A', maker: 'B', takerOffer: '9' }),
      trade({ op: 2, counter: 'native', taker: 'A', pool: true }),
      trade({ op: 3, counter: 'native', taker: 'C', maker: 'C', takerOffer: '9' }),
    ],
  })
  const rows = Object.fromEntries(data.accounts.map((row) => [row.account, [row.trades, row.asMaker]]))
  assert.deepEqual(rows, { A: [2, 0], B: [1, 1], C: [1, 1] })
})

const busy = Array.from({ length: 1_300 }, (_, i) => trade({ op: i + 1, counter: 'native', pool: true }))
const days = Array.from({ length: 250 }, (_, i) => ({
  day: new Date(Date.parse('2026-12-26') - i * 86_400_000).toISOString().slice(0, 10),
  count: 10,
  volume: '1.5',
}))

test('uses daily totals for the full history of a busy pair', async () => {
  const { data, coverage } = await run({ pools: ['native'], trades: busy, days })
  const pair = data.pairs[0]!
  assert.equal(pair.trades, 2_500)
  assert.equal(pair.volume, '375.0000000')
  assert.equal(pair.trades30d, 300)
  assert.deepEqual([pair.detail.trades, pair.detail.complete, pair.totalsComplete], [1_000, false, true])
  assert.match(coverage.resourceLimits.join(' '), /latest 1000 trades/)
})

test('marks totals incomplete when the full history cannot be read', async () => {
  const { snapshot, data } = await run({
    pools: ['native'],
    trades: busy,
    days,
    fail: (path, params) => path === '/trade_aggregations' && Boolean(params.end_time),
  })
  assert.ok(snapshot.state === 'paused' && snapshot.pauseReason === 'errors')
  assert.equal(data.pairs[0]!.totalsComplete, false)
  // Half-read daily totals are not shown as if they were the whole.
  assert.equal(data.pairs[0]!.trades, 1_000)
  assert.equal(data.pairsRead, 0)
})

test('reads both kinds of trade effect, two pages deep', async () => {
  const other = (id: number) => ({ paging_token: String(id), type: 'account_credited' })
  const page = Array.from({ length: 200 }, (_, i) => other(1_000 - i))
  const { data, coverage, requested } = await run({
    pools: ['native'],
    trades: [trade({ op: 1, counter: 'native', pool: true })],
    effects: {
      TAKER: [
        ...page,
        poolEffect('500', TEST, EURC),
        { paging_token: '499', type: 'trade', sold_asset_type: 'credit_alphanum12', sold_asset_code: 'LONGCODE', sold_asset_issuer: ISSUER, bought_asset_type: 'credit_alphanum4', bought_asset_code: 'TEST', bought_asset_issuer: ISSUER } as never,
        poolEffect('498', EURC, 'native'),
      ],
    },
  })
  assert.deepEqual(data.untraded.examples.toSorted(), ['EURC', 'LONGCODE'])
  assert.equal(requested.filter((path) => path === '/accounts/TAKER/effects').length, 2)
  assert.deepEqual(coverage.errors, [])
})

test('reports accounts that cannot be read at all', async () => {
  const { snapshot, coverage } = await run({ fail: (path) => path.startsWith('/accounts') })
  assert.equal(snapshot.state, 'finished')
  assert.match(coverage.errors.join(' '), /1 accounts/)
})

test('an asset with no market finishes empty and never claims completeness', async () => {
  const { snapshot, data, coverage } = await run({})
  assert.equal(snapshot.state, 'finished')
  assert.deepEqual([data.pairsFound, data.totals.trades, data.months.length], [0, 0, 0])
  assert.equal(coverage.status, 'partial')
})

test('stops when a source is down, then resumes without double counting', async () => {
  let down = true
  const { job } = harness({
    selling: ['native', 'native'],
    pools: ['native'],
    trades: busy.slice(0, 500),
    fail: (path, params) => down && (path === '/offers' || (path === '/trades' && Boolean(params.cursor))),
  })
  job.start()
  await job.settled()
  assert.equal(job.state, 'paused')
  assert.equal(job.snapshot().section.data!.discovery[0]!.complete, false)
  down = false
  job.start()
  await job.settled()
  const data = job.snapshot().section.data!
  assert.equal(job.state, 'finished')
  assert.equal(data.pairs[0]!.trades, 500)
  assert.equal(data.pairs[0]!.openOffers, 2)
})

test('treats a 404 for a pair as no recorded trades', async () => {
  const { snapshot, data, coverage } = await run({
    selling: ['native', LONG],
    trades: [trade({ op: 1, counter: 'native', pool: true })],
    missing: (path, params) => path === '/trades' && params.counter_asset_code === 'LONGCODE',
  })
  assert.equal(snapshot.state, 'finished')
  assert.deepEqual([data.pairsRead, data.untraded.examples], [2, ['LONGCODE']])
  assert.deepEqual(coverage.errors, [])
})

test('stats track the first and last day whatever the order', () => {
  const stats = createStats('2026-12-01')
  stats.add('2026-12-05', 1, 1n, 1n)
  stats.add('2026-10-01', 2, 1n, 1n)
  assert.deepEqual([stats.firstDay, stats.lastDay, stats.trades30d], ['2026-10-01', '2026-12-05', 1])
})
