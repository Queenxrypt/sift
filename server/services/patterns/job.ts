import type { AssetId } from '../../../shared/assetId.ts'
import type { HolderScan } from '../../../shared/holders.ts'
import type { StartedJob } from '../../../shared/jobs.ts'
import type { Evidence, InputState, PatternAnalysis, PatternProgress } from '../../../shared/patterns.ts'
import type { Coverage, Supply } from '../../../shared/report.ts'
import { CancelledError, HORIZON_URL, HorizonError, type HorizonGet } from '../../horizon/client.ts'
import { createLimiter, type Limiter } from '../../horizon/limiter.ts'
import type { HorizonOperation } from '../../horizon/types.ts'
import { createRunner, type StepResult } from '../../jobs/runner.ts'
import { createAccountJob } from '../account/job.ts'
import { SOURCE } from '../asset.ts'
import type { OrderBookEvidence, PairEvidence } from '../trading/job.ts'
import { sharedContacts } from './accounts.ts'
import { analysePatterns } from './engine.ts'
import { type AccountEvidence, coversRecent, type PatternInput, recentStart } from './input.ts'

const TOP_HOLDERS = 10
const TOP_BY_TRADES = 4
const TOP_BY_VOLUME = 6
/** Outside addresses that dealt with several examined accounts, read in a second round. */
const SHARED_CONTACTS = 5
const SHARED_BY = 2
/** Accounts read at once. Their requests still share the main limiter. */
const ACCOUNTS_AT_ONCE = 6

export interface TradingSource {
  state: 'running' | 'paused' | 'finished'
  evidence: () => PairEvidence[]
  orderBook: () => OrderBookEvidence
  leaders: (byTrades: number, byVolume: number) => string[]
}

export interface PatternOptions {
  get: HorizonGet
  limiter: Limiter
  asset: AssetId
  supply: Supply
  holders: HolderScan
  trading: TradingSource | null
  idleMs?: number
  recoveryMs?: number[]
  now?: Date
}

type Task = { kind: 'account'; account: string } | { kind: 'verify'; operation: string }

const stateOf = (state: string | undefined): InputState =>
  state === 'finished' ? 'complete' : state === undefined || state === 'not_started' ? 'missing' : 'partial'

/**
 * Applies the pattern rules to the holder and trading scans as they stand, plus
 * the histories of the accounts those scans point to.
 */
