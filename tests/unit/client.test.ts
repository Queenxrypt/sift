import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHorizonClient, HorizonError, LOOKUP } from '../../server/horizon/client.ts'
import { createLimiter } from '../../server/horizon/limiter.ts'
import { createRunner } from '../../server/jobs/runner.ts'

/** A client on a clock that moves only when it sleeps, so long waits are instant. */
function clocked(reply: (call: number, time: number) => Response, options = {}) {
  let time = Date.parse('2026-12-27T12:00:00Z')
  const start = time
  const sent: number[] = []
  const get = createHorizonClient({
    now: () => time,
    sleep: async (ms) => { time += ms },
    fetch: async () => {
      sent.push((time - start) / 1000)
      return reply(sent.length, time)
    },
    ...options,
  })
  return { get, sent }
}
const limited = (after?: string, status = 429) => new Response('{}', { status, headers: after === undefined ? {} : { 'retry-after': after } })
const ok = () => Response.json({})

test('waits as long as Horizon asks, beyond ten seconds', async () => {
  const seconds = clocked((call) => (call === 1 ? limited('60') : ok()))
  assert.equal((await seconds.get('/x')).retries, 1)
  assert.deepEqual(seconds.sent, [0, 60])
  // The header may also be a date, and may come with a 503.
  const date = clocked((call, time) => (call === 1 ? limited(new Date(time + 45_000).toUTCString(), 503) : ok()))
  await date.get('/x')
  assert.deepEqual(date.sent, [0, 45])
})

test('one rate limit holds back every other request', async () => {
  const { get, sent } = clocked((call) => (call === 1 ? limited('30') : ok()))
  await Promise.all([get('/a'), get('/b').then(() => get('/c'))])
  assert.ok(sent.slice(2).every((at) => at >= 30), String(sent))
})

test('gives up after a fixed number of attempts, and never waits without limit', async () => {
  const repeated = clocked(() => limited('20'))
  await assert.rejects(repeated.get('/x'), { kind: 'rate_limited' })
  assert.deepEqual(repeated.sent, [0, 20, 40])

  const { get, sent } = clocked(() => limited('3600'))
  await assert.rejects(get('/x'), (error: HorizonError) => error.kind === 'rate_limited' && /wait of 3600 seconds/.test(error.message))
  // Asking again too early does not send a request.
  await assert.rejects(get('/y'), { kind: 'rate_limited' })
  assert.deepEqual(sent, [0])
})

test('an unusable Retry-After falls back to the normal delay', async () => {
  for (const value of [undefined, 'soon', '0', '-5']) {
    const { get, sent } = clocked((call) => (call === 1 ? limited(value, 503) : ok()))
    await get('/x')
    assert.deepEqual(sent, [0, 0.5], String(value))
    // A 429 is about every request, so all of them stop for longer.
    const busy = clocked((call) => (call === 1 ? limited(value) : ok()))
    await Promise.all([busy.get('/x').then(() => busy.get('/z')), busy.get('/y')])
    assert.deepEqual(busy.sent, [0, 0, 30, 30], String(value))
  }
})

test('a rate limit pauses a job instead of dropping its optional work', async () => {
  let blocked = true
  const done: string[] = []
  const runner = createRunner<string>({
    limiter: createLimiter({ cooldownMs: 0 }),
    recoveryMs: [],
    tolerate: () => true,
    step: async (task) => {
      if (blocked) throw new HorizonError('rate_limited', 'Wait.', '', 0)
      done.push(task)
      return { healthy: true, done: true }
    },
  })
  runner.add(['a', 'b', 'c'])
  runner.start()
  await runner.settled()
  assert.deepEqual([runner.state, runner.pauseReason], ['paused', 'errors'])
  blocked = false
  runner.start()
  await runner.settled()
  assert.equal(runner.state, 'finished')
  assert.deepEqual(done.sort(), ['a', 'b', 'c'])
})

test('repeated rate limits with no stated wait back off to two minutes', async () => {
  const { get, sent } = clocked((call) => (call <= 3 ? limited() : ok()))
  await assert.rejects(get('/x'), { kind: 'rate_limited' })
  assert.deepEqual(sent, [0, 30, 90])
  await get('/x')
  assert.equal(sent.at(-1), 210)
})

test('one request takes 45 seconds at most, not counting rate-limit waits', async () => {
  let time = 0
  const waits: number[] = []
  const hang = async () => {
    time += 15_000
    throw Object.assign(new Error('late'), { name: 'TimeoutError' })
  }
  const get = createHorizonClient({ now: () => time, sleep: async (ms) => { if (ms) waits.push(ms); time += ms }, fetch: hang, attempts: 10 })
  await assert.rejects(get('/x'), { kind: 'timeout' })
  assert.ok(time >= 45_000 && time <= 61_000, String(time))
  let calls = 0
  const limitedFirst = clocked(() => (++calls === 1 ? limited('60') : ok()), { deadlineMs: 45_000 })
  await limitedFirst.get('/x')
  assert.deepEqual(limitedFirst.sent, [0, 60])
})

test('cancelling stops a request at once, whatever it is doing', async () => {
  const stages: Record<string, typeof fetch> = {
    connecting: (_url, init) => new Promise((_resolve, reject) => init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason))),
    'reading the body': async (_url, init) => new Response(new ReadableStream({ start: (stream) => init!.signal!.addEventListener('abort', () => stream.error(init!.signal!.reason)) })),
    'waiting for a rate limit': async () => limited('60'),
    'waiting to retry': async () => { throw new TypeError('no connection') },
  }
  for (const [stage, doFetch] of Object.entries(stages)) {
    const get = createHorizonClient({ fetch: doFetch, backoffMs: 10_000 })
    const controller = new AbortController()
    const from = Date.now()
    const request = get('/x', {}, { signal: controller.signal })
    setTimeout(() => controller.abort(), 20)
    await assert.rejects(request, { name: 'CancelledError' }, stage)
    assert.ok(Date.now() - from < 1000, stage)
  }
})

test('the client says what it is waiting for', async () => {
  const lines: string[] = []
  const get = createHorizonClient({ fetch: async () => limited('60'), log: (line) => lines.push(line) })
  const controller = new AbortController()
  const request = get('/x', {}, { signal: controller.signal })
  await new Promise((resolve) => setTimeout(resolve, 20))
  const { waiting, requestsThisHour } = get.status()
  assert.equal(waiting?.reason, 'rate_limited')
  assert.ok(waiting!.seconds! > 55 && waiting!.seconds! <= 60)
  assert.equal(requestsThisHour, 1)
  assert.match(lines.join(' '), /rate limited, waiting 60s \(as asked\)/)
  // A person looking up an asset is told at once instead of waiting a minute.
  await assert.rejects(get('/assets', {}, LOOKUP), { kind: 'rate_limited' })
  controller.abort()
  await assert.rejects(request)
})
