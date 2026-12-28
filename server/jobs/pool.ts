import type { StartedJob, Waiting } from '../../shared/jobs.ts'
import { LookupError } from '../services/asset.ts'
import { IDLE_MS } from './runner.ts'

export interface RunningJob<P, D> {
  start(): void
  pause(): void
  /** Resolves when the current run stops. */
  settled(): Promise<void>
  snapshot(): StartedJob<P, D>
  readonly state: 'running' | 'paused' | 'finished'
  /** Set while the job is trying to reach Horizon again. */
  readonly recovery?: Waiting | null
  /** Large jobs can take an hour or more, so fewer of them run at once. */
  readonly large?: boolean
  /** Rough memory use in bytes. */
  size?(): number
}

export type Lane = 'scan' | 'account'

export interface Entry {
  readonly name: string
  readonly lane: Lane
  readonly job: RunningJob<unknown, unknown>
  /** Set while the job is queued. */
  launch: (() => void) | null
  active: boolean
  /** False from creation until the job is first asked to run. */
  started: boolean
  /** True when the job left the queue because nobody was watching. */
  idled: boolean
  lastSeen: number
  finishedAt: number | null
  /** Takes the job out of its registry. */
  forget: () => void
}

export interface PoolOptions {
  /** Scans running at once, large ones included. */
  scans?: number
  large?: number
  /** Account pages have their own places, so scans never hold them up. */
  accounts?: number
  queue?: number
  maxBytes?: number
  waiting?: () => Waiting | null
  log?: (line: string) => void
  now?: () => number
}

/** Decides which jobs run, which wait, and which finished ones are kept. */
export function createPool(options: PoolOptions = {}) {
  const { scans = 6, large = 2, accounts = 6, queue = 40, maxBytes = 200_000_000, waiting = () => null, log, now = Date.now } = options
  const entries = new Set<Entry>()
  let queued: Entry[] = []

  function hasRoom({ lane, job }: Entry): boolean {
    const active = [...entries].filter((entry) => entry.active && entry.lane === lane)
    if (lane === 'account') return active.length < accounts
    return active.length < scans && (!job.large || active.filter((entry) => entry.job.large).length < large)
  }

  async function run(entry: Entry) {
    const launch = entry.launch!
    entry.launch = null
    entry.active = true
    const from = now()
    log?.(`job: started ${entry.name}`)
    try {
      launch()
      // A pause and a quick resume keep the same place.
      do await entry.job.settled()
      while (entry.job.state === 'running')
    } catch (error) {
      // Its place must still be given up.
      console.error(error)
    }
    entry.active = false
    if (entry.job.state === 'finished') entry.finishedAt = now()
    log?.(`job: ${entry.job.state} ${entry.name} after ${Math.round((now() - from) / 1000)}s`)
    trim()
    pump()
  }

  function pump() {
    for (const entry of [...queued]) {
      const watched = now() - entry.lastSeen <= IDLE_MS
      if (watched && !hasRoom(entry)) continue
      queued = queued.filter((one) => one !== entry)
      if (watched) void run(entry)
      else {
        entry.launch = null
        entry.idled = true
      }
    }
  }

  /** Forgets the finished or paused jobs that were read longest ago. */
  function trim() {
    let bytes = 0
    for (const { job } of entries) bytes += job.size?.() ?? 0
    for (const entry of idle()) {
      if (bytes <= maxBytes) return
      bytes -= entry.job.size?.() ?? 0
      drop(entry)
      log?.(`job: removed ${entry.name} to free memory`)
    }
  }

  function drop(entry: Entry) {
    entries.delete(entry)
    entry.forget()
  }

  /**
   * Jobs that can be forgotten, longest unread first. One read moments ago may
   * still be on someone's screen, and losing it would make their page scan again.
   */
  const idle = () =>
    [...entries]
      .filter((entry) => entry.started && !entry.active && !entry.launch && now() - entry.lastSeen > IDLE_MS)
      .sort((a, b) => a.lastSeen - b.lastSeen)

  return {
    idle,
    drop,
    add(name: string, lane: Lane, job: Entry['job'], forget: () => void): Entry {
      const entry: Entry = { name, lane, job, forget, launch: null, active: false, started: false, idled: false, lastSeen: now(), finishedAt: null }
      entries.add(entry)
      return entry
    },
    /** Runs `launch` now, or once there is room for the job. */
    enter(entry: Entry, launch: () => void) {
      entry.lastSeen = now()
      entry.started = true
      if (entry.launch) return
      // Paused a moment ago, and still holding its place.
      if (entry.active) return launch()
      if (!hasRoom(entry) && queued.length >= queue) {
        throw new LookupError({ code: 'busy', message: 'SIFT is running as many scans as it can, and its queue is full. Please try again in a few minutes.' })
      }
      entry.idled = false
      entry.launch = launch
      queued.push(entry)
      trim()
      pump()
    },
    pause(entry: Entry) {
      if (entry.launch) {
        entry.launch = null
        queued = queued.filter((one) => one !== entry)
      } else entry.job.pause()
    },
    read(entry: Entry): StartedJob<unknown, unknown> {
      entry.lastSeen = now()
      const job = entry.job.snapshot()
      if (job.state === 'finished') entry.finishedAt ??= now()
      if (entry.launch) return { ...job, state: 'queued', pauseReason: null, ahead: queued.indexOf(entry) }
      if (job.state === 'running') {
        // A limit holds back the next try too, and says how long for.
        const shared = waiting()
        const limited = shared?.reason === 'rate_limited' || shared?.reason === 'budget'
        return { ...job, waiting: limited ? shared : (entry.job.recovery ?? shared) }
      }
      return entry.idled && job.state === 'paused' ? { ...job, pauseReason: 'idle' } : job
    },
    get counts() {
      return { running: [...entries].filter((entry) => entry.active).length, queued: queued.length, kept: entries.size }
    },
    /** Stops all work, for a clean shutdown. */
    async close() {
      queued = []
      const active = [...entries].filter((entry) => entry.active)
      for (const { job } of active) job.pause()
      await Promise.all(active.map(({ job }) => job.settled()))
    },
  }
}

export type Pool = ReturnType<typeof createPool>
