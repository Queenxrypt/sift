/** Live trading scan of a small asset. Run with: npm run test:mainnet */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHorizonClient } from '../../server/horizon/client.ts'
import type { HorizonPage, HorizonTrade } from '../../server/horizon/types.ts'
import { createLimiter } from '../../server/horizon/limiter.ts'
import { createTradingJob } from '../../server/services/trading/job.ts'

const asset = { code: 'CLPX', issuer: 'GDYSPBVZHPQTYMGSYNOHRZQNLB3ZWFVQ2F7EP7YBOLRGD42XIC3QUX5G' }

/** Found independently, from every order-book trade Horizon kept on 2026-12-27. */
const KNOWN: [string, string, string][] = [
  ['USDC', 'GCO45COWIBDZEGJ3DRGDGCCCJXK777F2S6D6HXQKXVB3EKQVCQU7B2WA', 'GCOVGEPE23NNRDVRW4A3CBSSW5PNZZ5PSW66ZD56VVENTJS5RLP2Y4GH'],
  ['USDC', 'GASXXD2K7WCGTEUFZGAAJRAPZDDJIUJ5DOYT5ANPUF6AGERS7RFPVBVO', 'GB7FZIUYDPOVOGCNCCKEG46MK45WPKXPXA5AWLRTTDKFCPRNPY67EILI'],
  ['USDC', 'GASXXD2K7WCGTEUFZGAAJRAPZDDJIUJ5DOYT5ANPUF6AGERS7RFPVBVO', 'GDBV4M4BPRQGZAAUED2UR3DVBW3R73P3XNNLDLRTH2RWBABUK2MIZ2VU'],
  ['USDC', 'GASXXD2K7WCGTEUFZGAAJRAPZDDJIUJ5DOYT5ANPUF6AGERS7RFPVBVO', 'GCVOKGO6CFRNEIQ4Q5BUIVPXY3TLPEK3AYGCRWGXDY7O34MUQU73ZXLM'],
  ['USDC', 'GASXXD2K7WCGTEUFZGAAJRAPZDDJIUJ5DOYT5ANPUF6AGERS7RFPVBVO', 'GCO45COWIBDZEGJ3DRGDGCCCJXK777F2S6D6HXQKXVB3EKQVCQU7B2WA'],
  ['USDC', 'GBOA3PJZ3EUWLWLNXPICD57STTQSQKGEKDXNXC2VVPTML7SCQMAYUO3G', 'GCOVGEPE23NNRDVRW4A3CBSSW5PNZZ5PSW66ZD56VVENTJS5RLP2Y4GH'],
  ['USDC', 'GB6YM6S6NW5UDYQASFDFXHCIVLY7BEPRLYVUBXWME6K7YZKKA4VE2Q7C', 'GCOVGEPE23NNRDVRW4A3CBSSW5PNZZ5PSW66ZD56VVENTJS5RLP2Y4GH'],
  ['USDC', 'GA65TDIOSBUMEOVKV4HRQWTTJMCKDCH3XK7TOVBXXD6FGQMVUPRISXWD', 'GCOVGEPE23NNRDVRW4A3CBSSW5PNZZ5PSW66ZD56VVENTJS5RLP2Y4GH'],
  ['USDC', 'GCOVGEPE23NNRDVRW4A3CBSSW5PNZZ5PSW66ZD56VVENTJS5RLP2Y4GH', 'GCXM45I5WJU3T76VXPQWJR4JEWIEFOMX4YBPFJOCTEQGW6LQ6HEVPOGW'],
  ['USDC', 'GB7FZIUYDPOVOGCNCCKEG46MK45WPKXPXA5AWLRTTDKFCPRNPY67EILI', 'GCOVGEPE23NNRDVRW4A3CBSSW5PNZZ5PSW66ZD56VVENTJS5RLP2Y4GH'],
  ['USDC', 'GASXXD2K7WCGTEUFZGAAJRAPZDDJIUJ5DOYT5ANPUF6AGERS7RFPVBVO', 'GBAMEXG5GVDFPEYKW3BLOZHZC2QN7K6DI5DN6EHP5WX4U3AZQENSMECJ'],
  ['XLM', 'GBHAKTXDFK4NZYIVKJWPQOTENQUCYC6HGHHWBK6NF3QJU7D52DL5NXD5', 'GCO45COWIBDZEGJ3DRGDGCCCJXK777F2S6D6HXQKXVB3EKQVCQU7B2WA'],
  ['XLM', 'GB3LKXDV7MKIJ7YTCFBVGPMGH3CTXMR4DESXS2XUM6FH32HR6NCYOXCC', 'GBJJYPDXDDMXJETE2UXPTBGFXKE7KQMXZJH3DWI5SZNR3ZALUIOWEPOH'],
]

test('finds and measures CLPX trading pairs', { timeout: 240_000 }, async () => {
  const get = createHorizonClient()
  const job = createTradingJob({ get, limiter: createLimiter(), asset })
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

  // Every two-way pair known from the full order-book history is found.
  const book = job.orderBook()
  assert.equal(book.unread.length, 0)
  const found = new Set(book.matches.map((one) => [one.code, one.first, one.second].join()))
  assert.deepEqual(KNOWN.filter((one) => !found.has(one.join())), [])
  assert.ok(book.matches.every((one) => one.complete && one.sampled.length > 0))

  // Independent count: order-book and pool trades add up to Horizon's own total.
  const small = data.pairs.find((pair) => !pair.detail.complete && pair.orderBook.trades > 0 && pair.trades < 6_000)!
  let pool = 0
  for (let cursor = ''; ; ) {
    const url = new URL(small.evidenceUrl)
    const params = { ...Object.fromEntries(url.searchParams), trade_type: 'liquidity_pool', ...(cursor && { cursor }) }
    const { _embedded: { records } } = (await get<HorizonPage<HorizonTrade>>('/trades', params)).body
    pool += records.length
    if (records.length < 200) break
    cursor = records.at(-1)!.paging_token
  }
  assert.equal(small.orderBook.trades + pool, small.trades, small.code)

  console.log(JSON.stringify({
    orderBook: data.orderBook, matches: book.matches.length, sampled: Object.fromEntries([...Map.groupBy(book.matches.flatMap((one) => one.sampled), (kind) => kind)].map(([kind, list]) => [kind, list.length])),
    checked: [small.code, small.orderBook.trades, pool, small.trades],
    requests: coverage.pages, errors: coverage.errors, limits: coverage.resourceLimits,
    found: data.pairsFound, traded: data.pairsTraded, totals: data.totals, detail: data.detail,
    discovery: data.discovery.map((row) => [row.source, row.records, row.pairs, row.newPairs, row.failed]),
    top: data.pairs.slice(0, 6).map((pair) => [pair.code, pair.trades, pair.volume, pair.sources.join()]),
  }, null, 1))
})
