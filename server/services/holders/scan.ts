import type { AssetId } from '../../../shared/assetId.ts'
import { AUTO_START_REQUESTS, estimateRequests, PAGE_SIZE, SMALLER_PAGES, type HolderAnalysis, type ScanProgress } from '../../../shared/holders.ts'
import { minimumSeconds, type StartedJob } from '../../../shared/jobs.ts'
import type { Supply } from '../../../shared/report.ts'
import { HORIZON_URL, HorizonError, type HorizonGet, type RequestOptions } from '../../horizon/client.ts'
import type { Limiter } from '../../horizon/limiter.ts'
import type { HorizonAccount, HorizonPage, HorizonPool } from '../../horizon/types.ts'
import { createRunner, type StepResult } from '../../jobs/runner.ts'
import { SOURCE } from '../asset.ts'
import { analyseHolders, trustlineTotals, type HolderRecord, type PoolRecord } from './analysis.ts'
import { splitKeySpace } from './ranges.ts'
import { createTally } from './tally.ts'

const TOP_HOLDERS = 50
/** Large replies block the server while they are parsed, so pages shrink above these. */
const LARGE_PAGE = 5_000_000
const HUGE_PAGE = 15_000_000

/** One independently resumable sequence of pages. */
interface Task {
  kind: 'accounts' | 'pools'
  cursor: string
  end: string | null
  /** Records asked for next. Accounts start small, until their size is known. */
  size: number
}

/** The page size to ask for next, given how large the last records were. */
export function nextPageSize(bytes: number, records: number): number {
  if (records === 0) return PAGE_SIZE
  const each = bytes / records
  if (each * PAGE_SIZE <= LARGE_PAGE) return PAGE_SIZE
  return each * SMALLER_PAGES[0] <= HUGE_PAGE ? SMALLER_PAGES[0] : SMALLER_PAGES[1]
}

export interface ScanOptions {
  get: HorizonGet
  limiter: Limiter
  asset: AssetId
  /** Reads Horizon's current supply figures. */
  readSupply: (options?: RequestOptions) => Promise<Supply>
  idleMs?: number
  recoveryMs?: number[]
}

export function describeAccount(record: HorizonAccount, asset: AssetId) {
  const line = record.balances.find(
    (item) => item.asset_code === asset.code && item.asset_issuer === asset.issuer,
  )
  if (!line) return null
  const active = record.signers.filter((signer) => signer.weight > 0)
  const weight = active.reduce((sum, signer) => sum + signer.weight, 0)
  const holder = (): HolderRecord => ({
    account: record.account_id,
    authorization: line.is_authorized
      ? 'authorized'
      : line.is_authorized_to_maintain_liabilities
        ? 'maintain_liabilities'
        : 'unauthorized',
    cannotSign: weight < Math.max(1, record.thresholds.med_threshold),
    activeSigners: active.length,
    homeDomain: record.home_domain || null,
    evidenceUrl: `${HORIZON_URL}/accounts/${record.account_id}`,
  })
  return { balance: line.balance, holder }
}

