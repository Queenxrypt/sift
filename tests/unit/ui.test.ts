/** Renders components on the server, so no browser is needed. */
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { type ComponentType, createElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer, type ViteDevServer } from 'vite'
import type { AssetReport, Supply } from '../../shared/report.ts'
import { analyseSupply } from '../../server/services/supply.ts'

let vite: ViteDevServer
before(async () => {
  vite = await createServer({
    configFile: false,
    appType: 'custom',
    logLevel: 'error',
    cacheDir: 'node_modules/.vite-test',
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  })
})
after(() => vite.close())

async function component(name: string) {
  const module = await vite.ssrLoadModule(name === 'App' ? '/src/App.tsx' : `/src/components/${name === 'JobFailure' ? 'JobStatus' : name}.tsx`)
  return module[name] as ComponentType<Record<string, unknown>>
}
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')

/** Finds an element that has a prop, without needing a DOM to click in. */
function withProp(node: ReactNode, prop: string): ReactElement<Record<string, unknown>> | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const match = withProp(child, prop)
      if (match) return match
    }
    return null
  }
  if (!isValidElement<Record<string, unknown>>(node)) return null
  return prop in node.props ? node : withProp(node.props.children as ReactNode, prop)
}

const finished = { state: 'finished' }
const FAILED = { code: 'upstream', message: 'Horizon returned HTTP 503.' }

async function findings(source: { job: unknown; error?: unknown; busy?: boolean }, scan: unknown = finished) {
  const actions: string[] = []
  const Findings = (await component('Findings')) as unknown as (props: Record<string, unknown>) => ReactElement
  const props = { source: { error: null, busy: false, ...source, act: (action: string) => actions.push(action) }, holders: scan, trading: scan }
  return { actions, tree: Findings(props), html: renderToStaticMarkup(createElement(Findings, props)) }
}

test('reconnecting after a failed start tries the analysis again', async () => {
  for (const job of [{ state: 'not_started' }, null]) {
    const { actions, tree } = await findings({ job, error: FAILED })
    ;(withProp(tree, 'onReconnect')!.props.onReconnect as () => void)()
    assert.deepEqual(actions, ['start'])
  }
  // A scan still running means there is nothing to start yet, only to read.
  const waiting = await findings({ job: { state: 'not_started' }, error: FAILED }, { state: 'running' })
  ;(withProp(waiting.tree, 'onReconnect')!.props.onReconnect as () => void)()
  assert.deepEqual(waiting.actions, ['read'])
})

test('an analysis that has not started can always be started', async () => {
  // The server also forgets its jobs when it restarts, which leaves this state.
  const { actions, tree, html } = await findings({ job: { state: 'not_started' } })
  assert.match(html, /<button[^>]*>Start analysis<\/button>/)
  ;(withProp(tree, 'onClick')!.props.onClick as () => void)()
  assert.deepEqual(actions, ['start'])
  assert.match((await findings({ job: { state: 'not_started' }, busy: true })).html, /<button[^>]*disabled=""[^>]*>Starting…/)
})

const bare = { asset_type: 'credit_alphanum4', asset_code: 'TEST', asset_issuer: 'G' }
function reportWith(supply: Supply, status: string) {
  const coverage = { status: 'complete' }
  return { supply: { data: supply, coverage: { status } }, overview: { coverage }, issuer: { coverage } } as unknown as AssetReport
}

test('missing supply is shown as unavailable, never as zero', async () => {
  const { supply } = analyseSupply(bare)
  const summary = text(renderToStaticMarkup(createElement(await component('Summary'), { report: reportWith(supply, 'unavailable'), holders: null, trading: null, patterns: null })))
  assert.match(summary, /Total supply n\/a/)
  const table = text(renderToStaticMarkup(createElement(await component('SupplyTable'), { supply })))
  assert.match(table, /Total across these locations Unavailable n\/a/)
  assert.doesNotMatch(table, /0\.0000000/)
})

test('a supply total with a part missing says so', async () => {
  const { supply } = analyseSupply({ ...bare, contracts_amount: '5.0000000' })
  const summary = text(renderToStaticMarkup(createElement(await component('Summary'), { report: reportWith(supply, 'partial'), holders: null, trading: null, patterns: null })))
  assert.match(summary, /Supply found, incomplete 5 /)
  const table = text(renderToStaticMarkup(createElement(await component('SupplyTable'), { supply })))
  assert.match(table, /Total of the locations returned 5\.0000000/)
  assert.match(table, /Contracts 5\.0000000 n\/a/)
  assert.doesNotMatch(table, /100\.00%/)
})

const render = async (name: string, props: Record<string, unknown> = {}) =>
  text(renderToStaticMarkup(createElement(await component(name), props)))

