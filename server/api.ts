import type { IncomingMessage, ServerResponse } from 'node:http'
import { type AssetId, validateAssetId } from '../shared/assetId.ts'
import type { HolderAnalysis, ScanProgress } from '../shared/holders.ts'
import type { ApiError, ApiErrorCode } from '../shared/report.ts'
import { AUTO_START_POOLS } from '../shared/trading.ts'
import { createHorizonClient, type HorizonClient, HorizonError, type HorizonGet } from './horizon/client.ts'
import { getAssetRecord, investigateAsset, LookupError } from './services/asset.ts'
import { createLimiter } from './horizon/limiter.ts'
import { createPool } from './jobs/pool.ts'
import { createJobRegistry } from './jobs/registry.ts'
import { createVisitorLimit, visitorOf } from './visitors.ts'
import { isPublicKey } from '../shared/strkey.ts'
import { createAccountJob } from './services/account/job.ts'
import { createScan } from './services/holders/scan.ts'
import { analyseSupply } from './services/supply.ts'
import { createTradingJob } from './services/trading/job.ts'
import { createPatternJob } from './services/patterns/job.ts'

interface AccountTarget {
  asset: AssetId
  account: string
}

const HTTP_STATUS: Record<ApiErrorCode, number> = {
  invalid_input: 400,
  issuer_not_found: 404,
  asset_not_found: 404,
  rate_limited: 503,
  timeout: 504,
  network: 502,
  upstream: 502,
  busy: 503,
  internal: 500,
}

function toApiError(error: unknown): ApiError {
  if (error instanceof LookupError) return error.detail
  if (error instanceof HorizonError) {
    return {
      code: error.kind === 'not_found' ? 'upstream' : error.kind,
      message: `${error.message} The asset could not be checked, so this is not a statement about whether it exists.`,
      evidenceUrl: error.url,
    }
  }
  console.error(error)
  return { code: 'internal', message: 'SIFT hit an unexpected error.' }
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  res.end(JSON.stringify(body))
}

export interface ApiOptions {
  /** Receives one line for each job change and each failed request. */
  log?: (line: string) => void
}

