/** Live checks of older order-book history on busier assets. Run with: npm run test:mainnet */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHorizonClient, type HorizonGet } from '../../server/horizon/client.ts'
import { createLimiter } from '../../server/horizon/limiter.ts'
import type { HorizonAssetRef, HorizonPage } from '../../server/horizon/types.ts'
import { createTradingJob } from '../../server/services/trading/job.ts'

const megabytes = (bytes: number) => Number((bytes / 1e6).toFixed(1))
const heap = () => {
  globalThis.gc?.()
  return process.memoryUsage().heapUsed
}

async function measure(job: ReturnType<typeof createTradingJob>, act: () => void) {
  const before = heap()
  const start = Date.now()
  let peak = before
  const watch = setInterval(() => (peak = Math.max(peak, process.memoryUsage().heapUsed)), 100)
  act()
  await job.settled()
  clearInterval(watch)
  const { state, section } = job.snapshot()
  const data = section.data!
  return {
    state, data, coverage: section.coverage,
    report: {
      seconds: Math.round((Date.now() - start) / 1000), requests: section.coverage.pages, retries: section.coverage.retries, errors: section.coverage.errors,
      pairs: data.pairsTraded, orderBook: data.orderBook, matches: job.orderBook().matches.length,
      heldMB: megabytes(heap() - before), peakMB: megabytes(peak - before),
    },
  }
}

test('USDY: reads older order-book trades within the page budget', { timeout: 280_000 }, async () => {
  const asset = { code: 'USDY', issuer: 'GAJMPX5NBOG6TQFPQGRABJEEB2YE7RFRLUKJDZAZGAD5GFX4J7TADAZ6' }
  const job = createTradingJob({ get: createHorizonClient(), limiter: createLimiter(), asset })
  const { state, data, report } = await measure(job, () => job.start())
  console.log(JSON.stringify(report))
  assert.equal(state, 'finished')
  assert.ok(data.orderBook.pages > 0 && data.orderBook.pages <= 300)
  assert.equal(data.orderBook.pairsComplete === data.orderBook.pairs, job.orderBook().unread.length === 0)
})

/**
 * AQUA has more pairs than one test should scan, so this keeps real trades but narrows discovery to
 * two of its busiest. Neither can be read in full with one budget.
 */
test('AQUA: stops at the page budget, reports partial, and continues on request', { timeout: 280_000 }, async () => {
  const asset = { code: 'AQUA', issuer: 'GBNZILSTVQZ4R7IKQDGHYGY2QXL5QOFJYQMXPKWRRM5PAV7Y4M67AQUA' }
  const keep = ['native', 'USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN']
  const live = createHorizonClient()
  let olderPages = 0
  const get: HorizonGet = async <T>(path: string, params: Record<string, string> = {}) => {
    const narrowed = (records: unknown[]) => ({
      body: { _embedded: { records } } as HorizonPage<unknown> as T, url: path, retries: 0, retrievedAt: new Date().toISOString(), latestLedger: null,
    })
    if (path === '/liquidity_pools') return narrowed(keep.map((key) => ({ id: key, reserves: [{ asset: key }, { asset: `${asset.code}:${asset.issuer}` }] })))
    if (path === '/offers' || path.endsWith('/effects')) return narrowed([] as HorizonAssetRef[])
    if (params.trade_type) olderPages++
    return live<T>(path, params)
  }
  const pages = 40
  const job = createTradingJob({ get, limiter: createLimiter(), asset, olderPages: pages })
  const first = await measure(job, () => job.start())
  console.log(JSON.stringify(first.report))
  assert.equal(first.state, 'finished')
  assert.deepEqual([first.data.orderBook.pages, olderPages, job.orderBook().unread.length], [pages, pages, 2])
  assert.match(first.coverage.resourceLimits.join(' '), /older order-book trades that were not read/)
  const reached = new Map(job.orderBook().unread.map((one) => [one.code, one.from!]))

  const second = await measure(job, () => job.readOlder())
  console.log(JSON.stringify(second.report))
  assert.equal(second.data.orderBook.pages, pages * 2)
  assert.ok(job.orderBook().unread.every((one) => one.from! < reached.get(one.code)!))
  assert.equal(second.data.orderBook.trades - first.data.orderBook.trades, pages * 200)
})
