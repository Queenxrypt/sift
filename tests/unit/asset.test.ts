import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHorizonClient, HorizonError } from '../../server/horizon/client.ts'
import type { HorizonAsset } from '../../server/horizon/types.ts'
import { investigateAsset, LookupError } from '../../server/services/asset.ts'

const asset = { code: 'USDC', issuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN' }

// Recorded from Mainnet Horizon at ledger 66199309. Used only by these tests.
const record: HorizonAsset = {
  asset_type: 'credit_alphanum4',
  asset_code: asset.code,
  asset_issuer: asset.issuer,
  num_claimable_balances: 2009,
  num_liquidity_pools: 924,
  num_contracts: 47767,
  accounts: { authorized: 2650682, authorized_to_maintain_liabilities: 1, unauthorized: 0 },
  claimable_balances_amount: '33602.4630348',
  liquidity_pools_amount: '954940.1565961',
  contracts_amount: '131436739.8166060',
  balances: {
    authorized: '325014175.8864476',
    authorized_to_maintain_liabilities: '979527.0363342',
    unauthorized: '0.0000000',
  },
}

const json = (body: unknown, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers })
const page = (...records: HorizonAsset[]) => json({ _embedded: { records } })

type Reply = () => Response | Promise<Response>
function client(assets: Reply, account: Reply = () => json({ home_domain: 'circle.com' })) {
  return createHorizonClient({
    backoffMs: 1,
    limitBackoffMs: 1,
    timeoutMs: 50,
    fetch: async (url) => (String(url).includes('/assets') ? assets() : account()),
  })
}
const failsWith = (code: string) => (error: unknown) =>
  error instanceof LookupError && error.detail.code === code

test('keeps balance locations separate and totals them exactly', async () => {
  const report = await investigateAsset(client(() => page(record)), asset)
  assert.equal(report.supply.data?.total, '458418985.3590187')
  assert.equal(report.supply.data?.components.length, 6)
  assert.equal(report.supply.coverage.status, 'complete')
  assert.equal(report.issuer.data?.homeDomain, 'circle.com')
})

test('a missing supply field makes coverage partial, not zero', async () => {
  const { contracts_amount: _, ...rest } = record
  const { supply } = await investigateAsset(client(() => page(rest)), asset)
  assert.equal(supply.coverage.status, 'partial')
  assert.match(supply.coverage.errors.join(), /contracts_amount/)
  assert.equal(supply.data?.components.find((row) => row.key === 'contracts')?.amount, null)
})

test('supply that Horizon did not return has no total, rather than zero', async () => {
  const { asset_type, asset_code, asset_issuer } = record
  const bare = await investigateAsset(client(() => page({ asset_type, asset_code, asset_issuer })), asset)
  assert.equal(bare.supply.coverage.status, 'unavailable')
  assert.equal(bare.supply.data?.total, null)
  // A supply that really is zero is still a figure.
  const zero = await investigateAsset(client(() => page({
    ...record, claimable_balances_amount: '0.0000000', liquidity_pools_amount: '0.0000000', contracts_amount: '0.0000000',
    balances: { authorized: '0.0000000', authorized_to_maintain_liabilities: '0.0000000', unauthorized: '0.0000000' },
  })), asset)
  assert.equal(zero.supply.data?.total, '0.0000000')
})

test('distinguishes a missing asset from a missing issuer', async () => {
  await assert.rejects(investigateAsset(client(() => page()), asset), failsWith('asset_not_found'))
  await assert.rejects(
    investigateAsset(client(() => page(), () => json({}, 404)), asset),
    failsWith('issuer_not_found'),
  )
})

test('does not accept a record whose code differs in case', async () => {
  await assert.rejects(
    investigateAsset(client(() => page({ ...record, asset_code: 'usdc' })), asset),
    failsWith('asset_not_found'),
  )
})

test('an issuer failure leaves the asset report intact', async () => {
  const report = await investigateAsset(client(() => page(record), () => json({}, 503)), asset)
  assert.equal(report.issuer.coverage.status, 'unavailable')
  assert.equal(report.issuer.coverage.retries, 2)
  assert.equal(report.supply.coverage.status, 'complete')
})

test('retries temporary failures and records the count', async () => {
  let calls = 0
  const get = client(() => (++calls < 3 ? json({}, 503) : page(record)))
  const response = await get('/assets')
  assert.equal(calls, 3)
  assert.equal(response.retries, 2)
})

test('does not retry client errors', async () => {
  let calls = 0
  const get = client(() => (calls++, json({}, 400)))
  await assert.rejects(get('/assets'), { kind: 'upstream' })
  assert.equal(calls, 1)
})

test('classifies rate limits, connection failures and timeouts', async () => {
  await assert.rejects(client(() => json({}, 429))('/assets'), { kind: 'rate_limited' })
  await assert.rejects(client(() => { throw new TypeError('fetch failed') })('/assets'), { kind: 'network' })
  const hanging = createHorizonClient({
    attempts: 1,
    timeoutMs: 20,
    fetch: (_url, init) =>
      new Promise((_resolve, reject) => {
        // Keeps the event loop alive: AbortSignal.timeout does not.
        const hold = setTimeout(() => {}, 1000)
        init!.signal!.addEventListener('abort', () => {
          clearTimeout(hold)
          reject(init!.signal!.reason)
        })
      }),
  })
  await assert.rejects(hanging('/assets'), { kind: 'timeout' })
})

test('a malformed asset response names what was wrong', async () => {
  const { balances } = record
  const cases: [unknown, RegExp][] = [
    [null, /list of assets/],
    [{}, /list of assets/],
    [{ _embedded: { records: 'none' } }, /list of assets/],
    [{ _embedded: { records: [null] } }, /list of assets/],
    [{ _embedded: { records: [{ ...record, asset_type: undefined }] } }, /asset_type/],
    [{ _embedded: { records: [{ ...record, contracts_amount: 'lots' }] } }, /contracts_amount/],
    [{ _embedded: { records: [{ ...record, balances: { ...balances, authorized: 12 } }] } }, /balances\.authorized/],
    [{ _embedded: { records: [{ ...record, num_contracts: '7' }] } }, /num_contracts/],
  ]
  for (const [body, message] of cases) {
    await assert.rejects(investigateAsset(client(() => json(body)), asset), (error: unknown) =>
      error instanceof HorizonError && error.kind === 'upstream' && message.test(error.message) && error.url.includes('/assets'))
  }
})

test('a malformed issuer response leaves the asset report intact', async () => {
  for (const body of [null, [], { home_domain: { nested: true } }]) {
    const report = await investigateAsset(client(() => page(record), () => json(body)), asset)
    assert.equal(report.issuer.coverage.status, 'unavailable')
    assert.match(report.issuer.coverage.errors.join(), /issuer account/)
    assert.equal(report.supply.coverage.status, 'complete')
  }
})

test('no share is given of a supply with a part missing', async () => {
  const { contracts_amount: _, ...rest } = record
  const { supply } = await investigateAsset(client(() => page(rest)), asset)
  assert.equal(supply.data!.denominator, null)
  assert.ok(supply.data!.components.every((row) => row.share === null))
  assert.match(supply.data!.calculation, /cannot be calculated/)
  const whole = await investigateAsset(client(() => page(record)), asset)
  assert.equal(whole.supply.data!.denominator, whole.supply.data!.total)
})