/** Handles /api requests. Returns false when the request is not for the API. */
export function createApi(client?: HorizonGet & Partial<HorizonClient>, { log }: ApiOptions = {}) {
  const get = client ?? createHorizonClient({ log })
  const startedAt = Date.now()
  // One limiter for every job keeps the total load on Horizon bounded.
  const limiter = createLimiter()
  const pool = createPool({ log, waiting: () => get.status?.().waiting ?? null })
  const allow = createVisitorLimit()
  const assetKey = (asset: AssetId) => `${asset.code}:${asset.issuer}`
  const holders = createJobRegistry<AssetId, ScanProgress, HolderAnalysis>({
    pool,
    kind: 'holders',
    keyOf: assetKey,
    create: (asset) =>
      createScan({
        get,
        limiter,
        asset,
        readSupply: async (options) => analyseSupply((await getAssetRecord(get, asset, options)).record).supply,
      }),
  })
  const trading = createJobRegistry({
    pool,
    kind: 'trading',
    keyOf: assetKey,
    create: async (asset: AssetId) => {
      const { record } = await getAssetRecord(get, asset)
      const large = (record.num_liquidity_pools ?? Infinity) > AUTO_START_POOLS
      return Object.assign(createTradingJob({ get, limiter, asset }), { large })
    },
  })
  // Uses the two scans as they stand. It never starts a large scan itself.
  const patterns = createJobRegistry({
    pool,
    kind: 'patterns',
    keyOf: assetKey,
    create: async (asset: AssetId) => {
      const [{ record }, holderScan, tradingJob] = await Promise.all([
        getAssetRecord(get, asset),
        holders.read(asset),
        trading.find(asset),
      ])
      return createPatternJob({
        get,
        limiter,
        asset,
        supply: analyseSupply(record).supply,
        holders: holderScan,
        trading: tradingJob ?? null,
      })
    },
    outdated: async (asset, job) => {
      const inputs = job.snapshot().section.data?.inputs
      if (!inputs) return true
      const [holderScan, tradingJob] = await Promise.all([holders.read(asset), trading.find(asset)])
      return (
        (inputs.holders !== 'complete' && holderScan.state !== 'not_started') ||
        (inputs.trading !== 'complete' && tradingJob !== undefined) ||
        (tradingJob?.orderBook().pages ?? 0) > inputs.orderBookPages
      )
    },
  })
  const accounts = createJobRegistry({
    pool,
    kind: 'account',
    lane: 'account',
    keyOf: (target: AccountTarget) => `${assetKey(target.asset)} ${target.account}`,
    create: ({ asset, account }: AccountTarget) => createAccountJob({ get, limiter, asset, account }),
  })
  const targetOf = (asset: AssetId, query: URLSearchParams): AccountTarget => {
    const account = query.get('account') ?? ''
    if (!isPublicKey(account)) {
      throw new LookupError({ code: 'invalid_input', message: 'That is not a valid Stellar account address.' })
    }
    return { asset, account }
  }
  const routes: Record<string, (asset: AssetId, query: URLSearchParams) => Promise<unknown>> = {
    'GET /api/asset': (asset) => investigateAsset(get, asset),
    'GET /api/holders': (asset) => holders.read(asset),
    'POST /api/holders/start': (asset, query) => holders.start(asset, query.has('restart')),
    'POST /api/holders/pause': (asset) => holders.pause(asset),
    'GET /api/trading': (asset) => trading.read(asset),
    'POST /api/trading/start': (asset, query) => trading.start(asset, query.has('restart')),
    'POST /api/trading/pause': (asset) => trading.pause(asset),
    'POST /api/trading/older': (asset) => trading.extend(asset, (job) => job.readOlder()),
    'GET /api/patterns': (asset) => patterns.read(asset),
    'POST /api/patterns/start': (asset, query) => patterns.start(asset, query.has('restart')),
    'POST /api/patterns/pause': (asset) => patterns.pause(asset),
    'GET /api/account': async (asset, query) => accounts.read(targetOf(asset, query)),
    'POST /api/account/start': async (asset, query) => accounts.start(targetOf(asset, query), query.has('restart')),
    'POST /api/account/pause': async (asset, query) => accounts.pause(targetOf(asset, query)),
    'POST /api/account/older': async (asset, query) => accounts.extend(targetOf(asset, query), (job) => job.readOlder()),
  }

  /** For the host. It makes no Horizon request, so an outage there does not restart SIFT. */
  const health = () => {
    const { waiting = null, ...horizon } = get.status?.() ?? {}
    return { status: 'ok', uptimeSeconds: Math.round((Date.now() - startedAt) / 1000), jobs: pool.counts, horizon: { ...horizon, waiting } }
  }

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (!url.pathname.startsWith('/api/')) return false

    if (req.method === 'GET' && url.pathname === '/api/health') {
      sendJson(res, 200, health())
      return true
    }
    const route = routes[`${req.method} ${url.pathname}`]
    if (!route) {
      sendJson(res, 404, { error: { code: 'internal', message: 'Unknown API route.' } })
      return true
    }
    // Stops other websites from starting large scans on this server.
    if (req.method === 'POST' && req.headers['sec-fetch-site'] === 'cross-site') {
      sendJson(res, 403, { error: { code: 'internal', message: 'Cross-site requests are not allowed.' } })
      return true
    }
    const input = validateAssetId(
      url.searchParams.get('code') ?? '',
      url.searchParams.get('issuer') ?? '',
    )
    if (!input.ok) {
      const error: ApiError = {
        code: 'invalid_input',
        message: 'Check the asset code and issuer.',
        fields: input.errors,
      }
      sendJson(res, 400, { error })
      return true
    }
    // Pausing and reading a job cost Horizon nothing.
    const costly = url.pathname === '/api/asset' || (req.method === 'POST' && !url.pathname.endsWith('/pause'))
    if (costly && !allow(visitorOf(req))) {
      sendJson(res, 429, { error: { code: 'busy', message: 'You have started a lot of lookups in a short time. Please wait a few minutes and try again.' } })
      return true
    }
    try {
      sendJson(res, 200, await route(input.asset, url.searchParams))
    } catch (cause) {
      const error = toApiError(cause)
      if (HTTP_STATUS[error.code] >= 500) log?.(`api: ${HTTP_STATUS[error.code]} ${error.code} ${req.method} ${url.pathname} ${assetKey(input.asset)}`)
      sendJson(res, HTTP_STATUS[error.code], { error })
    }
    return true
  }
  return Object.assign(handle, { close: pool.close })
}
