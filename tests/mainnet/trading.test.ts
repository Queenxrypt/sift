/** Live trading scan of a small asset. Run with: npm run test:mainnet */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHorizonClient } from '../../server/horizon/client.ts'
import { createLimiter } from '../../server/horizon/limiter.ts'
import { createTradingJob } from '../../server/services/trading/job.ts'

const asset = { code: 'CLPX', issuer: 'GDYSPBVZHPQTYMGSYNOHRZQNLB3ZWFVQ2F7EP7YBOLRGD42XIC3QUX5G' }

test('finds and measures CLPX trading pairs', { timeout: 240_000 }, async () => {
  const job = createTradingJob({ get: createHorizonClient(), limiter: createLimiter(), asset })
  job.start()
  await job.settled()
  const snapshot = job.snapshot()
  const { data, coverage } = snapshot.section
  assert.equal(snapshot.state, 'finished', JSON.stringify(coverage))
  assert.ok(data)
  assert.equal(data.pairsRead, data.pairsFound)
  const xlm = data.pairs.find((pair) => pair.key === 'native')
  assert.ok(xlm && xlm.trades > 1_000 && xlm.totalsComplete && !xlm.detail.complete)
  assert.ok(data.pairs.every((pair) => pair.lastTradeAt))
  assert.equal(data.detail.kinds.reduce((sum, row) => sum + row.trades, 0), data.detail.trades)
  console.log(JSON.stringify({
    requests: coverage.pages, errors: coverage.errors, limits: coverage.resourceLimits,
    found: data.pairsFound, traded: data.pairsTraded, totals: data.totals, detail: data.detail,
    discovery: data.discovery.map((row) => [row.source, row.records, row.pairs, row.newPairs, row.failed]),
    top: data.pairs.slice(0, 6).map((pair) => [pair.code, pair.trades, pair.volume, pair.sources.join()]),
  }, null, 1))
})