test('path payment shares are minimums while some trades are unchecked', async () => {
  const kind = (name: string, trades: number) => ({ kind: name, trades, volume: '1.0000000' })
  const pair = { key: 'native', code: 'XLM', issuer: null, sources: [], openOffers: 0, pools: 0, trades: 500, volume: '1', counterVolume: '1', trades30d: 0, volume30d: '0', firstTradeDay: '2026-01-01', lastTradeAt: null, detail: { trades: 100, from: null, complete: false, kinds: [] }, orderBook: { trades: 30, from: '2026-01-01T00:00:00Z', complete: true }, totalsComplete: true, evidenceUrl: '' }
  const view = (unchecked: number, total = 500) => render('TradingView', { code: 'TEST', finished: true, data: {
    historyStart: null, pairsFound: 1, pairsRead: 1, pairsTraded: 1, totals: { trades: total, volume: '1', trades30d: 0, volume30d: '0' },
    detail: { trades: 100, accounts: 1, kinds: [kind('offer', 10), kind('book_path', 20), kind('pool_path', 70 - unchecked), kind('unchecked', unchecked)] },
    pairs: [pair], untraded: { count: 0, examples: [] }, months: [], accounts: [], largest: [], discovery: [],
  } })
  const some = await view(30)
  assert.match(some, /Of the latest 100 trades read one by one, out of 500, at least 60\.00% were path payments/)
  assert.match(some, /30 were not checked, so the true share may be higher/)
  assert.match(some, /Path payments through the order book 1\.0000000 at least 20\.00%/)
  // Pool trades are known from the record alone, so theirs is exact.
  assert.match(some, /through liquidity pools 1\.0000000 40\.00%/)
  const all = await view(0, 100)
  assert.match(all, /Of the 100 trades read one by one, 90\.00% were path payments/)
  assert.doesNotMatch(all, /at least|not checked/)
})

test('the holder headline explains a share it cannot give', async () => {
  const row = { top: 10, accounts: 10, amount: '60.0000000', shareOfSupply: null, shareOfTrustlines: '60.00', maxShareOfSupply: null }
  const html = await render('HolderAnalysisView', { finished: true, data: {
    trustlinesFound: 1, positiveHolders: 1, zeroBalances: 0, duplicatesSkipped: 0, denominators: { supply: null, trustlines: '100.0000000' },
    concentration: [row], holders: [], distribution: [], pools: { found: 0, largest: [] }, reconciliation: [], movementDuringScan: null,
  } })
  assert.match(html, /The 10 largest accounts hold 60\.00% of trustline balances/)
  assert.match(html, /share of total supply is unavailable, because Horizon’s supply figures are incomplete/)
})

test('a failed check says when SIFT is trying again by itself', async () => {
  assert.match(await render('JobFailure', { error: FAILED, retrying: true, onReconnect() {} }), /Trying again automatically/)
  assert.doesNotMatch(await render('JobFailure', { error: FAILED, retrying: false, onReconnect() {} }), /automatically/)
})

test('an invalid shared link is explained on the page', async () => {
  const open = async (search: string) => {
    Object.assign(globalThis, { location: { search } })
    return render('App')
  }
  assert.match(await open('?asset=USDC:GBAD'), /This link could not be opened as written.*asset in this link/)
  const issuer = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN'
  assert.match(await open(`?asset=USDC:${issuer}&account=GBAD`), /account in this link/)
  assert.doesNotMatch(await open(`?asset=USDC:${issuer}`), /could not be opened/)
})

test('older order-book history shows its coverage and offers to read more', async () => {
  const orderBook = { trades: 7_505, pairs: 27, pairsComplete: 27, pages: 55, pagesPerRequest: 300, unread: [] as object[], failed: 0 }
  const show = async (extra: object, finished = true) => {
    const html = renderToStaticMarkup(createElement(await component('OrderBookHistory'), { orderBook: { ...orderBook, ...extra }, historyStart: '2025-11-18', finished, busy: false, onOlder() {} }))
    return { html, words: text(html) }
  }
  const whole = await show({})
  assert.match(whole.words, /Complete/)
  assert.doesNotMatch(whole.html, /<button/)
  const part = await show({ pairsComplete: 26, unread: [{ code: 'XLM', from: '2026-09-01T00:00:00Z' }] })
  assert.match(part.words, /Partial.*XLM.*2026-09-01/)
  assert.match(part.html, /<button[^>]*>Read older trades<\/button>/)
  assert.match(part.words, /up to 300 more pages/)
  assert.doesNotMatch((await show({ unread: [{ code: 'XLM', from: null }] }, false)).html, /<button/)
})
