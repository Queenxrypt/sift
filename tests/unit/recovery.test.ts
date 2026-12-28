/** What a scan does by itself when Horizon cannot be reached. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { REQUESTS_PER_HOUR, RESERVED_FOR_LOOKUPS } from '../../shared/jobs.ts'
import { createHorizonClient, HorizonError, pause } from '../../server/horizon/client.ts'
import { createLimiter } from '../../server/horizon/limiter.ts'
import { createRunner, type RunnerOptions, type StepResult } from '../../server/jobs/runner.ts'

const sleep = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms))
const lost = () => new HorizonError('network', 'Could not connect to Horizon.', '', 2)

/** Reads 10 pages from each of 8 tasks. `down` decides whether a request fails. */
function scan(down: (call: number) => unknown, options: Partial<RunnerOptions<{ at: number; end: number }>> = {}) {
  const calls: { at: number; ok: boolean }[] = []
  const read: number[] = []
  let active = 0
  let together = 0
  const runner = createRunner<{ at: number; end: number }>({
    limiter: createLimiter({ start: 4, cooldownMs: 0 }),
    recoveryMs: [20, 40, 80],
    step: async (task) => {
      const failure = down(calls.length)
      calls.push({ at: Date.now(), ok: !failure })
      active++
      if (runner.recovery) together = Math.max(together, active)
      try {
        await pause(1, runner.signal)
        if (failure) throw failure
        read.push(task.at++)
        return { healthy: true, done: task.at === task.end }
      } finally {
        active--
      }
    },
    ...options,
  })
  runner.add(Array.from({ length: 8 }, (_, i) => ({ at: i * 10, end: i * 10 + 10 })))
  return { runner, calls, read, together: () => together, whole: () => assert.deepEqual(read.toSorted((a, b) => a - b), Array.from({ length: 80 }, (_, i) => i)) }
}
/** Runs until the job first waits to try again. */
async function untilWaiting(runner: { recovery: unknown }) {
  for (let i = 0; i < 500 && !runner.recovery; i++) await sleep(1)
  assert.ok(runner.recovery)
}

test('carries on by itself after an outage, losing and repeating nothing', async () => {
  let failing = 0
  const { runner, calls, whole, together } = scan((call) => call >= 20 && failing++ < 8 && lost())
  runner.start()
  await untilWaiting(runner)
  assert.equal(runner.state, 'running')
  assert.deepEqual({ ...runner.recovery, seconds: 0 }, { reason: 'recovering', seconds: 0, attempt: 1, attempts: 3 })
  assert.match(runner.lastError!, /Could not connect/)
  await runner.settled()
  assert.deepEqual([runner.state, runner.recovery, runner.lastError, runner.failedCount], ['finished', null, null, 0])
  whole()
  // While recovering, one request at a time is tried, not a burst.
  assert.equal(together(), 1)
  assert.equal(calls.filter((call) => !call.ok).length, 8)
})

test('waits longer before each try, then pauses and leaves the rest to Resume', async () => {
  let down = true
  const { runner, calls, read, whole } = scan((call) => down && call >= 20 && lost())
  runner.start()
  await runner.settled()
  assert.deepEqual([runner.state, runner.pauseReason, runner.recovery], ['paused', 'errors', null])
  assert.match(runner.lastError!, /Could not connect/)
  // One request for each of the three tries.
  const tries = calls.slice(-4)
  const gaps = tries.slice(1).map((call, i) => call.at - tries[i]!.at)
  gaps.forEach((gap, i) => assert.ok(gap >= [20, 40, 80][i]! - 2, String(gaps)))
  const before = calls.length
  await sleep(30)
  assert.equal(calls.length, before)
  const kept = read.length
  assert.ok(kept > 0)

  // Resuming gives a full set of tries again.
  runner.start()
  await runner.settled()
  assert.equal(runner.state, 'paused')
  assert.ok(calls.length - before >= 6 + 3)
  down = false
  runner.start()
  await runner.settled()
  assert.equal(runner.state, 'finished')
  whole()
})

test('a connection that keeps dropping still reaches the limit', async () => {
  // One success after every six or more failures would otherwise start the count again.
  let failures = 0
  const { runner, calls } = scan(() => (runner.recovery || failures >= 6 ? ((failures = 0), false) : (failures++, lost())))
  runner.start()
  await runner.settled()
  assert.deepEqual([runner.state, runner.pauseReason], ['paused', 'errors'])
  assert.ok(calls.length < 60, String(calls.length))
})

test('pausing stops a recovery at once, whether it is waiting or trying', async () => {
  for (const moment of ['waiting', 'trying']) {
    let down = true
    const { runner, calls, whole } = scan((call) => down && call >= 20 && lost(), { recoveryMs: moment === 'waiting' ? [60_000] : [1, 60_000] })
    runner.start()
    await untilWaiting(runner)
    if (moment === 'trying') while (runner.recovery?.seconds !== null) await sleep()
    const from = Date.now()
    runner.pause()
    await runner.settled()
    assert.ok(Date.now() - from < 500, moment)
    assert.deepEqual([runner.state, runner.pauseReason, runner.recovery], ['paused', 'user', null], moment)
    const before = calls.length
    await sleep(20)
    assert.equal(calls.length, before, moment)
    down = false
    runner.start()
    await runner.settled()
    assert.equal(runner.state, 'finished', moment)
    whole()
  }
})

