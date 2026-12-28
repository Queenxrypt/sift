import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { CancelledError, HorizonError } from '../../server/horizon/client.ts'
import { createLimiter } from '../../server/horizon/limiter.ts'
import { createPool, type RunningJob } from '../../server/jobs/pool.ts'
import { createJobRegistry } from '../../server/jobs/registry.ts'
import { createRunner, IDLE_MS } from '../../server/jobs/runner.ts'

const quiet = (t: TestContext) => t.mock.method(console, 'error', () => {})
const sleep = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms))

test('an unexpected error in any hook pauses the job, and the server carries on', async (t) => {
  quiet(t)
  const unhandled: unknown[] = []
  const note = (error: unknown) => unhandled.push(error)
  process.on('unhandledRejection', note)
  const broken = () => { throw new TypeError('bad record') }
  const step = async () => ({ healthy: true, done: true })
  const failing = async () => { throw new HorizonError('upstream', 'No.', '', 0) }
  for (const [name, hooks] of Object.entries({
    onDrained: { step, onDrained: broken },
    'async onDrained': { step, onDrained: async () => broken() },
    tolerate: { step: failing, tolerate: broken },
    step: { step: async () => broken() },
  })) {
    const runner = createRunner<string>({ limiter: createLimiter({ cooldownMs: 0 }), ...hooks })
    runner.add(['a', 'b'])
    runner.start()
    await runner.settled()
    assert.deepEqual([runner.state, runner.pauseReason], ['paused', 'errors'], name)
    assert.ok(runner.lastError, name)
  }
  const runner = createRunner<string>({ limiter: createLimiter(), step })
  runner.add(['a'])
  runner.start(broken)
  await runner.settled()
  assert.equal(runner.state, 'paused')
  await sleep(5)
  process.off('unhandledRejection', note)
  assert.deepEqual(unhandled, [])
})

test('a job stopped by an unexpected error keeps its work, and can resume', async (t) => {
  quiet(t)
  let broken = true
  const done: string[] = []
  const limiter = createLimiter({ cooldownMs: 0 })
  const runner = createRunner<string>({
    limiter,
    step: async (task) => {
      if (broken && task === 'b') throw new HorizonError('upstream', 'No.', '', 0)
      done.push(task)
      return { healthy: true, done: true }
    },
    tolerate: () => { throw new TypeError('bug') },
    onDrained: () => { if (broken) throw new TypeError('bug') },
  })
  runner.add(['a', 'b', 'c'])
  runner.start()
  await runner.settled()
  broken = false
  runner.start()
  await runner.settled()
  assert.equal(runner.state, 'finished')
  assert.deepEqual(done.sort(), ['a', 'b', 'c'])
  // Every place in the limiter was given back.
  await Promise.all(Array.from({ length: limiter.limit }, () => limiter.acquire()))
})

/** Reads 40 numbers in pages of 1 from each of 8 tasks, stopping as `get` would. */
function counting(ms = 3) {
  interface Task { at: number; end: number }
  const seen: number[] = []
  let tolerated = 0
  const limiter = createLimiter({ start: 4, cooldownMs: 0 })
  const runner = createRunner<Task>({
    limiter,
    tolerate: () => (tolerated++, true),
    step: async (task) => {
      const { signal } = runner
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, ms)
        signal.addEventListener('abort', () => { clearTimeout(timer); reject(new CancelledError()) }, { once: true })
      })
      seen.push(task.at++)
      return { healthy: true, done: task.at === task.end }
    },
  })
  runner.add(Array.from({ length: 8 }, (_, i) => ({ at: i * 5, end: i * 5 + 5 })))
  return { runner, seen, limiter, tolerated: () => tolerated }
}

test('pausing at any moment loses nothing and repeats nothing', async () => {
  for (let round = 0; round < 8; round++) {
    const { runner, seen, tolerated } = counting()
    for (let pauses = 0; runner.state !== 'finished'; pauses++) {
      runner.start()
      if (pauses < 6) setTimeout(runner.pause, (round * 3 + pauses * 5) % 13)
      await runner.settled()
    }
    assert.deepEqual(seen.sort((a, b) => a - b), Array.from({ length: 40 }, (_, i) => i))
    assert.equal(tolerated(), 0)
  }
})

