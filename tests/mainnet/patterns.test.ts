/** Live pattern analysis. Run with: npm run test:mainnet */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseAmount } from '../../shared/decimal.ts'
import { createHorizonClient } from '../../server/horizon/client.ts'
import { createLimiter } from '../../server/horizon/limiter.ts'
import type { HorizonOperation } from '../../server/horizon/types.ts'
import { getAssetRecord } from '../../server/services/asset.ts'
import { createScan } from '../../server/services/holders/scan.ts'
import { createPatternJob } from '../../server/services/patterns/job.ts'
import { analyseSupply } from '../../server/services/supply.ts'

test('finds and verifies patterns in USDY from real records', { timeout: 180_000 }, async () => {
  const get = createHorizonClient()
  const limiter = createLimiter()
  const asset = { code: 'USDY', issuer: 'GAJMPX5NBOG6TQFPQGRABJEEB2YE7RFRLUKJDZAZGAD5GFX4J7TADAZ6' }
  const readSupply = async () => analyseSupply((await getAssetRecord(get, asset)).record).supply
  const scan = await createScan({ get, limiter, asset, readSupply })
  scan.start()
  await scan.settled()

  const job = createPatternJob({ get, limiter, asset, supply: await readSupply(), holders: scan.snapshot(), trading: null })
  job.start()
  await job.settled()
  const { state, section } = job.snapshot()
  assert.equal(state, 'finished')
  const data = section.data!
  assert.equal(data.inputs.holders, 'complete')
  assert.equal(data.checks.find((check) => check.id === 'large-trades')!.outcome, 'not_checked')

  const { cited, verified, failed } = data.verification
  console.log(`${data.findings.length} findings, ${verified} of ${cited} cited operations read back`)
  assert.ok(cited > 0)
  assert.equal(verified + failed, cited)
  assert.ok(verified >= cited * 0.9)

  // Independent check: the transfer a finding cites really has its amount and parties.
  const transfer = data.findings.find((finding) => finding.id === 'large-transfers')!.items[0]!
  const { body } = await get<HorizonOperation>(`/operations/${transfer.evidence[0]!.operation}`)
  assert.equal(body.transaction_successful, true)
  assert.deepEqual([body.from, body.to], transfer.accounts)
  assert.equal(parseAmount(body.amount!), parseAmount(transfer.measurements[0]!.value.replaceAll(',', '')))
})
