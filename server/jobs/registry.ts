import type { Job, StartedJob } from '../../shared/jobs.ts'

/** A finished job is a small summary, so keeping several costs little. */
const MAX_KEPT = 50

export interface RunningJob<P, D> {
  start(): void
  pause(): void
  snapshot(): StartedJob<P, D>
  readonly state: 'running' | 'paused' | 'finished'
}

/** Jobs held in server memory, so a page reload does not lose progress. */
export function createJobRegistry<T, P, D, J extends RunningJob<P, D> = RunningJob<P, D>>(
  keyOf: (target: T) => string,
  create: (target: T) => J | Promise<J>,
) {
  const jobs = new Map<string, Promise<J>>()

  async function makeRoom() {
    for (const [key, pending] of jobs) {
      if (jobs.size < MAX_KEPT) return
      const job = await pending.catch(() => null)
      if (job?.state !== 'running') jobs.delete(key)
    }
  }

  async function read(target: T): Promise<Job<P, D>> {
    const job = await jobs.get(keyOf(target))
    return job ? job.snapshot() : { state: 'not_started' }
  }

  return {
    read,
    /** The live job, for actions beyond start and pause. */
    find: (target: T) => jobs.get(keyOf(target)),
    async start(target: T, restart: boolean): Promise<Job<P, D>> {
      const key = keyOf(target)
      const existing = jobs.get(key)
      if (existing && restart && (await existing).state !== 'running' && jobs.get(key) === existing) {
        jobs.delete(key)
      }
      if (!jobs.has(key)) await makeRoom()
      let pending = jobs.get(key)
      if (!pending) {
        pending = Promise.resolve(create(target))
        jobs.set(key, pending)
        pending.catch(() => jobs.delete(key))
      }
      const job = await pending
      job.start()
      return job.snapshot()
    },
    async pause(target: T): Promise<Job<P, D>> {
      ;(await jobs.get(keyOf(target)))?.pause()
      return read(target)
    },
  }
}
