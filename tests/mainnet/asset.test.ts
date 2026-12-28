/** Live checks against public Mainnet Horizon. Run with: npm run test:mainnet */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseAmount } from '../../shared/decimal.ts'
import { createHorizonClient } from '../../server/horizon/client.ts'
import { investigateAsset, LookupError } from '../../server/services/asset.ts'

const get = createHorizonClient()
const issuer = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN'
// A valid key (32 zero bytes) that belongs to no usable account.
const UNUSED_KEY = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF'

test('finds USDC with complete supply data', async () => {
  const report = await investigateAsset(get, { code: 'USDC', issuer })
  assert.equal(report.overview.data?.assetType, 'credit_alphanum4')
  assert.equal(report.supply.coverage.status, 'complete')
  assert.ok(parseAmount(report.supply.data!.total!) > 0n)
  assert.ok(report.supply.coverage.latestLedger)
})

test('reports an unknown code from a real issuer as not found', async () => {
  await assert.rejects(
    investigateAsset(get, { code: 'ZZQQ', issuer }),
    (error) => error instanceof LookupError && error.detail.code === 'asset_not_found',
  )
})

test('reports an unknown asset from the zero key as not found', async () => {
  await assert.rejects(
    investigateAsset(get, { code: 'ZZQQ', issuer: UNUSED_KEY }),
    (error) => error instanceof LookupError && /_not_found$/.test(error.detail.code),
  )
})
