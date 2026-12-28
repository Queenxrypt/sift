import type { Job } from '../../shared/jobs.ts'
import type { Entry, Lane, Pool, RunningJob } from './pool.ts'

/** The most jobs of one kind kept, whatever their size. */
const MAX_KEPT = 20
/** Everyone who opens an asset shares its scans, so one visitor cannot keep repeating them. */
const RESTART_AFTER_MS = 10 * 60_000

export interface RegistryOptions<T, J> {
  pool: Pool
  /** Names the kind of job in logs. */
  kind: string
  lane?: Lane
  keyOf: (target: T) => string
  create: (target: T) => J | Promise<J>
  /** True when repeating the job now would use newer data, so it need not wait. */
  outdated?: (target: T, job: J) => Promise<boolean>
  now?: () => number
}

/** Jobs held in server memory, so a page reload does not lose progress. */
export function createJobRegistry<T, P, D, J extends RunningJob<P, D> = RunningJob<P, D>>(options: RegistryOptions<T, J>) {
  const { pool, kind, lane = 'scan', keyOf, create, outdated, now = Date.now } = options
  const jobs = new Map<string, Promise<Entry>>()
  const jobOf = (entry: Entry) => entry.job as J

  async function open(target: T): Promise<Entry> {
    const key = keyOf(target)
    const job = await create(target)
    const entry = pool.add(`${kind} ${key}`, lane, job, () => jobs.delete(key))
    const own = pool.idle().filter((one) => one !== entry && one.name.startsWith(`${kind} `))
    for (const old of own.slice(0, Math.max(0, own.length + 1 - MAX_KEPT))) pool.drop(old)
    return entry
  }

  function describe(entry: Entry): Job<P, D> {
    const restartAt = entry.finishedAt === null ? null : new Date(entry.finishedAt + RESTART_AFTER_MS).toISOString()
    return { ...(pool.read(entry) as Exclude<Job<P, D>, { state: 'not_started' }>), restartAt }
  }

  async function read(target: T): Promise<Job<P, D>> {
    const entry = await jobs.get(keyOf(target))
    return entry ? describe(entry) : { state: 'not_started' }
  }

  async function mayRestart(target: T, entry: Entry): Promise<boolean> {
    if (entry.active || entry.launch) return false
    if (entry.finishedAt === null || now() - entry.finishedAt >= RESTART_AFTER_MS) return true
    return (await outdated?.(target, jobOf(entry))) ?? false
  }

  return {
    read,
    /** The live job, for work that builds on it. */
    find: async (target: T): Promise<J | undefined> => {
      const entry = await jobs.get(keyOf(target))
      return entry && jobOf(entry)
    },
    async start(target: T, restart: boolean): Promise<Job<P, D>> {
      const key = keyOf(target)
      const existing = jobs.get(key)
      if (existing && restart) {
        const entry = await existing
        if ((await mayRestart(target, entry)) && jobs.get(key) === existing) pool.drop(entry)
      }
      let pending = jobs.get(key)
      if (!pending) {
        pending = open(target)
        jobs.set(key, pending)
        pending.catch(() => jobs.delete(key))
      }
      const entry = await pending
      if (entry.job.state !== 'finished') pool.enter(entry, () => entry.job.start())
      return describe(entry)
    },
    /** Continues a finished job with more work, when there is room for it. */
    async extend(target: T, action: (job: J) => void): Promise<Job<P, D>> {
      const entry = await jobs.get(keyOf(target))
      if (entry && entry.job.state === 'finished') pool.enter(entry, () => action(jobOf(entry)))
      return read(target)
    },
    async pause(target: T): Promise<Job<P, D>> {
      const entry = await jobs.get(keyOf(target))
      if (entry) pool.pause(entry)
      return read(target)
    },
  }
}
