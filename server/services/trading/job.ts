import type { AssetId } from '../../../shared/assetId.ts'
import { formatAmount, parseAmount } from '../../../shared/decimal.ts'
import { PAGE_SIZE } from '../../../shared/holders.ts'
import type { StartedJob } from '../../../shared/jobs.ts'
import type {
  DiscoverySource,
  NotableTrade,
  PairActivity,
  PairSource,
  TradeKind,
  TradingAnalysis,
  TradingProgress,
} from '../../../shared/trading.ts'
import { HORIZON_URL, HorizonError, type HorizonGet } from '../../horizon/client.ts'
import { readHistoryStart } from '../../horizon/history.ts'
import type { Limiter } from '../../horizon/limiter.ts'
import type {
  HorizonAssetRef,
  HorizonOffer,
  HorizonPage,
  HorizonPool,
  HorizonTrade,
  HorizonTradeDay,
  HorizonTradeEffect,
} from '../../horizon/types.ts'
import { createRunner, type StepResult } from '../../jobs/runner.ts'
import { SOURCE } from '../asset.ts'
import { createTally } from '../holders/tally.ts'
import { assetKeyOf, classifyTrade, counterpart, exchangeOf, kindFromOperation, operationIdOf } from './classify.ts'
import { createKinds, createStats, mergeKinds, thirtyDayStart, utcDay, type Stats } from './stats.ts'

/** Totals always cover all of Horizon's history. These limit trade-by-trade detail. */
const DETAIL_PAGES = 5
const OPERATION_CHECKS_PER_PAIR = 100
/** Each round reads the busiest accounts not yet read, to find past pairs. */
const ACCOUNTS_PER_ROUND = 25
const ACCOUNT_ROUNDS = 2
const EFFECT_PAGES = 2

const LISTED_PAIRS = 100
const LISTED_ACCOUNTS = 10
const LISTED_TRADES = 5
const LISTED_UNTRADED = 50

interface Pair {
  key: string
  sources: Set<PairSource>
  openOffers: number
  pools: number
  detail: Stats
  kinds: ReturnType<typeof createKinds>
  detailFrom: string | null
  detailComplete: boolean
  lastTradeAt: string | null
  /** Set once more trades exist than are read one by one. */
  history: Stats | null
  historyComplete: boolean
  operationChecks: number
  read: boolean
  rows: TradeRow[]
}

/** Pairs whose single trades and daily totals are kept for pattern analysis. */
const PATTERN_PAIRS = 20

export interface TradeRow {
  operation: string
  at: string
  amount: bigint
  /** Null when that side was a liquidity pool. */
  seller: string | null
  buyer: string | null
}

export interface PairEvidence {
  code: string
  evidenceUrl: string
  /** Newest first. */
  trades: TradeRow[]
  tradesComplete: boolean
  days: ReadonlyMap<string, { trades: number; volume: bigint }>
  daysComplete: boolean
  dayUrl: (day: string) => string
}

type Task =
  | { kind: 'offers'; side: 'selling' | 'buying'; cursor: string }
  | { kind: 'pools'; cursor: string }
  | { kind: 'trades'; pair: Pair; cursor: string; pages: number }
  | { kind: 'history'; pair: Pair; before: string }
  | { kind: 'account'; account: string; cursor: string; pages: number }
  | { kind: 'operation'; id: string }
  | { kind: 'window' }

const SOURCES: Record<PairSource, { label: string; endpoint: string }> = {
  offers: { label: 'Open order-book offers', endpoint: 'GET /offers' },
  pools: { label: 'Current liquidity pools', endpoint: 'GET /liquidity_pools' },
  accounts: { label: 'Recent activity of busy accounts', endpoint: 'GET /accounts/{id}/effects' },
}

function refOf(key: string): HorizonAssetRef {
  if (key === 'native') return { asset_type: 'native' }
  const [code = '', issuer = ''] = key.split(':')
  return {
    asset_type: code.length > 4 ? 'credit_alphanum12' : 'credit_alphanum4',
    asset_code: code,
    asset_issuer: issuer,
  }
}

const codeOf = (key: string) => (key === 'native' ? 'XLM' : key.split(':')[0]!)