export function createPatternJob(options: PatternOptions) {
  const { get, limiter, asset, supply, holders, trading, idleMs, recoveryMs, now = new Date() } = options
  const holderData = holders.state === 'not_started' ? null : holders.section.data
  const inputs = { holders: stateOf(holders.state), trading: stateOf(trading?.state), orderBookPages: trading?.orderBook().pages ?? 0 }
  // Taken once, so that a scan still running cannot change results part-way.
  const pairs = trading?.evidence().map((pair) => ({ ...pair, trades: [...pair.trades], days: new Map(pair.days) })) ?? null
  const orderBook = trading?.orderBook() ?? null

  const roles = new Map<string, string[]>()
  const addRole = (account: string, role: string) => roles.set(account, [...(roles.get(account) ?? []), role])
  addRole(asset.issuer, 'Issuer')
  holderData?.holders.slice(0, TOP_HOLDERS).forEach((holder, index) => addRole(holder.account, `Holder ${index + 1}`))
  for (const account of trading?.leaders(TOP_BY_TRADES, TOP_BY_VOLUME) ?? []) addRole(account, 'Active trader')

  const accounts = new Map<string, AccountEvidence>()
  /** Histories being read. Kept over a pause, so that nothing is read twice. */
  const reading = new Map<string, ReturnType<typeof createAccountJob>>()
  const failed = new Set<string>()
  const lookups = new Map<string, NonNullable<Evidence['check']>>()
  const unverified = new Set<string>()
  const queried = new Set<string>()
  let stage: 'accounts' | 'contacts' | 'verifying' = 'accounts'
  let result: Pick<PatternAnalysis, 'findings' | 'checks'> | null = null
  let requests = 0
  let records = 0
  let retries = 0
  let updatedAt = now.toISOString()
  let latestLedger: number | null = null

  function track(coverage: Pick<Coverage, 'pages' | 'records' | 'retries' | 'retrievedAt' | 'latestLedger'>) {
    requests += coverage.pages
    records += coverage.records
    retries += coverage.retries
    updatedAt = coverage.retrievedAt > updatedAt ? coverage.retrievedAt : updatedAt
    latestLedger = Math.max(latestLedger ?? 0, coverage.latestLedger ?? 0) || null
  }

  const input = (): PatternInput => ({
    asset,
    now,
    supply,
    holders:
      holderData && holders.state !== 'not_started'
        ? { data: holderData, complete: holders.state === 'finished' && holders.section.coverage.status === 'complete', readAt: holders.section.coverage.retrievedAt }
        : null,
    trading: pairs && { pairs, complete: inputs.trading === 'complete' },
    orderBook,
    // Fixed order, as accounts finish in any order.
    accounts: [...roles.keys()].flatMap((account) => accounts.get(account) ?? []),
    accountsFailed: failed.size,
  })

  async function readAccount(account: string): Promise<StepResult> {
    // Nobody asks this inner job for progress, so its own idle pause would cut a
    // long history short. It is limited by pages, and this job pauses when unwatched.
    // This job also does the recovering, so that six accounts do not each retry.
    const { signal } = runner
    const job = reading.get(account) ?? createAccountJob({ get, limiter, asset, account, idleMs: Infinity, recoveryMs: [], verifyLargest: false })
    reading.set(account, job)
    const settled = async () => {
      signal.addEventListener('abort', job.pause, { once: true })
      if (signal.aborted) job.pause()
      await job.settled()
      signal.removeEventListener('abort', job.pause)
      if (signal.aborted && job.state !== 'finished') throw new CancelledError()
    }
    job.start()
    await settled()
    const isHolder = roles.get(account)!.some((role) => role.startsWith('Holder'))
    const start = recentStart({ now } as PatternInput)
    const recent = () => coversRecent({ activity: job.evidence() } as AccountEvidence, start)
    if (job.state === 'finished' && isHolder && !recent()) {
      // Changes over 30 days need this much history, and holders matter most.
      job.readOlder()
      await settled()
    }
    // Kept in `reading`, so the next try carries on from here.
    if (job.outage) throw job.outage
    reading.delete(account)
    const { section } = job.snapshot()
    track(section.coverage)
    // History already read stays useful if reading further back failed.
    if (job.state !== 'finished' && job.evidence().from === null) {
      throw new HorizonError('timeout', 'An account history could not be read.', section.coverage.url, 0)
    }
    accounts.set(account, { account, roles: roles.get(account)!, investigation: section.data!, activity: job.evidence() })
    return { healthy: true, done: true }
  }

  async function verify(operation: string): Promise<StepResult> {
    const { signal } = runner
    await limiter.acquire(`${asset.code}:${asset.issuer}`, signal)
    let healthy: boolean | null = false
    try {
      const response = await get<HorizonOperation>(`/operations/${operation}`, {}, { signal })
      healthy = response.retries === 0
      track({ pages: 1, records: 1, retries: response.retries, retrievedAt: response.retrievedAt, latestLedger: response.latestLedger })
      lookups.set(operation, {
        transaction: response.body.transaction_hash,
        successful: response.body.transaction_successful,
        at: response.body.created_at,
      })
    } catch (error) {
      if (signal.aborted) healthy = null
      throw error
    } finally {
      limiter.release(healthy)
    }
    return { healthy: true, done: true }
  }

  const runner = createRunner<Task>({
    limiter: createLimiter({ start: ACCOUNTS_AT_ONCE, max: ACCOUNTS_AT_ONCE }),
    idleMs,
    recoveryMs,
    step: (task) => (task.kind === 'account' ? readAccount(task.account) : verify(task.operation)),
    tolerate(task) {
      if (task.kind === 'account') failed.add(task.account)
      else unverified.add(task.operation)
      return true
    },
    onDrained(): void {
      if (stage === 'accounts') {
        stage = 'contacts'
        const next = sharedContacts({ asset, accounts: [...accounts.values()] }, SHARED_BY)
          .map(({ address }) => address)
          .filter((address) => address.startsWith('G') && !roles.has(address))
          .slice(0, SHARED_CONTACTS)
        for (const account of next) addRole(account, 'Shared contact')
        if (next.length > 0) return runner.add(next.map((account) => ({ kind: 'account', account })))
      }
      if (stage === 'contacts') {
        stage = 'verifying'
        result = analysePatterns(input())
        const cited = result.findings.flatMap((finding) => finding.items.flatMap((item) => item.evidence))
        for (const { operation } of cited) if (operation) queried.add(operation)
        runner.add([...queried].map((operation) => ({ kind: 'verify', operation })))
      }
    },
  })
  runner.add([...roles.keys()].map((account) => ({ kind: 'account', account })))

  return {
    /** Roughly how much memory this holds, in bytes. */
    size: () => [...accounts.values()].reduce((sum, { activity }) => sum + activity.transfers.length * 500, 500_000),
    start: () => runner.start(),
    pause: runner.pause,
    settled: runner.settled,
    get state() {
      return runner.state
    },
    get recovery() {
      return runner.recovery
    },
    snapshot(): StartedJob<PatternProgress, PatternAnalysis> {
      runner.touch()
      const { state, pauseReason } = runner
      const findings = (result?.findings ?? []).map((finding) => ({
        ...finding,
        items: finding.items.map((item) => ({
          ...item,
          evidence: item.evidence.map((one) => (one.operation ? { ...one, check: lookups.get(one.operation) ?? null } : one)),
        })),
      }))
      const checks = result?.checks ?? []
      const studied = [...roles].map(([account, list]) => {
        const activity = accounts.get(account)?.activity
        return {
          account,
          roles: list,
          operations: activity?.operations ?? 0,
          from: activity?.from ?? null,
          to: activity?.to ?? null,
          reachedStart: activity?.reachedStart ?? false,
          read: activity !== undefined,
        }
      })
      const older = studied.filter((entry) => entry.read && !entry.reachedStart).length
      const limits: string[] = []
      if (inputs.holders !== 'complete') limits.push(inputs.holders === 'missing' ? 'The holder scan was not run, so holder rules were not checked.' : 'The holder scan had not finished.')
      if (inputs.trading !== 'complete') limits.push(inputs.trading === 'missing' ? 'The trading scan was not run, so trading rules were not checked.' : 'The trading scan had not finished.')
      if (older > 0) limits.push(`${older} of ${studied.length} accounts have older activity that was not read.`)
      const errors: string[] = []
      if (failed.size > 0) errors.push(`${failed.size} account histories could not be read.`)
      if (unverified.size > 0) errors.push(`${unverified.size} cited operations could not be read back.`)

      return {
        state,
        pauseReason,
        progress: {
          phase: stage === 'verifying' ? 'verifying' : 'accounts',
          accountsFound: roles.size,
          accountsRead: accounts.size + failed.size,
        },
        section: {
          data: result && {
            inputs,
            findings,
            checks,
            accounts: studied,
            verification: { cited: queried.size, verified: lookups.size, failed: unverified.size },
          },
          coverage: {
            // Never "complete": no free source lists every transfer of an asset.
            status: 'partial',
            source: SOURCE,
            endpoint: 'The holder and trading scans, plus GET /accounts/{id}, its /operations and /effects, and /operations/{id}',
            url: `${HORIZON_URL}/assets?asset_code=${asset.code}&asset_issuer=${asset.issuer}`,
            scope: `asset=${asset.code}:${asset.issuer}. ${checks.length} rules, ${studied.length} accounts.`,
            timeWindow: 'Each finding states its own period.',
            pages: requests,
            records,
            paginationComplete: older === 0 && failed.size === 0,
            resourceLimits: limits,
            errors,
            retries,
            retrievedAt: updatedAt,
            latestLedger,
          },
          notes: [
            'Findings describe what the records show. They do not show intent, wrongdoing, identity or shared ownership.',
            'Transfer and account rules cover the accounts listed as examined, not every holder.',
            'No finding means only that a rule was not met in the records read.',
          ],
        },
      }
    },
  }
}