test('resuming in the same moment as a pause does not hang the server', async () => {
  const { runner, whole } = scan(() => false)
  runner.start()
  await sleep(5)
  runner.pause()
  runner.start()
  await runner.settled()
  assert.equal(runner.state, 'finished')
  whole()
})

test('a scan nobody is watching does not keep trying', async () => {
  const { runner } = scan(() => lost(), { recoveryMs: [60_000], idleMs: 40 })
  runner.start()
  await runner.settled()
  assert.deepEqual([runner.state, runner.pauseReason], ['paused', 'idle'])
})

test('a lost connection never drops optional work, but a bad record still can be', async () => {
  let down = true
  const dropped: string[] = []
  const done: string[] = []
  const runner = createRunner<string>({
    limiter: createLimiter({ cooldownMs: 0 }),
    recoveryMs: [5, 5, 5, 5],
    tolerate: (task) => Boolean(dropped.push(task)),
    step: async (task) => {
      if (down) {
        setTimeout(() => (down = false), 8)
        throw lost()
      }
      if (task === 'bad') throw new HorizonError('upstream', 'Horizon returned HTTP 503.', '', 2)
      done.push(task)
      return { healthy: true, done: true }
    },
  })
  runner.add(['a', 'bad', 'b'])
  runner.start()
  await runner.settled()
  assert.deepEqual([runner.state, dropped, done.sort()], ['finished', ['bad'], ['a', 'b']])
})

test('does not try again when that cannot help, and never sooner than Horizon asked', async () => {
  const attempt = async (error: HorizonError) => {
    const made = scan(() => error, { recoveryMs: [5] })
    const from = Date.now()
    made.runner.start()
    await made.runner.settled()
    assert.equal(made.runner.pauseReason, 'errors')
    return { ms: Date.now() - from, calls: made.calls.length }
  }
  const lasting = await attempt(new HorizonError('upstream', 'Horizon returned HTTP 400.', '', 0, { permanent: true }))
  const passing = await attempt(lost())
  assert.equal(passing.calls, lasting.calls + 1)
  assert.ok((await attempt(new HorizonError('rate_limited', 'Wait.', '', 0, { waitMs: 150 }))).ms >= 148)
  // An hour's wait is for the person to decide on.
  assert.equal((await attempt(new HorizonError('rate_limited', 'Wait.', '', 0, { waitMs: 3_600_000 }))).calls, lasting.calls)
})

/** Runs tasks through the real client, on a clock that moves only when the client sleeps. */
function budgeted(reply: (call: number) => Response) {
  let time = Date.parse('2026-12-27T12:00:00Z')
  const sent: number[] = []
  const get = createHorizonClient({
    now: () => time,
    sleep: async (ms) => {
      time += ms
      await new Promise((resolve) => setImmediate(resolve))
    },
    fetch: async () => {
      sent.push(time)
      return reply(sent.length)
    },
  })
  const run = async (tasks: number, recoveryMs: number[]) => {
    const runner = createRunner<number>({
      limiter: createLimiter({ cooldownMs: 0 }),
      recoveryMs,
      step: async (task): Promise<StepResult> => {
        const { retries } = await get<unknown>(`/operations/${task}`, {}, { signal: runner.signal })
        return { healthy: retries === 0, done: true }
      },
    })
    runner.add(Array.from({ length: tasks }, (_, i) => i))
    runner.start()
    await runner.settled()
    return runner
  }
  return { get, sent, run }
}

test('every request made while recovering is counted, and there are few', async () => {
  const { get, sent, run } = budgeted(() => { throw new TypeError('fetch failed') })
  const runner = await run(50, [1, 1, 1, 1, 1, 1, 1, 1])
  assert.equal(runner.state, 'paused')
  assert.equal(get.status().requestsThisHour, sent.length)
  // At most 12 requests were under way when it stalled. Then one for each try. Each makes 3 attempts.
  assert.ok(sent.length <= (12 + 8) * 3, String(sent.length))
})

test('a recovery that meets the hourly limit waits for it, and does not use up its tries', async () => {
  const share = REQUESTS_PER_HOUR - RESERVED_FOR_LOOKUPS
  // The connection drops just before the limit, and is back only after it.
  const { sent, run } = budgeted((call) => {
    if (call > share - 20 && call <= share + 2) throw new TypeError('fetch failed')
    return Response.json({})
  })
  const runner = await run(share + 100, [1, 1, 1, 1])
  assert.equal(runner.state, 'finished')
  sent.forEach((at, i) => {
    if (i >= share) assert.ok(at - sent[i - share]! >= 3_600_000)
  })
})
