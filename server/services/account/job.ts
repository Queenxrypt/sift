import type {
  AccountCreation,
  AccountInvestigation,
  AccountProfile,
  AccountProgress,
  PoolMembership,
} from '../../../shared/account.ts'
import type { AssetId } from '../../../shared/assetId.ts'
import { parseAmount } from '../../../shared/decimal.ts'
import { PAGE_SIZE } from '../../../shared/holders.ts'
import type { StartedJob } from '../../../shared/jobs.ts'
import { HORIZON_URL, HorizonError, type HorizonGet } from '../../horizon/client.ts'
import { readHistoryStart } from '../../horizon/history.ts'
import type { Limiter } from '../../horizon/limiter.ts'
import type {
  HorizonAccount,
  HorizonEffect,
  HorizonOperation,
  HorizonPage,
  HorizonPool,
} from '../../horizon/types.ts'
import { createRunner, type StepResult } from '../../jobs/runner.ts'
import { SOURCE } from '../asset.ts'
import { createActivity } from './activity.ts'
import { describeProfile } from './profile.ts'

/** Pages of history read at first, and each time older activity is requested. */
const FIRST_PAGES = 10
const OLDER_PAGES = 20
/** Asked for after a timeout, as some busy accounts have very large records. */
const SMALLER_PAGE = 50
/** A sponsored account has other operations just before the one creating it. */
const CREATION_LOOKUP = 5

type Task =
  | { kind: 'profile' }
  | { kind: 'creation' }
  | { kind: 'window' }
  | { kind: 'pools'; cursor: string }
  | { kind: 'history' }
  | { kind: 'verify'; operation: string }

export interface AccountOptions {
  get: HorizonGet
  limiter: Limiter
  asset: AssetId
  account: string
  idleMs?: number
  recoveryMs?: number[]
  /** False skips checking the largest transfers, when only the history is needed. */
  verifyLargest?: boolean
}

const codeOf = (key: string) => (key === 'native' ? 'XLM' : key.split(':')[0]!)

