/** Live holder scan of a small asset. Run with: npm run test:mainnet */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseAmount } from '../../shared/decimal.ts'
import { createHorizonClient } from '../../server/horizon/client.ts'
import { createHolderScans } from '../../server/services/holders/registry.ts'

// USDY has about 3,500 trustlines, so a full scan is around 20 requests.
const asset = { code: 'USDY', issuer: 'GAJMPX5NBOG6TQFPQGRABJEEB2YE7RFRLUKJDZAZGAD5GFX4J7TADAZ6' }

test('scans every USDY trustline and reconciles with Horizon', { timeout: 120_000 }, async () => {
  const scans = createHolderScans(createHorizonClient())
  let scan = await scans.start(asset, false)
  while (scan.state === 'running') {
    await new Promise((resolve) => setTimeout(resolve, 250))
    scan = await scans.read(asset)
  }
  assert.ok(scan.state === 'finished', JSON.stringify(scan))
  const { data, coverage } = scan.section
  assert.ok(data)
  assert.equal(coverage.status, 'complete')
  assert.equal(data.duplicatesSkipped, 0)

  const [accounts, pools] = data.reconciliation
  assert.ok(accounts?.reportedCount && accounts.foundCount && pools?.reported)
  assert.ok(Math.abs(accounts.foundCount - accounts.reportedCount) <= 5)
  // Balances move during a scan, so allow a difference below 1%.
  const difference = parseAmount(accounts.difference!)
  assert.ok((difference < 0n ? -difference : difference) * 100n < parseAmount(accounts.reported!))
  console.log('accounts', accounts, 'pools', pools)
})