test('a pause takes effect at once, and a quick resume carries on', async () => {
  const { runner, seen, limiter } = counting(5_000)
  runner.start()
  await sleep(5)
  const from = Date.now()
  runner.pause()
  await runner.settled()
  assert.ok(Date.now() - from < 500)
  assert.equal(runner.state, 'paused')
  // A pause is not a sign of trouble, so requests do not slow down.
  assert.equal(limiter.limit, 4)
  runner.start()
  runner.pause()
  runner.start()
  await sleep(5)
  assert.equal(runner.state, 'running')
  runner.pause()
  await runner.settled()
  assert.deepEqual(seen, [])
})

test('a request that times out gets one more try, at the back of the queue', async () => {
  const order: string[] = []
  const runner = createRunner<string>({
    limiter: createLimiter({ start: 1, max: 1 }),
    recoveryMs: [],
    step: async (task) => {
      order.push(task)
      if (task === 'hung') throw new HorizonError('timeout', 'Late.', '', 2)
      return { healthy: true, done: true }
    },
  })
  runner.add(['hung', 'a', 'b'])
  runner.start()
  await runner.settled()
  assert.deepEqual(order, ['hung', 'a', 'b', 'hung'])
  assert.deepEqual([runner.state, runner.pauseReason, runner.failedCount], ['paused', 'errors', 1])
})

test('an unwatched job pauses even while it waits, but not between slow checks', async () => {
  // Hidden browser tabs may ask only once a minute.
  assert.ok(IDLE_MS >= 2 * 60_000 && IDLE_MS <= 3 * 60_000)
  const waiting = createRunner<string>({
    limiter: createLimiter(),
    idleMs: 40,
    step: () => new Promise((_resolve, reject) => waiting.signal.addEventListener('abort', () => reject(new CancelledError()))),
  })
  waiting.add(['a'])
  waiting.start()
  const checks = setInterval(waiting.touch, 10)
  await sleep(100)
  assert.equal(waiting.state, 'running')
  clearInterval(checks)
  await waiting.settled()
  assert.deepEqual([waiting.state, waiting.pauseReason], ['paused', 'idle'])
})

/** A job that runs until it is told to finish. */
function fakeJob(extra: Partial<RunningJob<unknown, unknown>> = {}) {
  let state: 'running' | 'paused' | 'finished' = 'paused'
  let end = () => {}
  let run = Promise.resolve()
  const stop = (next: typeof state) => { state = next; end() }
  const job = {
    starts: 0,
    start() {
      if (state === 'running') return
      state = 'running'
      job.starts++
      run = new Promise((resolve) => (end = resolve))
    },
    pause: () => { if (state === 'running') stop('paused') },
    finish: () => stop('finished'),
    settled: () => run,
    snapshot: () => ({ state, pauseReason: null, progress: {}, section: {} }) as never,
    get state() { return state },
    ...extra,
  }
  return job
}

function world(options = {}, extra: (name: string) => Partial<RunningJob<unknown, unknown>> = () => ({})) {
  let time = Date.parse('2026-12-27T12:00:00Z')
  const now = () => time
  const pool = createPool({ now, ...options })
  const jobs = new Map<string, ReturnType<typeof fakeJob>>()
  let outdated = false
  const registry = createJobRegistry<string, unknown, unknown, ReturnType<typeof fakeJob>>({
    pool, now, kind: 'test', keyOf: (name) => name,
    create: (name) => {
      const job = fakeJob(extra(name))
      jobs.set(name, job)
      return job
    },
    outdated: async () => outdated,
  })
  return { pool, registry, jobs, wait: (ms: number) => { time += ms }, setOutdated: () => { outdated = true } }
}

test('runs a limited number of scans, and starts the next as each ends', async () => {
  const { pool, registry, jobs } = world({ scans: 6, queue: 200 })
  const names = Array.from({ length: 120 }, (_, i) => `asset ${i}`)
  await Promise.all(names.map((name) => registry.start(name, false)))
  assert.deepEqual(pool.counts, { running: 6, queued: 114, kept: 120 })
  const seventh = await registry.read('asset 6')
  assert.ok(seventh.state === 'queued' && seventh.ahead === 0)
  jobs.get('asset 2')!.finish()
  await sleep()
  assert.equal((await registry.read('asset 6')).state, 'running')
  assert.equal(pool.counts.running, 6)
})

test('large scans wait for each other without holding up small ones', async () => {
  const { registry, jobs } = world({}, (name) => ({ large: name.startsWith('large') }))
  for (const name of ['large 1', 'large 2', 'large 3', 'small']) await registry.start(name, false)
  assert.equal((await registry.read('large 3')).state, 'queued')
  assert.equal((await registry.read('small')).state, 'running')
  // A pause gives up the place, and resuming asks for one again.
  await registry.pause('large 1')
  await sleep()
  assert.equal((await registry.read('large 3')).state, 'running')
  await registry.start('large 1', false)
  assert.equal((await registry.read('large 1')).state, 'queued')
  jobs.get('large 2')!.finish()
  await sleep()
  assert.equal((await registry.read('large 1')).state, 'running')
})

