/**
 * Saves a finished CLPX investigation for the example report.
 *
 * It runs a live investigation through SIFT's own API, as a browser would, and
 * writes the replies unchanged. Run with: npm run capture:example
 * It makes about 1,500 Horizon requests, so allow several minutes.
 */
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import type { AccountJob } from '../shared/account.ts'
import type { ExampleAccounts, ExampleReport, ExampleSummary } from '../shared/example.ts'
import type { HolderScan } from '../shared/holders.ts'
import type { PatternJob } from '../shared/patterns.ts'
import type { AssetReport } from '../shared/report.ts'
import type { TradingJob } from '../shared/trading.ts'
import { createApi } from '../server/api.ts'

const asset = { code: 'CLPX', issuer: 'GDYSPBVZHPQTYMGSYNOHRZQNLB3ZWFVQ2F7EP7YBOLRGD42XIC3QUX5G' }
const FOLDER = resolve(import.meta.dirname, '../src/example')

const api = createApi(undefined, { log: (line) => console.log(line) })
const server = createServer((req, res) => void api(req, res)).listen(0, '127.0.0.1')
await new Promise((done) => server.once('listening', done))
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`

async function call<T>(path: string, method = 'GET', extra: Record<string, string> = {}): Promise<T> {
  const response = await fetch(`${base}/${path}?${new URLSearchParams({ ...asset, ...extra })}`, { method })
  const body = await response.json()
  if (!response.ok) throw new Error(`${path}: ${JSON.stringify(body)}`)
  return body as T
}

/** Follows a job to its end. Everything needed must have finished. */
async function finish<J extends { state: string }>(path: string, extra: Record<string, string> = {}): Promise<J> {
  let job = await call<J>(`${path}/start`, 'POST', extra)
  while (job.state === 'running' || job.state === 'queued') {
    await new Promise((done) => setTimeout(done, 1000))
    job = await call<J>(path, 'GET', extra)
  }
  assert.equal(job.state, 'finished', `${path} ${JSON.stringify(extra)}`)
  // Says when a shared server would scan again, which means nothing here.
  return { ...job, restartAt: null }
}

const report = await call<AssetReport>('asset')
const [holders, trading] = await Promise.all([finish<HolderScan>('holders'), finish<TradingJob>('trading')])
assert.ok(holders.state === 'finished' && holders.section.coverage.status === 'complete', 'The holder scan was not complete.')
const patterns = await finish<PatternJob>('patterns')
assert.ok(patterns.state === 'finished' && patterns.section.data)
assert.deepEqual([patterns.section.data.inputs.holders, patterns.section.data.inputs.trading], ['complete', 'complete'])
assert.equal(patterns.section.data.verification.failed, 0, 'Some cited operations were not read back.')

const accounts: ExampleAccounts = {}
const wanted = patterns.section.data.accounts.map((one) => one.account)
for (let i = 0; i < wanted.length; i += 3) {
  await Promise.all(wanted.slice(i, i + 3).map(async (account) => {
    accounts[account] = await finish<AccountJob>('account', { account })
  }))
}

const summary: ExampleSummary = { asset, capturedAt: patterns.section.coverage.retrievedAt }
const example: ExampleReport = { ...summary, report, holders, trading, patterns, accounts: wanted }
await writeFile(resolve(FOLDER, 'clpx.json'), `${JSON.stringify(example)}\n`)
await writeFile(resolve(FOLDER, 'clpx-accounts.json'), `${JSON.stringify(accounts)}\n`)
await writeFile(resolve(FOLDER, 'about.json'), `${JSON.stringify(summary, null, 2)}\n`)
const health = (await (await fetch(`${base}/health`)).json()) as { horizon: unknown }
console.log(`Saved CLPX as of ${summary.capturedAt} with ${wanted.length} accounts.`, health.horizon)
await api.close()
server.closeAllConnections()
server.close()
