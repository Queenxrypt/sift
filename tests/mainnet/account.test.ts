/** Live account investigations. Run with: npm run test:mainnet */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHorizonClient } from '../../server/horizon/client.ts'
import { createLimiter } from '../../server/horizon/limiter.ts'
import type { HorizonAccount, HorizonPage } from '../../server/horizon/types.ts'
import { createAccountJob } from '../../server/services/account/job.ts'

const get = createHorizonClient()
const limiter = createLimiter()
const asset = { code: 'USDC', issuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN' }

async function investigate(account: string) {
  const job = createAccountJob({ get, limiter, asset, account })
  job.start()
  await job.settled()
  const snapshot = job.snapshot()
  assert.equal(snapshot.state, 'finished', JSON.stringify(snapshot.section.coverage))
  return snapshot.section.data!
}

test('accounts read from creation reconcile exactly with their balance', { timeout: 120_000 }, async () => {
  const root = await get<{ history_elder_ledger: number }>('/')
  const pages = await Promise.all(
    ['GA5', 'GBK', 'GCM', 'GDT'].map((cursor) =>
      get<HorizonPage<HorizonAccount & { sequence: string }>>('/accounts', {
        asset: `${asset.code}:${asset.issuer}`,
        limit: '100',
        cursor,
      }),
    ),
  )
  // A sequence number starts at the creation ledger, so this picks accounts
  // young enough for Horizon to have kept their whole life.
  const young = pages
    .flatMap((page) => page.body._embedded.records)
    .filter((record) => Number(BigInt(record.sequence) >> 32n) > root.body.history_elder_ledger)
    .filter((record) => record.balances.some((line) => line.asset_code === 'USDC' && Number(line.balance) > 1))
    .slice(0, 8)
  assert.ok(young.length > 0)
  const results = await Promise.all(young.map((record) => investigate(record.account_id)))
  const whole = results.filter((data) => data.creation && data.activity.reachedStart)
  console.log(`${whole.length} of ${results.length} accounts were read from creation`)
  assert.ok(whole.length > 0)
  for (const data of whole) assert.equal(data.activity.impliedOpeningBalance, '0.0000000', data.account)
})

test('investigates the USDC issuer', { timeout: 60_000 }, async () => {
  const data = await investigate(asset.issuer)
  assert.equal(data.isIssuer, true)
  assert.ok(data.profile!.signers.length > 1)
  assert.equal(data.activity.impliedOpeningBalance, null)
})
