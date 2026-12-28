/** Checks that the saved example is whole, and is shown as SIFT recorded it. */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { after, before, test } from 'node:test'
import { type ComponentType, createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer, type ViteDevServer } from 'vite'
import { formatAmount, groupDigits, parseAmount } from '../../shared/decimal.ts'
import type { ExampleAccounts, ExampleReport, ExampleSummary } from '../../shared/example.ts'
import { RULES } from '../../server/services/patterns/engine.ts'

const read = async <T>(name: string) => JSON.parse(await readFile(new URL(`../../src/example/${name}`, import.meta.url), 'utf8')) as T
const [about, example, accounts] = await Promise.all([
  read<ExampleSummary>('about.json'), read<ExampleReport>('clpx.json'), read<ExampleAccounts>('clpx-accounts.json'),
])
const { report, holders, trading, patterns } = example
assert.ok(holders.state === 'finished' && trading.state === 'finished' && patterns.state === 'finished')
const [held, traded, found] = [holders.section.data!, trading.section.data!, patterns.section.data!]

let vite: ViteDevServer
before(async () => {
  vite = await createServer({
    configFile: false, appType: 'custom', logLevel: 'error', cacheDir: 'node_modules/.vite-test-example',
    server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true },
  })
})
after(() => vite.close())

test('the example is a complete investigation, and says when it was made', () => {
  assert.deepEqual([about.asset, about.capturedAt], [example.asset, example.capturedAt])
  assert.deepEqual(report.asset, about.asset)
  assert.equal(holders.section.coverage.status, 'complete')
  assert.equal(traded.pairsRead, traded.pairsFound)
  assert.deepEqual(found.inputs, { holders: 'complete', trading: 'complete', orderBookPages: traded.orderBook.pages })
  // The rules in the app today are the rules that made these findings.
  assert.deepEqual(found.checks.map((one) => one.id).sort(), RULES.map((rule) => rule.id).sort())
  assert.equal(found.verification.verified, found.verification.cited)
  // Everything was read within an hour, ending at the time shown.
  for (const { coverage } of [report.overview, report.supply, holders.section, trading.section, patterns.section]) {
    const before = Date.parse(about.capturedAt) - Date.parse(coverage.retrievedAt)
    assert.ok(before >= 0 && before < 3_600_000, coverage.endpoint)
    assert.ok(coverage.url.startsWith('https://horizon.stellar.org/'))
  }
})

test('its figures agree with each other exactly', () => {
  const supply = report.supply.data!
  assert.equal(formatAmount(supply.components.reduce((sum, row) => sum + parseAmount(row.amount!), 0n)), supply.total)
  assert.equal(held.reconciliation[0]!.found, formatAmount(held.distribution.reduce((sum, band) => sum + parseAmount(band.amount), 0n)))
  assert.equal(held.positiveHolders + held.zeroBalances, held.trustlinesFound)
  const top = held.holders.slice(0, 10).reduce((sum, holder) => sum + parseAmount(holder.balance), 0n)
  assert.equal(held.concentration[0]!.amount, formatAmount(top))
  assert.equal(traded.detail.kinds.reduce((sum, row) => sum + row.trades, 0), traded.detail.trades)
})

test('every account that can be opened was saved, and each is finished', () => {
  assert.deepEqual(Object.keys(accounts).sort(), example.accounts.toSorted())
  assert.deepEqual(example.accounts, found.accounts.map((one) => one.account))
  for (const [address, job] of Object.entries(accounts)) {
    assert.ok(job.state === 'finished' && job.section.data!.account === address, address)
  }
})

test('the live report view shows it, with no control that could start work', async () => {
  const { ReportView } = (await vite.ssrLoadModule('/src/components/Report.tsx')) as { ReportView: ComponentType<Record<string, unknown>> }
  const saved = (job: unknown) => ({ job, error: null, busy: false, retrying: false, lost: false, act: null })
  const html = renderToStaticMarkup(createElement(ReportView, {
    report, holders: { ...saved(holders), expected: null, requests: null }, trading: { ...saved(trading), pools: null }, patterns: saved(patterns), accounts: null,
  }))
  assert.doesNotMatch(html, /Scan again|Analyse again|Read older|Resume|Pause|Reconnect/)
  assert.ok(html.includes(groupDigits(held.holders[0]!.balance)))
  for (const finding of found.findings) assert.ok(html.includes(`id="finding-${finding.id}"`), finding.id)
  assert.equal(html.match(/Source and coverage/g)!.length, 6)
})