export function createAccountJob(options: AccountOptions) {
  const { get, limiter, asset, account, idleMs, recoveryMs } = options
  const assetKey = `${asset.code}:${asset.issuer}`
  const activity = createActivity(account, assetKey)
  const history: Extract<Task, { kind: 'history' }> = { kind: 'history' }
  const cursors = { operations: '', effects: '' }
  const read = { operations: 0, effects: 0 }

  let profile: AccountProfile | null = null
  let exists: boolean | null = null
  let creation: AccountCreation | null = null
  let historyStart: string | null = null
  const pools: PoolMembership[] = []
  const poolShares = new Map<string, string>()
  const verified = new Set<string>()
  const gaps: string[] = []
  /** In pages of 200, so smaller pages use up part of one. */
  let pagesLeft = FIRST_PAGES
  let pageSize = PAGE_SIZE
  let requests = 0
  let records = 0
  let retries = 0
  let updatedAt = new Date().toISOString()
  let latestLedger: number | null = null

  async function request<T>(path: string, params: Record<string, string> = {}) {
    const response = await get<T>(path, params, { signal: runner.signal })
    requests++
    retries += response.retries
    updatedAt = response.retrievedAt
    latestLedger = Math.max(latestLedger ?? 0, response.latestLedger ?? 0) || null
    return { body: response.body, ledger: response.latestLedger, healthy: response.retries === 0 }
  }

  async function page<T>(path: string, params: Record<string, string>) {
    const { body, healthy } = await request<HorizonPage<T>>(path, params)
    const items = body?._embedded?.records
    if (!Array.isArray(items)) {
      throw new HorizonError('upstream', 'Horizon returned an unexpected response.', path, 0)
    }
    records += items.length
    return { items, healthy }
  }

  /** Horizon answers 404 for an account with no activity in its history. */
  async function historyPage<T>(path: string, params: Record<string, string>) {
    try {
      return await page<T>(path, params)
    } catch (error) {
      if (!(error instanceof HorizonError) || error.kind !== 'not_found' || params.cursor) throw error
      requests++
      return { items: [] as T[], healthy: true }
    }
  }

  async function readHistory(): Promise<StepResult> {
    const list = activity.next()
    if (!list) return { healthy: true, done: true }
    // The size asked for, as a page shorter than this is the last one.
    const size = pageSize
    const params: Record<string, string> = {
      order: 'desc',
      limit: String(size),
      ...(cursors[list] ? { cursor: cursors[list] } : {}),
    }
    let healthy: boolean
    let length: number
    if (list === 'operations') {
      const result = await historyPage<HorizonOperation>(`/accounts/${account}/operations`, params)
      activity.addOperations(result.items, result.items.length < size)
      cursors.operations = result.items.at(-1)?.paging_token ?? cursors.operations
      ;({ healthy } = result)
      length = result.items.length
    } else {
      const result = await historyPage<HorizonEffect>(`/accounts/${account}/effects`, params)
      activity.addEffects(result.items, result.items.length < size)
      cursors.effects = result.items.at(-1)?.paging_token ?? cursors.effects
      ;({ healthy } = result)
      length = result.items.length
    }
    read[list] += length
    pagesLeft -= size / PAGE_SIZE
    return { healthy, done: activity.reachedStart || pagesLeft <= 0 }
  }

  async function step(task: Task): Promise<StepResult> {
    switch (task.kind) {
      case 'profile': {
        let healthy = true
        try {
          const result = await request<HorizonAccount>(`/accounts/${account}`)
          healthy = result.healthy
          records++
          exists = true
          profile = describeProfile(result.body, asset)
          activity.setBalanceLedger(result.ledger)
          for (const line of result.body.balances) {
            if (line.liquidity_pool_id) poolShares.set(line.liquidity_pool_id, line.balance)
          }
          if (poolShares.size > 0) runner.add([{ kind: 'pools', cursor: '' }])
        } catch (error) {
          if (!(error instanceof HorizonError) || error.kind !== 'not_found') throw error
          exists = false
        }
        // Read after the balance, so that nothing between the two is missed.
        runner.add([history])
        return { healthy, done: true }
      }
      case 'creation': {
        const { items, healthy } = await historyPage<HorizonOperation>(`/accounts/${account}/operations`, {
          order: 'asc',
          limit: String(CREATION_LOOKUP),
        })
        const created = items.find((item) => item.type === 'create_account' && item.account === account)
        if (created) {
          creation = {
            createdAt: created.created_at,
            creator: created.funder ?? created.source_account,
            startingBalance: created.starting_balance ?? '0.0000000',
            evidenceUrl: `${HORIZON_URL}/operations/${created.id}`,
          }
        }
        return { healthy, done: true }
      }
      case 'window': {
        historyStart = await readHistoryStart(request)
        return { healthy: true, done: true }
      }
      case 'pools': {
        const { items, healthy } = await page<HorizonPool>('/liquidity_pools', {
          account,
          limit: String(PAGE_SIZE),
          ...(task.cursor ? { cursor: task.cursor } : {}),
        })
        for (const pool of items) {
          pools.push({
            id: pool.id,
            assets: pool.reserves.map((reserve) => codeOf(reserve.asset)),
            holdsAsset: pool.reserves.some((reserve) => reserve.asset === assetKey),
            shares: poolShares.get(pool.id) ?? '0.0000000',
            evidenceUrl: `${HORIZON_URL}/liquidity_pools/${pool.id}`,
          })
          task.cursor = pool.id
        }
        return { healthy, done: items.length < PAGE_SIZE }
      }
      case 'history':
        return readHistory().catch((error: unknown) => {
          if (error instanceof HorizonError && error.kind === 'timeout') pageSize = SMALLER_PAGE
          throw error
        })
      case 'verify': {
        const { body, healthy } = await request<HorizonOperation>(`/operations/${task.operation}`, {
          join: 'transactions',
        })
        records++
        for (const { item } of activity.largest) {
          if (item.operation !== task.operation) continue
          item.transaction = body.transaction_hash
          item.check = {
            successful: body.transaction_successful,
            ledger: body.transaction?.ledger ?? null,
            memo: body.transaction?.memo ?? null,
            operations: body.transaction?.operation_count ?? 1,
          }
        }
        return { healthy, done: true }
      }
    }
  }

  const MISSING: Partial<Record<Task['kind'], string>> = {
    creation: 'The account’s first records could not be read.',
    window: 'The start of Horizon’s history could not be read.',
    pools: 'Liquidity pool details could not be read.',
    verify: 'One of the largest transfers could not be checked against its transaction.',
  }

  const runner = createRunner<Task>({
    limiter,
    owner: assetKey,
    idleMs,
    recoveryMs,
    step,
    tolerate(task) {
      const gap = MISSING[task.kind]
      if (gap) gaps.push(gap)
      return gap !== undefined
    },
    onDrained() {
      if (options.verifyLargest === false) return
      const unchecked = new Set(activity.largest.map(({ item }) => item.operation).filter((id) => !verified.has(id)))
      for (const id of unchecked) verified.add(id)
      runner.add([...unchecked].map((operation) => ({ kind: 'verify', operation })))
    },
  })
  runner.add([{ kind: 'profile' }, { kind: 'creation' }, { kind: 'window' }])

  return {
    evidence: activity.evidence,
    /** Roughly how much memory this holds, in bytes. */
    size: () => 100_000 + activity.evidence().transfers.length * 500,
    start: () => runner.start(),
    pause: runner.pause,
    settled: runner.settled,
    /** Reads further back, unless everything has been read already. */
    readOlder() {
      if (runner.state !== 'finished' || activity.reachedStart) return
      pagesLeft = OLDER_PAGES
      runner.add([history])
      runner.start()
    },
    get state() {
      return runner.state
    },
    get recovery() {
      return runner.recovery
    },
    /** Why the job stopped, if the cause was the connection or a rate limit, not this account. */
    get outage() {
      const failure = runner.state === 'paused' ? runner.lastFailure : null
      return failure?.kind === 'network' || failure?.kind === 'rate_limited' ? failure : null
    },
    snapshot(): StartedJob<AccountProgress, AccountInvestigation> {
      runner.touch()
      const { state, pauseReason, failedCount, lastError } = runner
      const isIssuer = account === asset.issuer
      const complete = state === 'finished' && activity.reachedStart && gaps.length === 0
      const balance =
        isIssuer || !profile ? null : parseAmount(profile.assetBalance?.balance ?? '0')
      const summary = activity.summary(balance)
      const errors = [...new Set(gaps)]
      if (failedCount > 0) errors.push(`${failedCount} queries could not be completed.`)
      if (lastError && state !== 'finished') errors.push(lastError)

      return {
        state,
        pauseReason,
        progress: {
          requests,
          operations: read.operations,
          effects: read.effects,
          oldest: activity.oldest,
        },
        section: {
          data: {
            account,
            isIssuer,
            exists,
            profile,
            creation,
            historyStart,
            pools: pools.toSorted((a, b) => Number(b.holdsAsset) - Number(a.holdsAsset)),
            activity: summary,
          },
          coverage: {
            status: complete ? 'complete' : 'partial',
            source: SOURCE,
            endpoint: 'GET /accounts/{id}, its /operations and /effects, /liquidity_pools and /operations/{id}',
            url: `${HORIZON_URL}/accounts/${account}/operations?order=desc&limit=${PAGE_SIZE}`,
            scope: `Account ${account}. Transfers of ${assetKey}.`,
            timeWindow: summary.from
              ? `${summary.from.slice(0, 16).replace('T', ' ')} to ${summary.to!.slice(0, 16).replace('T', ' ')} UTC.${activity.reachedStart ? ` This is everything Horizon keeps${historyStart ? `, from ${historyStart}` : ''}.` : ''}`
              : activity.reachedStart
                ? `No records${historyStart ? ` since ${historyStart}` : ''}, when Horizon’s history begins.`
                : 'No activity read yet.',
            pages: requests,
            records,
            paginationComplete: activity.reachedStart,
            resourceLimits:
              state === 'finished' && !activity.reachedStart
                ? ['Older activity exists and has not been read.']
                : [],
            errors,
            retries,
            retrievedAt: updatedAt,
            latestLedger,
          },
          notes: [
            'An account is not a person. These records do not show who controls an account, or whether two accounts share an owner.',
            'Failed transactions are left out, as they moved nothing except the network fee.',
            'Transfers inside smart contracts appear only where they changed this account’s own balance.',
          ],
        },
      }
    },
  }
}
