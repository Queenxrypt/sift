import type { AssetId } from '../../shared/assetId.ts'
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
export function createJobRegistry<P, D>(create: (asset: AssetId) => Promise<RunningJob<P, D>>) {
  const jobs = new Map<string, Promise<RunningJob<P, D>>>()
  const keyOf = (asset: AssetId) => `${asset.code}:${asset.issuer}`

  async function makeRoom() {
    for (const [key, pending] of jobs) {
      if (jobs.size < MAX_KEPT) return
      const job = await pending.catch(() => null)
      if (job?.state !== 'running') jobs.delete(key)
    }
  }

  async function read(asset: AssetId): Promise<Job<P, D>> {
    const job = await jobs.get(keyOf(asset))
    return job ? job.snapshot() : { state: 'not_started' }
  }

  return {
    read,
    async start(asset: AssetId, restart: boolean): Promise<Job<P, D>> {
      const key = keyOf(asset)
      const existing = jobs.get(key)
      if (existing && restart && (await existing).state !== 'running' && jobs.get(key) === existing) {
        jobs.delete(key)
      }
      if (!jobs.has(key)) await makeRoom()
      let pending = jobs.get(key)
      if (!pending) {
        pending = create(asset)
        jobs.set(key, pending)
        pending.catch(() => jobs.delete(key))
      }
      const job = await pending
      job.start()
      return job.snapshot()
    },
    async pause(asset: AssetId): Promise<Job<P, D>> {
      ;(await jobs.get(keyOf(asset)))?.pause()
      return read(asset)
    },
  }
}