function pairParams(base: string, counter: string): Record<string, string> {
  const params: Record<string, string> = {}
  for (const [side, key] of [['base', base], ['counter', counter]] as const) {
    for (const [name, value] of Object.entries(refOf(key))) params[`${side}_${name}`] = value
  }
  return params
}

/** Orders "operation-index" trade IDs, which are too large for numbers. */
function isOlder(id: string, than: string): boolean {
  const [a = '0', i = '0'] = id.split('-')
  const [b = '0', j = '0'] = than.split('-')
  return a === b ? Number(i) < Number(j) : BigInt(a) < BigInt(b)
}

export interface TradingOptions {
  get: HorizonGet
  limiter: Limiter
  asset: AssetId
  idleMs?: number
  now?: Date
}

export function createTradingJob(options: TradingOptions) {
  const { get, limiter, asset, idleMs, now = new Date() } = options
  const assetKey = `${asset.code}:${asset.issuer}`
  const recentFrom = thirtyDayStart(now)
  const startedAt = now.toISOString()

  const pairs = new Map<string, Pair>()
  const discovery = new Map(
    (Object.keys(SOURCES) as PairSource[]).map((source) => [
      source,
      { requests: 0, records: 0, pairs: 0, newPairs: 0, failed: 0 },
    ]),
  )
  const participants = new Map<string, { trades: number; asMaker: number; volume: bigint }>()
  const largest = createTally<Omit<NotableTrade, 'amount'>>(LISTED_TRADES)
  const operations = new Map<string, { pair: Pair; volume: bigint; trade: Omit<NotableTrade, 'amount'> }[]>()
  const accountsRead = new Set<string>()
  let accountRounds = 0
  let requests = 0
  let records = 0
  let retries = 0
  let updatedAt = startedAt
  let latestLedger: number | null = null
  /** Kinds already looked up. One operation can trade in several pairs. */
  const knownKinds = new Map<string, TradeKind>()
  let operationsFailed = 0
  let historyStart: string | null = null

  async function request<T>(path: string, params: Record<string, string> = {}) {
    const response = await get<T>(path, params)
    requests++
    retries += response.retries
    updatedAt = response.retrievedAt
    latestLedger = Math.max(latestLedger ?? 0, response.latestLedger ?? 0) || null
    return { body: response.body, healthy: response.retries === 0 }
  }

  async function page<T>(path: string, params: Record<string, string>) {
    const { body, healthy } = await request<HorizonPage<T>>(path, { ...params, limit: String(PAGE_SIZE) })
    const items = body?._embedded?.records
    if (!Array.isArray(items)) {
      throw new HorizonError('upstream', 'Horizon returned an unexpected response.', path, 0)
    }
    records += items.length
    return { items, healthy }
  }

  /** Registers a pair, and queues its trades the first time it is seen. */
  function found(key: string, source: PairSource): Pair {
    let pair = pairs.get(key)
    const tally = discovery.get(source)!
    if (!pair) {
      pair = {
        key,
        sources: new Set(),
        openOffers: 0,
        pools: 0,
        detail: createStats(recentFrom),
        kinds: createKinds(),
        detailFrom: null,
        detailComplete: false,
        lastTradeAt: null,
        history: null,
        historyComplete: false,
        operationChecks: 0,
        read: false,
        rows: [],
      }
      pairs.set(key, pair)
      tally.newPairs++
      runner.add([{ kind: 'trades', pair, cursor: '', pages: 0 }])
    }
    if (!pair.sources.has(source)) {
      pair.sources.add(source)
      tally.pairs++
    }
    return pair
  }

  function count(source: PairSource, length: number) {
    const tally = discovery.get(source)!
    tally.requests++
    tally.records += length
  }

  function addTrade(pair: Pair, trade: HorizonTrade) {
    // The query fixes this asset as the base, so base amounts are its volume.
    const base = parseAmount(trade.base_amount)
    const counter = parseAmount(trade.counter_amount)
    const operation = operationIdOf(trade)
    const own = classifyTrade(trade)
    const kind = own === 'unchecked' ? (knownKinds.get(operation) ?? own) : own
    pair.detail.add(utcDay(trade.ledger_close_time), 1, base, counter)
    pair.kinds.add(kind, base)
    pair.lastTradeAt ??= trade.ledger_close_time
    pair.detailFrom = trade.ledger_close_time

    pair.rows.push({
      operation,
      at: trade.ledger_close_time,
      amount: base,
      seller: trade.base_account ?? null,
      buyer: trade.counter_account ?? null,
    })

    const notable = {
      id: trade.id,
      at: trade.ledger_close_time,
      pair: codeOf(pair.key),
      counterAmount: trade.counter_amount,
      kind,
      evidenceUrl: `${HORIZON_URL}/operations/${operation}`,
    }
    largest.add(trade.base_amount, () => notable)

    const maker = trade.base_is_seller ? trade.base_account : trade.counter_account
    for (const account of new Set([trade.base_account, trade.counter_account])) {
      if (!account) continue
      const entry = participants.get(account) ?? { trades: 0, asMaker: 0, volume: 0n }
      entry.trades++
      if (account === maker) entry.asMaker++
      entry.volume += base
      participants.set(account, entry)
    }

    if (kind === 'unchecked') {
      const waiting = operations.get(operation)
      const item = { pair, volume: base, trade: notable }
      if (waiting) waiting.push(item)
      else if (pair.operationChecks < OPERATION_CHECKS_PER_PAIR) {
        pair.operationChecks++
        operations.set(operation, [item])
        runner.add([{ kind: 'operation', id: operation }])
      }
    }
  }

  async function readTrades(task: Extract<Task, { kind: 'trades' }>): Promise<StepResult> {
    const { pair } = task
    const cursor: Record<string, string> = task.cursor ? { cursor: task.cursor } : {}
    const { items, healthy } = await page<HorizonTrade>('/trades', {
      ...pairParams(assetKey, pair.key),
      order: 'desc',
      ...cursor,
    }).catch((error: unknown) => {
      // Horizon answers 404, not an empty page, when an asset has no history at
      // all. Seen on Mainnet for assets with open offers that never traded.
      const neverTraded = error instanceof HorizonError && error.kind === 'not_found' && !task.cursor
      if (!neverTraded) throw error
      requests++
      return { items: [], healthy: true }
    })
    for (const trade of items) {
      if (task.cursor && !isOlder(trade.paging_token, task.cursor)) continue
      addTrade(pair, trade)
      task.cursor = trade.paging_token
    }
    task.pages++
    if (items.length < PAGE_SIZE) {
      pair.detailComplete = true
      pair.read = true
      return { healthy, done: true }
    }
    if (task.pages < DETAIL_PAGES) return { healthy, done: false }
    pair.history = createStats(recentFrom)
    runner.add([{ kind: 'history', pair, before: '' }])
    return { healthy, done: true }
  }

  /** Daily totals cover the whole history in a few requests, but not trade kinds. */
  async function readHistory(task: Extract<Task, { kind: 'history' }>): Promise<StepResult> {
    const { pair } = task
    const before: Record<string, string> = task.before ? { end_time: task.before } : {}
    const { items, healthy } = await page<HorizonTradeDay>('/trade_aggregations', {
      ...pairParams(assetKey, pair.key),
      resolution: '86400000',
      order: 'desc',
      ...before,
    })
    for (const day of items) {
      if (task.before && Number(day.timestamp) >= Number(task.before)) continue
      pair.history!.add(
        new Date(Number(day.timestamp)).toISOString().slice(0, 10),
        Number(day.trade_count),
        parseAmount(day.base_volume),
        parseAmount(day.counter_volume),
      )
      task.before = day.timestamp
    }
    const done = items.length < PAGE_SIZE
    if (done) {
      pair.historyComplete = true
      pair.read = true
    }
    return { healthy, done }
  }

  /**
   * Looks for past pairs in an account's effects. Horizon also has a trade list
   * for each account, but it times out for busy ones, which matter most here.
   */
  async function readAccount(task: Extract<Task, { kind: 'account' }>): Promise<StepResult> {
    const cursor: Record<string, string> = task.cursor ? { cursor: task.cursor } : {}
    const { items, healthy } = await page<HorizonTradeEffect>(`/accounts/${task.account}/effects`, {
      order: 'desc',
      ...cursor,
    })
    count('accounts', items.length)
    for (const effect of items) {
      task.cursor = effect.paging_token
      const exchange = exchangeOf(effect)
      const key = exchange && counterpart(assetKey, ...exchange)
      if (key) found(key, 'accounts')
    }
    return { healthy, done: items.length < PAGE_SIZE || ++task.pages >= EFFECT_PAGES }
  }

  async function step(task: Task): Promise<StepResult> {
    switch (task.kind) {
      case 'offers': {
        const cursor: Record<string, string> = task.cursor ? { cursor: task.cursor } : {}
        const { items, healthy } = await page<HorizonOffer>('/offers', { [task.side]: assetKey, ...cursor })
        count('offers', items.length)
        for (const offer of items) {
          found(assetKeyOf(task.side === 'selling' ? offer.buying : offer.selling), 'offers').openOffers++
          task.cursor = offer.paging_token
        }
        return { healthy, done: items.length < PAGE_SIZE }
      }
      case 'pools': {
        const cursor: Record<string, string> = task.cursor ? { cursor: task.cursor } : {}
        const { items, healthy } = await page<HorizonPool>('/liquidity_pools', { reserves: assetKey, ...cursor })
        count('pools', items.length)
        for (const pool of items) {
          const other = pool.reserves.find((reserve) => reserve.asset !== assetKey)
          if (other) found(other.asset, 'pools').pools++
          task.cursor = pool.id
        }
        return { healthy, done: items.length < PAGE_SIZE }
      }
      case 'trades':
        return readTrades(task)
      case 'history':
        return readHistory(task)
      case 'account':
        return readAccount(task)
      case 'operation': {
        const { body, healthy } = await request<{ type?: string }>(`/operations/${task.id}`, {})
        records++
        const kind = kindFromOperation(body?.type ?? '')
        for (const item of operations.get(task.id) ?? []) {
          item.pair.kinds.move(item.trade.kind, kind, item.volume)
          item.trade.kind = kind
        }
        operations.delete(task.id)
        knownKinds.set(task.id, kind)
        return { healthy, done: true }
      }
      case 'window': {
        historyStart = await readHistoryStart(request)
        return { healthy: true, done: true }
      }
    }
  }

  const runner = createRunner<Task>({
    limiter,
    idleMs,
    step,
    tolerate(task) {
      if (task.kind === 'operation') {
        // These trades stay "unchecked" rather than being guessed at.
        operationsFailed++
        return true
      }
      if (task.kind === 'window') return true
      if (task.kind !== 'account') return false
      discovery.get('accounts')!.failed++
      return true
    },
    onDrained() {
      if (accountRounds >= ACCOUNT_ROUNDS) {
        // Only the busiest pairs are examined for patterns, so free the rest.
        for (const pair of busiest().slice(PATTERN_PAIRS)) pair.rows = []
        return
      }
      const next = [...participants]
        .filter(([account]) => !accountsRead.has(account))
        .sort((a, b) => b[1].trades - a[1].trades)
        .slice(0, ACCOUNTS_PER_ROUND)
        .map(([account]) => account)
      // The issuer is read first in case nothing else reveals a market.
      if (accountRounds === 0 && !accountsRead.has(asset.issuer)) next.unshift(asset.issuer)
      accountRounds++
      for (const account of next) accountsRead.add(account)
      runner.add([...new Set(next)].map((account) => ({ kind: 'account', account, cursor: '', pages: 0 })))
    },
  })
  runner.add([
    { kind: 'window' },
    { kind: 'pools', cursor: '' },
    { kind: 'offers', side: 'selling', cursor: '' },
    { kind: 'offers', side: 'buying', cursor: '' },
  ])

  /** Uses full-history totals once they are all in, and single trades until then. */
  const statsOf = (pair: Pair) => (pair.historyComplete ? pair.history! : pair.detail)

  const busiest = () =>
    [...pairs.values()]
      .filter((pair) => pair.detail.trades > 0)
      .sort((a, b) => statsOf(b).trades - statsOf(a).trades || (a.key < b.key ? -1 : 1))

  function describe(pair: Pair): PairActivity {
    const stats = statsOf(pair)
    const query = new URLSearchParams({ ...pairParams(assetKey, pair.key), order: 'desc', limit: String(PAGE_SIZE) })
    return {
      key: pair.key,
      code: codeOf(pair.key),
      issuer: refOf(pair.key).asset_issuer ?? null,
      sources: [...pair.sources],
      openOffers: pair.openOffers,
      pools: pair.pools,
      trades: stats.trades,
      volume: formatAmount(stats.volume),
      counterVolume: formatAmount(stats.counterVolume),
      trades30d: stats.trades30d,
      volume30d: formatAmount(stats.volume30d),
      firstTradeDay: stats.firstDay,
      lastTradeAt: pair.lastTradeAt,
      detail: {
        trades: pair.detail.trades,
        from: pair.detailFrom,
        complete: pair.detailComplete,
        kinds: pair.kinds.list(),
      },
      totalsComplete: pair.read,
      evidenceUrl: `${HORIZON_URL}/trades?${query}`,
    }
  }

  function analyse(): TradingAnalysis {
    const all = [...pairs.values()]
    const traded = busiest()
    const untraded = all.filter((pair) => pair.read && pair.detail.trades === 0)
    const months = new Map<string, { trades: number; volume: bigint }>()
    const totals = { trades: 0, volume: 0n, trades30d: 0, volume30d: 0n }
    let detailTrades = 0
    for (const pair of traded) {
      const stats = statsOf(pair)
      totals.trades += stats.trades
      totals.volume += stats.volume
      totals.trades30d += stats.trades30d
      totals.volume30d += stats.volume30d
      detailTrades += pair.detail.trades
      for (const [key, value] of stats.months) {
        const month = months.get(key) ?? { trades: 0, volume: 0n }
        month.trades += value.trades
        month.volume += value.volume
        months.set(key, month)
      }
    }
    return {
      historyStart,
      pairsFound: all.length,
      pairsRead: all.filter((pair) => pair.read).length,
      pairsTraded: traded.length,
      totals: {
        trades: totals.trades,
        volume: formatAmount(totals.volume),
        trades30d: totals.trades30d,
        volume30d: formatAmount(totals.volume30d),
      },
      detail: {
        trades: detailTrades,
        kinds: mergeKinds(traded.map((pair) => pair.kinds.list())),
        accounts: participants.size,
      },
      pairs: traded.slice(0, LISTED_PAIRS).map(describe),
      untraded: {
        count: untraded.length,
        examples: untraded.slice(0, LISTED_UNTRADED).map((pair) => codeOf(pair.key)),
      },
      months: [...months]
        .sort(([a], [b]) => (a < b ? 1 : -1))
        .map(([month, value]) => ({ month, trades: value.trades, volume: formatAmount(value.volume) })),
      accounts: [...participants]
        .sort((a, b) => b[1].trades - a[1].trades)
        .slice(0, LISTED_ACCOUNTS)
        .map(([account, value]) => ({
          account,
          trades: value.trades,
          asMaker: value.asMaker,
          volume: formatAmount(value.volume),
          evidenceUrl: `${HORIZON_URL}/accounts/${account}`,
        })),
      largest: largest.largest.map(({ balance, item }) => ({ ...item, amount: formatAmount(balance) })),
      discovery: [...discovery].map(([source, tally]): DiscoverySource => ({
        source,
        ...SOURCES[source],
        ...tally,
        complete:
          source === 'accounts'
            ? accountRounds > 0 && runner.remaining((task) => task.kind === 'account') === 0
            : runner.remaining((task) => task.kind === source) === 0,
      })),
    }
  }

  return {
    /** Single trades and daily totals of the busiest pairs, for pattern rules. */
    evidence: (): PairEvidence[] =>
      busiest()
        .slice(0, PATTERN_PAIRS)
        .map((pair) => ({
          code: codeOf(pair.key),
          evidenceUrl: describe(pair).evidenceUrl,
          trades: pair.rows,
          tradesComplete: pair.detailComplete,
          days: statsOf(pair).days,
          daysComplete: pair.read,
          dayUrl: (day) => {
            const start = Date.parse(day)
            const query = new URLSearchParams({
              ...pairParams(assetKey, pair.key),
              resolution: '3600000',
              start_time: String(start),
              end_time: String(start + 86_400_000),
              limit: '24',
            })
            return `${HORIZON_URL}/trade_aggregations?${query}`
          },
        })),
    /** The most active accounts, by trades and then by volume. */
    leaders(byTrades: number, byVolume: number): string[] {
      const rank = (order: (a: [string, { trades: number; volume: bigint }], b: [string, { trades: number; volume: bigint }]) => number, keep: number) =>
        [...participants].sort((a, b) => order(a, b) || (a[0] < b[0] ? -1 : 1)).slice(0, keep).map(([account]) => account)
      return [
        ...new Set([
          ...rank((a, b) => b[1].trades - a[1].trades, byTrades),
          ...rank((a, b) => (b[1].volume > a[1].volume ? 1 : b[1].volume < a[1].volume ? -1 : 0), byVolume),
        ]),
      ]
    },
    start: () => runner.start(),
    pause: runner.pause,
    settled: runner.settled,
    get state() {
      return runner.state
    },
    snapshot(): StartedJob<TradingProgress, TradingAnalysis> {
      runner.touch()
      const { state, pauseReason, failedCount, lastError } = runner
      const data = analyse()
      const unchecked = data.detail.kinds.find((row) => row.kind === 'unchecked')!.trades
      const partial = [...pairs.values()].filter((pair) => pair.history).length

      const limits: string[] = []
      if (partial > 0) {
        limits.push(
          `${partial} busy ${partial === 1 ? 'pair has' : 'pairs have'} only the latest ${DETAIL_PAGES * PAGE_SIZE} trades read one by one. Totals still cover the full history.`,
        )
      }
      if (unchecked > operationsFailed) {
        limits.push(`At most ${OPERATION_CHECKS_PER_PAIR} order-book operations are checked for each pair.`)
      }
      limits.push(`Past pairs are searched for in the latest ${EFFECT_PAGES * PAGE_SIZE} effects of ${accountsRead.size} accounts.`)

      const errors: string[] = []
      if (failedCount > 0) errors.push(`${failedCount} queries could not be completed.`)
      if (lastError && state !== 'finished') errors.push(lastError)
      if (operationsFailed > 0) errors.push(`${operationsFailed} operations could not be checked.`)
      const accountsFailed = discovery.get('accounts')!.failed
      if (accountsFailed > 0) errors.push(`Activity could not be read for ${accountsFailed} accounts.`)

      return {
        state,
        pauseReason,
        progress: {
          phase: runner.remaining((task) => task.kind === 'offers' || task.kind === 'pools') > 0 ? 'finding' : 'reading',
          pairsFound: data.pairsFound,
          pairsRead: data.pairsRead,
          requests,
        },
        section: {
          data,
          coverage: {
            // Never "complete": no free source can prove that every pair was found.
            status: 'partial',
            source: SOURCE,
            endpoint: 'GET /offers, /liquidity_pools, /trades, /trade_aggregations, /accounts and /operations',
            url: `${HORIZON_URL}/offers?selling=${assetKey}&limit=${PAGE_SIZE}`,
            scope: `asset=${assetKey}, with ${data.pairsFound} counterpart assets.`,
            timeWindow: `All trades kept by Horizon${historyStart ? `, from ${historyStart}` : ' (start date not returned)'}. Read between ${startedAt.slice(0, 19).replace('T', ' ')} and ${updatedAt.slice(0, 19).replace('T', ' ')} UTC.`,
            pages: requests,
            records,
            paginationComplete: state === 'finished',
            resourceLimits: limits,
            errors,
            retries,
            retrievedAt: updatedAt,
            latestLedger,
          },
          notes: [
            'A pair can be missed if it has no open offers or pool today and none of the accounts checked traded it recently.',
            'Swaps inside smart contracts are not in Horizon’s trade records, so they are not counted here.',
            'A path payment that passes through this asset trades it twice, once in and once out. Both trades count towards volume.',
            'High trade counts can come from automated accounts. They do not show how many people trade the asset.',
          ],
        },
      }
    },
  }
}