export async function createScan(options: ScanOptions) {
  const { get, limiter, asset, readSupply, idleMs, recoveryMs } = options
  const assetKey = `${asset.code}:${asset.issuer}`
  const startSupply = await readSupply()
  let latestSupply = startSupply
  const expected = trustlineTotals(startSupply).count

  const accounts = createTally<HolderRecord>(TOP_HOLDERS)
  const pools = createTally<PoolRecord>(TOP_HOLDERS)
  const startedAt = new Date().toISOString()
  let updatedAt = startedAt
  let latestLedger: number | null = null
  let requests = 0
  let records = 0
  let retries = 0
  let duplicates = 0
  const unreadable = { accounts: 0, pools: 0 }
  let refreshFailed = false
  let run = { at: Date.now(), found: 0 }

  async function fetchPage<T>(path: string, params: Record<string, string>, size: number) {
    const response = await get<HorizonPage<T>>(path, { ...params, limit: String(size) }, { signal: runner.signal })
    const page = response.body?._embedded?.records
    if (!Array.isArray(page)) {
      throw new HorizonError('upstream', 'Horizon returned an unexpected response.', response.url, 0)
    }
    requests++
    records += page.length
    retries += response.retries
    latestLedger = Math.max(latestLedger ?? 0, response.latestLedger ?? 0) || null
    updatedAt = response.retrievedAt
    return { page, healthy: response.retries === 0, bytes: response.size ?? 0 }
  }

  /**
   * Reads one page. The cursor moves with each counted record, so a retry after
   * a failure part-way through a page never counts a record twice.
   */
  async function step(task: Task): Promise<StepResult> {
    const cursor: Record<string, string> = task.cursor ? { cursor: task.cursor } : {}
    const from = task.cursor
    // The size asked for, as a page shorter than this is the last one.
    const { size } = task
    let length: number
    let healthy: boolean

    if (task.kind === 'accounts') {
      const result = await fetchPage<HorizonAccount>('/accounts', { asset: assetKey, ...cursor }, size).catch((error: unknown) => {
        // The same records are asked for again, fewer at a time.
        if (error instanceof HorizonError && error.kind === 'timeout') task.size = SMALLER_PAGES.find((one) => one < size) ?? size
        throw error
      })
      length = result.page.length
      healthy = result.healthy
      for (const record of result.page) {
        // Keys ascend strictly, so one at or below the last was already counted.
        if (record.account_id <= task.cursor) {
          duplicates++
          continue
        }
        if (task.end === null || record.account_id < task.end) {
          const found = describeAccount(record, asset)
          if (found) accounts.add(found.balance, found.holder)
          else unreadable.accounts++
        }
        task.cursor = record.account_id
      }
      task.size = nextPageSize(result.bytes, length)
    } else {
      const result = await fetchPage<HorizonPool>('/liquidity_pools', { reserves: assetKey, ...cursor }, size)
      length = result.page.length
      healthy = result.healthy
      for (const pool of result.page) {
        if (pool.id <= task.cursor) {
          duplicates++
          continue
        }
        const reserve = pool.reserves.find((item) => item.asset === assetKey)
        if (!reserve) unreadable.pools++
        else pools.add(reserve.amount, () => ({
          id: pool.id,
          pairedWith: pool.reserves
            .filter((item) => item !== reserve)
            .map((item) => (item.asset === 'native' ? 'XLM' : item.asset.split(':')[0]))
            .join(', '),
          evidenceUrl: `${HORIZON_URL}/liquidity_pools/${pool.id}`,
        }))
        task.cursor = pool.id
      }
    }

    const stuck = length >= size && task.cursor === from
    if (stuck) throw new HorizonError('upstream', 'Horizon repeated a page.', HORIZON_URL, 0, { permanent: true })
    const done = length < size || (task.end !== null && task.cursor >= task.end)
    return { healthy, done }
  }

  const runner = createRunner<Task>({
    limiter,
    owner: assetKey,
    step,
    idleMs,
    recoveryMs,
    async onDrained() {
      // Balances moved while the scan ran, so compare against current figures.
      try {
        latestSupply = await readSupply({ signal: runner.signal })
        refreshFailed = false
      } catch (error) {
        if (runner.signal.aborted) throw error
        refreshFailed = true
      }
    },
  })
  runner.add([
    { kind: 'pools', cursor: '', end: null, size: PAGE_SIZE },
    ...splitKeySpace(expected ?? 0).map((range) => ({ ...range, kind: 'accounts' as const, size: SMALLER_PAGES[0] })),
  ])
  const isComplete = (kind: Task['kind']) => runner.remaining((task) => task.kind === kind) === 0

  return {
    /** Large scans wait for each other, so that small ones are not held up. */
    large: expected === null || estimateRequests(expected) > AUTO_START_REQUESTS,
    /** Only totals and the largest accounts are kept, whatever the asset. */
    size: () => 300_000,
    start: () =>
      runner.start(() => {
        run = { at: Date.now(), found: accounts.count }
      }),
    pause: runner.pause,
    settled: runner.settled,
    get state() {
      return runner.state
    },
    get recovery() {
      return runner.recovery
    },
    snapshot(): StartedJob<ScanProgress, HolderAnalysis> {
      runner.touch()
      const { state, pauseReason, failedCount, lastError } = runner
      const accountsComplete = isComplete('accounts')
      const poolsComplete = isComplete('pools')
      const allRead = unreadable.accounts + unreadable.pools === 0
      const complete = accountsComplete && poolsComplete
      const seconds = (Date.now() - run.at) / 1000
      const rate = (accounts.count - run.found) / seconds
      const remaining = expected === null ? null : Math.max(0, expected - accounts.count)

      // Never less than the hourly request limit allows.
      const secondsRemaining =
        state === 'running' && !runner.recovery && remaining !== null && seconds > 3 && rate > 0
          ? Math.max(Math.ceil(remaining / rate), minimumSeconds(estimateRequests(remaining)))
          : null

      const errors: string[] = []
      if (failedCount > 0) errors.push(`${failedCount} key ranges could not be read.`)
      if (lastError && !complete) errors.push(lastError)
      if (!allRead) errors.push(`${unreadable.accounts + unreadable.pools} records did not show a balance of this asset and were skipped, so this scan is not complete.`)
      if (refreshFailed) errors.push('Supply could not be re-read after the scan, so the starting figures are used.')

      return {
        state,
        pauseReason,
        progress: {
          trustlinesFound: accounts.count,
          trustlinesExpected: expected,
          percent: accountsComplete
            ? 100
            : expected
              ? Math.min(99, Math.floor((accounts.count / expected) * 100))
              : null,
          requests,
          concurrency: limiter.limit,
          secondsRemaining,
        },
        section: {
          data: analyseHolders({
            accounts,
            pools,
            // A skipped record could hold any balance.
            accountsComplete: accountsComplete && unreadable.accounts === 0,
            poolsComplete: poolsComplete && unreadable.pools === 0,
            duplicatesSkipped: duplicates,
            startSupply,
            latestSupply,
          }),
          coverage: {
            status: complete && allRead ? 'complete' : 'partial',
            source: SOURCE,
            endpoint: 'GET /accounts and GET /liquidity_pools',
            url: `${HORIZON_URL}/accounts?asset=${assetKey}&limit=${PAGE_SIZE}`,
            scope: `asset=${assetKey}. Lists accounts and liquidity pools. Contracts and claimable balances are included as totals only.`,
            timeWindow: `Current balances, read between ${startedAt.slice(0, 19).replace('T', ' ')} and ${updatedAt.slice(0, 19).replace('T', ' ')} UTC. Not a single-ledger snapshot.`,
            pages: requests,
            records,
            paginationComplete: complete,
            resourceLimits: [],
            errors,
            retries,
            retrievedAt: updatedAt,
            latestLedger,
          },
          notes: [
            'Horizon does not list contract holders, so contracts are not ranked. A contract could hold more than the accounts shown.',
            'One person or organization can control several accounts, and one account can hold funds for many people. These figures describe accounts, not owners.',
            'Home domains are set by the account and have not been verified.',
          ],
        },
      }
    },
  }
}