test('a queue place can be given up, and lapses when nobody is watching', async () => {
  const { registry, jobs, wait } = world({ scans: 1 })
  for (const name of ['a', 'b', 'c', 'd']) await registry.start(name, false)
  assert.equal((await registry.pause('b')).state, 'paused')
  wait(IDLE_MS + 1)
  await registry.read('d')
  jobs.get('a')!.finish()
  await sleep()
  const [c, d] = [await registry.read('c'), await registry.read('d')]
  assert.ok(c.state === 'paused' && c.pauseReason === 'idle')
  assert.equal(d.state, 'running')
  assert.equal(jobs.get('b')!.starts, 0)
})

test('a full queue says so instead of growing', async () => {
  const { registry } = world({ scans: 1, queue: 2 })
  for (const name of ['a', 'b', 'c']) await registry.start(name, false)
  await assert.rejects(registry.start('d', false), (error: { detail?: { code: string } }) => error.detail?.code === 'busy')
})

test('a finished scan is shared for ten minutes, unless there is newer data', async () => {
  const { registry, jobs, wait, setOutdated } = world()
  await registry.start('a', false)
  const first = jobs.get('a')!
  first.finish()
  const done = await registry.read('a')
  assert.ok(done.state === 'finished' && done.restartAt === '2026-12-27T12:10:00.000Z')
  await sleep()
  assert.equal((await registry.start('a', true)).state, 'finished')
  assert.equal(jobs.get('a'), first)
  wait(10 * 60_000)
  assert.equal((await registry.start('a', true)).state, 'running')
  assert.notEqual(jobs.get('a'), first)
  const second = jobs.get('a')!
  second.finish()
  await sleep()
  setOutdated()
  assert.equal((await registry.start('a', true)).state, 'running')
  assert.notEqual(jobs.get('a'), second)
})

test('memory is freed from the jobs read longest ago, never from running ones', async () => {
  const { pool, registry, jobs, wait } = world({ maxBytes: 250 }, () => ({ size: () => 100 }))
  for (const name of ['a', 'b', 'c', 'running']) {
    await registry.start(name, false)
    wait(1000)
  }
  for (const name of ['a', 'b', 'c']) jobs.get(name)!.finish()
  await sleep()
  // Over the limit, but someone may still be reading these.
  assert.equal(pool.counts.kept, 4)
  wait(IDLE_MS - 1500)
  await registry.read('a')
  await registry.read('running')
  wait(5000)
  jobs.get('running')!.pause()
  await sleep()
  await registry.start('running', false)
  const states = await Promise.all(['a', 'b', 'c', 'running'].map(async (name) => (await registry.read(name)).state))
  assert.deepEqual(states, ['finished', 'not_started', 'not_started', 'running'])
  assert.equal(pool.counts.kept, 2)
})

test('keeps at most 20 finished jobs of a kind, and queued work counts as more', async () => {
  const { pool, registry, jobs, wait } = world()
  for (let i = 0; i < 30; i++) {
    await registry.start(`${i}`, false)
    jobs.get(`${i}`)!.finish()
    await sleep()
    wait(IDLE_MS + 1)
  }
  assert.equal(pool.counts.kept, 20)
  // More work on a finished job goes through the same queue.
  let extended = 0
  assert.equal((await registry.extend('29', () => extended++)).state, 'finished')
  assert.equal(extended, 1)
  assert.equal((await registry.extend('0', () => extended++)).state, 'not_started')
  assert.equal(extended, 1)
})

test('a job that fails to launch gives up its place', async (t) => {
  quiet(t)
  const { registry } = world({ scans: 1 }, (name) => (name === 'broken' ? { start: () => { throw new TypeError('bug') } } : {}))
  await registry.start('broken', false)
  await registry.start('next', false)
  await sleep()
  assert.equal((await registry.read('next')).state, 'running')
})

test('closing the pool stops every job', async () => {
  const { pool, registry, jobs } = world({ scans: 2 })
  for (const name of ['a', 'b', 'c']) await registry.start(name, false)
  await pool.close()
  await sleep()
  assert.deepEqual([...jobs.values()].map((job) => job.state), ['paused', 'paused', 'paused'])
  assert.equal(pool.counts.running, 0)
})
