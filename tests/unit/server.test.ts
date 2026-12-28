/** The API and the production server, over real HTTP with a fake Horizon. */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { createApi } from '../../server/api.ts'
import { createApp } from '../../server/app.ts'
import { HorizonError, type HorizonGet, type RequestOptions } from '../../server/horizon/client.ts'
import { createVisitorLimit, visitorOf } from '../../server/visitors.ts'

const ISSUER = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN'
const record = (code: string) => ({
  asset_type: 'credit_alphanum4', asset_code: code, asset_issuer: ISSUER,
  accounts: { authorized: 1, authorized_to_maintain_liabilities: 0, unauthorized: 0 },
  balances: { authorized: '5.0000000', authorized_to_maintain_liabilities: '0', unauthorized: '0' },
  claimable_balances_amount: '0', num_claimable_balances: 0, liquidity_pools_amount: '0', num_liquidity_pools: 0, contracts_amount: '0', num_contracts: 0,
})

async function serve(t: TestContext, before: (path: string, options?: RequestOptions) => unknown = () => {}) {
  const requested: [string, RequestOptions | undefined][] = []
  const get: HorizonGet = async (path, params = {}, options) => {
    requested.push([path, options])
    await before(path, options)
    const body = path === '/assets'
      ? { _embedded: { records: [record(params.asset_code!)] } }
      : path === '/' ? { history_elder_ledger: 1 } : path.startsWith('/ledgers') ? { closed_at: '2025-11-17T00:00:00Z' }
      : /^\/accounts\/[^/]+$/.test(path) ? { account_id: path, balances: [], signers: [], thresholds: {} } : { _embedded: { records: [] } }
    return { body: body as never, url: path, retries: 0, retrievedAt: new Date().toISOString(), latestLedger: 1 }
  }
  const root = await mkdtemp(join(tmpdir(), 'sift-test-'))
  await mkdir(join(root, 'assets'))
  await writeFile(join(root, 'index.html'), '<p>SIFT</p>')
  await writeFile(join(root, 'assets', 'clpx-1.json'), '{}')
  const lines: string[] = []
  const api = createApi(get, { log: (line) => lines.push(line) })
  const server = createServer(createApp(api, root)).listen(0, '127.0.0.1')
  await new Promise((resolve) => server.once('listening', resolve))
  t.after(async () => {
    await api.close()
    server.closeAllConnections()
    server.close()
    await rm(root, { recursive: true })
  })
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const call = async (path: string, init?: RequestInit) => {
    const response = await fetch(`${base}${path}`, init)
    return { status: response.status, headers: response.headers, text: await response.text() }
  }
  const job = async (path: string, method = 'GET', code = 'TEST') => {
    const { status, text } = await call(`/api/${path}${path.includes('?') ? '&' : '?'}code=${code}&issuer=${ISSUER}`, { method })
    return { status, body: JSON.parse(text) }
  }
  const until = async (path: string, state: string) => {
    for (let i = 0; i < 200; i++) {
      const { body } = await job(path)
      if (body.state === state) return body
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    throw new Error(`${path} never reached ${state}`)
  }
  return { call, job, until, requested, lines }
}

test('health answers without asking Horizon', async (t) => {
  const { call, requested } = await serve(t)
  const { status, text } = await call('/api/health')
  assert.equal(status, 200)
  const body = JSON.parse(text)
  assert.deepEqual([body.status, body.jobs], ['ok', { running: 0, queued: 0, kept: 0 }])
  assert.equal(requested.length, 0)
})

test('every reply has security headers, and only built files are cached for long', async (t) => {
  const { call } = await serve(t)
  for (const path of ['/', '/api/health', '/missing']) {
    const { headers } = await call(path)
    assert.match(headers.get('content-security-policy')!, /default-src 'none'.*frame-ancestors 'none'/, path)
    assert.equal(headers.get('x-content-type-options'), 'nosniff', path)
  }
  assert.equal((await call('/')).headers.get('cache-control'), 'no-cache')
  const file = await call('/assets/clpx-1.json')
  assert.match(file.headers.get('cache-control')!, /immutable/)
  assert.match(file.headers.get('content-type')!, /application\/json/)
  assert.equal((await call('/..%2f..%2fpackage.json')).status, 404)
  assert.equal((await call('/', { method: 'DELETE' })).status, 405)
  const head = await call('/', { method: 'HEAD' })
  assert.deepEqual([head.status, head.text], [200, ''])
})

test('runs a whole investigation through the API, and logs each job', async (t) => {
  const { job, until, lines, requested } = await serve(t)
  assert.equal((await job('holders')).body.state, 'not_started')
  await job('holders/start', 'POST')
  await job('trading/start', 'POST')
  const holders = await until('holders', 'finished')
  assert.ok(holders.restartAt)
  assert.equal((await until('trading', 'finished')).section.data.orderBook.full, false)
  await job('patterns/start', 'POST')
  const patterns = await until('patterns', 'finished')
  assert.deepEqual(patterns.section.data.inputs, { holders: 'complete', trading: 'complete', orderBookPages: 0 })
  assert.match(lines.join('\n'), /job: started holders TEST:G.*\n(.*\n)*job: finished patterns TEST/)
  // Every request a scan makes can be cancelled. The rest are lookups.
  assert.ok(requested.every(([, options]) => options?.signal || options?.lookup))
})

test('pausing a scan cancels the request it is waiting for', async (t) => {
  const { job, until } = await serve(t, (path, options) => path === '/accounts' && new Promise((_resolve, reject) => {
    options!.signal!.addEventListener('abort', () => reject(options!.signal!.reason))
  }))
  await job('holders/start', 'POST')
  const from = Date.now()
  await job('holders/pause', 'POST')
  assert.equal((await until('holders', 'paused')).pauseReason, 'user')
  assert.ok(Date.now() - from < 1000)
})

test('a scan that is recovering says so through the API, and can be paused', async (t) => {
  const { job, until } = await serve(t, (path) => { if (path !== '/assets') throw new HorizonError('network', 'Could not connect to Horizon.', '', 2) })
  await job('holders/start', 'POST')
  let body = (await job('holders')).body
  for (let i = 0; i < 100 && !body.waiting; i++) body = (await job('holders')).body
  assert.equal(body.state, 'running')
  assert.deepEqual({ ...body.waiting, seconds: 0 }, { reason: 'recovering', seconds: 0, attempt: 1, attempts: 8 })
  assert.ok(body.waiting.seconds >= 1 && body.waiting.seconds <= 5)
  assert.equal(body.progress.secondsRemaining, null)
  await job('holders/pause', 'POST')
  assert.equal((await until('holders', 'paused')).pauseReason, 'user')
})

test('scans beyond the limit are queued, and account pages are not held up', async (t) => {
  const { job } = await serve(t, (path, options) => path === '/accounts' && new Promise((_resolve, reject) => {
    options!.signal!.addEventListener('abort', () => reject(options!.signal!.reason))
  }))
  const started = []
  for (let i = 0; i < 7; i++) started.push((await job('holders/start', 'POST', `T${i}`)).body.state)
  assert.deepEqual(started, [...Array(6).fill('running'), 'queued'])
  assert.equal((await job(`account/start?account=${ISSUER}`, 'POST')).body.state, 'running')
})

test('one visitor cannot use up everyone’s requests', async (t) => {
  const { job } = await serve(t)
  let last = 0
  for (let i = 0; i < 121; i++) last = (await job('asset')).status
  assert.equal(last, 429)
  // Reading progress and pausing are always allowed.
  assert.equal((await job('holders')).status, 200)
  assert.equal((await job('holders/pause', 'POST')).status, 200)
})

test('failures are logged with what was asked for', async (t) => {
  const { job, lines } = await serve(t, () => { throw new HorizonError('timeout', 'Late.', '', 2) })
  assert.equal((await job('asset')).status, 504)
  assert.match(lines.join(), /api: 504 timeout GET \/api\/asset TEST:G/)
})

test('a forwarded address counts only when a private proxy sends it', () => {
  const from = (remoteAddress: string, forwarded?: string) =>
    visitorOf({ socket: { remoteAddress }, headers: { 'x-forwarded-for': forwarded } } as unknown as IncomingMessage)
  assert.equal(from('203.0.113.9', '198.51.100.1'), '203.0.113.9')
  // The proxy adds the last address. Any before it came from the visitor.
  assert.equal(from('::ffff:10.0.0.4', '1.2.3.4, 198.51.100.1'), '198.51.100.1')
  assert.equal(from('100.64.0.3', '198.51.100.1'), '198.51.100.1')
  assert.equal(from('127.0.0.1'), '127.0.0.1')
})

test('the visitor limit is for each visitor, over a moving window', () => {
  let time = 0
  const allow = createVisitorLimit({ max: 2, windowMs: 100, now: () => time })
  assert.deepEqual([allow('a'), allow('a'), allow('a'), allow('b')], [true, true, false, true])
  time = 101
  assert.equal(allow('a'), true)
})
